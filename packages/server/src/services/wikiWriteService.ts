// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { withPageLock } from "./wikiLockService";
import { createPage, updatePage, getPage } from "./archivePageService";
import { getArchive } from "./archiveService";
import { simpleGit } from "simple-git";
import type { SimpleGit } from "simple-git";
import path from "path";
import fs from "fs/promises";
import crypto from "crypto";
import matter from "gray-matter";
import { establishBacklinks } from "./archiveBacklinkService";
import { validatePageContent, validateSlugAgainstConvention } from "./archiveSchemaValidator";
import { validateWritablePath } from "../utils/archivePath";
import { getArchiveConfig } from "./archiveConfigService";

/**
 * A WikiEditRun whose status does not permit the requested transition.
 *
 * Typed so the route layer can answer 400 instead of a generic 500: a caller
 * that loses the approval/undo race is a client-visible state conflict, not an
 * internal error (CR-01). The message keeps the pre-existing wording so the
 * route tests and operators see the same text as before.
 */
export class WikiEditStateError extends Error {
  readonly status: string;

  constructor(status: string, expected: string) {
    super(`WikiEditRun status is ${status}, expected ${expected}`);
    this.name = "WikiEditStateError";
    this.status = status;
  }
}

/**
 * Extract [[wikilinks]] from Markdown content.
 * Handles aliases ([[target|alias]]) and headings ([[target#heading]]).
 * Returns deduplicated array of target slugs.
 */
function extractWikilinks(content: string): string[] {
  const regex = /\[\[([^\]]+)\]\]/g;
  const links = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const target = match[1]!.split("|")[0]!.split("#")[0]!.trim();
    if (target) {
      links.add(target);
    }
  }
  return Array.from(links);
}

/**
 * Classify whether a proposed edit is destructive.
 *
 * An edit is destructive if it removes >30% of lines or drops >3 wikilinks.
 * Creating a page from empty oldContent is never destructive.
 *
 * Uses line-based comparison instead of character count to avoid false positives
 * from reformatting, whitespace changes, or YAML frontmatter additions.
 */
function destructiveClassifier(
  oldContent: string,
  newContent: string,
): { isDestructive: boolean; percentRemoved: number; wikilinksLost: number } {
  if (!oldContent || oldContent.length === 0) {
    return { isDestructive: false, percentRemoved: 0, wikilinksLost: 0 };
  }

  // Line-based comparison: count non-empty lines to avoid flagging
  // whitespace reformatting as "destructive" content removal.
  const oldNonEmptyLines = oldContent.split("\n").filter((line) => line.trim().length > 0);
  const newNonEmptyLines = newContent.split("\n").filter((line) => line.trim().length > 0);

  const percentRemoved =
    oldNonEmptyLines.length > 0
      ? (1 - newNonEmptyLines.length / oldNonEmptyLines.length) * 100
      : 0;

  const oldLinks = extractWikilinks(oldContent);
  const newLinks = extractWikilinks(newContent);
  const newLinkSet = new Set(newLinks);

  let wikilinksLost = 0;
  for (const link of oldLinks) {
    if (!newLinkSet.has(link)) {
      wikilinksLost++;
    }
  }

  const isDestructive = percentRemoved > 30 || wikilinksLost > 3;

  return {
    isDestructive,
    percentRemoved: Math.max(0, percentRemoved),
    wikilinksLost,
  };
}

/**
 * Generate a preview of a proposed wiki edit.
 *
 * Fetches existing content (if updating), runs destructive classification,
 * creates a WikiEditRun record with status PENDING, and returns the run.
 */
export async function generatePreview(
  archiveId: string,
  slug: string,
  proposedContent: string,
  userId: string,
  action: "create" | "update",
) {
  let oldContent = "";
  if (action === "update") {
    try {
      const existing = await getPage(archiveId, slug);
      oldContent = existing.bodyText;
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.warn("[wikiWrite] Page not found for preview", {
        archiveId,
        slug,
        error: message,
      });
    }
  }

  const destructive = destructiveClassifier(oldContent, proposedContent);

  const run = await prisma.wikiEditRun.create({
    data: {
      archiveId,
      pageSlug: slug,
      action,
      status: "PENDING",
      previewJson: {
        oldContent,
        newContent: proposedContent,
        diff: { old: oldContent, new: proposedContent },
        destructive: destructive.isDestructive,
        percentRemoved: destructive.percentRemoved,
        wikilinksLost: destructive.wikilinksLost,
      },
      createdBy: userId,
    },
  });

  logger.info("[wikiWrite] Preview generated", {
    runId: run.id,
    archiveId,
    slug,
    destructive: destructive.isDestructive,
  });

  return run;
}

/**
 * Apply a pending wiki edit under a per-page lock.
 *
 * CLAIM-FIRST: the run is claimed (PENDING/APPROVED → APPLIED) as the first
 * side effect inside the lock, so a caller that loses the transition writes
 * nothing. Only the winner writes the page (create or update), captures the
 * git commit hash, persists it on the already-APPLIED run, and establishes
 * bidirectional backlinks. A failure before the page write releases the claim
 * back to PENDING; a failure after it leaves the run APPLIED on purpose.
 */
export async function applyWikiEdit(runId: string, userId: string) {
  const run = await prisma.wikiEditRun.findUnique({
    where: { id: runId },
  });
  if (!run) {
    throw new Error(`WikiEditRun not found: ${runId}`);
  }
  if (run.status !== "PENDING" && run.status !== "APPROVED") {
    throw new WikiEditStateError(run.status, "PENDING or APPROVED");
  }

  const previewJson = run.previewJson as Record<string, any>;
  const { archiveId, pageSlug, action } = run;

  const config = await getArchiveConfig(archiveId);
  const validation = validatePageContent(previewJson.newContent || "", config, "agent");
  const slugValidation = validateSlugAgainstConvention(pageSlug, config);

  const allWarnings = [...validation.warnings, ...slugValidation.warnings];
  const allViolations = [...validation.violations, ...slugValidation.violations];

  if (allWarnings.length > 0) {
    logger.warn("[wikiWrite] Schema warnings for agent write", {
      archiveId,
      pageSlug,
      warnings: allWarnings.map((v) => v.message),
    });
  }
  if (allViolations.length > 0) {
    logger.warn("[wikiWrite] Schema violations for agent write (non-blocking)", {
      archiveId,
      pageSlug,
      violations: allViolations.map((v) => v.message),
    });
  }

  const result = await withPageLock(archiveId, pageSlug, async () => {
    // CR-01 v2: the CLAIM is the FIRST side effect inside the lock, before any
    // page write. The pre-lock read above only supplied the lock key and the
    // preview content; it never arbitrated the run. This conditional update
    // does: whichever writer (approve here, reject in `rejectWikiEdit`) wins
    // this transition owns the run, and the loser writes nothing.
    const claim = await prisma.wikiEditRun.updateMany({
      where: { id: runId, status: { in: ["PENDING", "APPROVED"] } },
      data: { status: "APPLIED", approvedBy: userId },
    });
    if (claim.count === 0) {
      // Report the status the winning writer actually left behind, never the
      // pre-transition snapshot this caller read before queueing (IN-01).
      const fresh = await prisma.wikiEditRun.findUnique({
        where: { id: runId },
      });
      throw new WikiEditStateError(
        fresh?.status ?? "UNKNOWN",
        "PENDING or APPROVED",
      );
    }

    // A failure BEFORE the page lands releases the claim so the run can be
    // retried; a failure AFTER it deliberately leaves the run APPLIED. The
    // effect happened, the enum has no FAILED state, and a retry must not
    // duplicate the page (T-249-27).
    // WR-03: `createPage` suffixes the slug on a collision, so its RETURN
    // VALUE — not the requested `pageSlug` — is the only trustworthy name of
    // the page this apply created. It drives backlinks and is persisted as
    // `createdSlug` for the later undo. The update arm never renames here, so
    // it keeps `pageSlug` and leaves `createdSlug` absent.
    let pageApplied = false;
    let createdSlug: string | undefined;
    try {
      if (action === "create") {
        const category = previewJson.category || "entities";
        const created = await createPage(
          archiveId,
          { title: pageSlug, content: previewJson.newContent, category },
          userId,
        );
        createdSlug = created.slug;
      } else {
        await updatePage(
          archiveId,
          pageSlug,
          { content: previewJson.newContent },
          userId,
        );
      }
      pageApplied = true;
    } catch (err: unknown) {
      if (!pageApplied) {
        try {
          await prisma.wikiEditRun.updateMany({
            where: { id: runId, status: "APPLIED" },
            data: { status: "PENDING", approvedBy: null },
          });
        } catch (releaseErr: unknown) {
          const message =
            releaseErr instanceof Error ? releaseErr.message : String(releaseErr);
          logger.warn("[wikiWrite] Failed to release the run claim", {
            runId,
            error: message,
          });
        }
      }
      // Either way the CALLER's error is the one that surfaces: a release
      // failure must not mask why the write did not happen.
      throw err;
    }

    const archive = await getArchive(archiveId);
    const archiveDir = path.resolve(
      process.cwd(),
      "storage/archives",
      archive.slug,
    );
    const git = simpleGit(archiveDir);
    const log = await git.log({ n: 1 });
    const commitHash = log.latest?.hash;

    if (!commitHash) {
      throw new Error("Failed to retrieve git commit hash after page write");
    }

    const updatedPreviewJson = {
      ...previewJson,
      commitHash,
      // Persist the slug the commit actually created; absent for updates.
      ...(createdSlug !== undefined ? { createdSlug } : {}),
    };

    // The status already moved at the claim; persist the commit hash onto the
    // same APPLIED row. `count === 0` means a peer moved the run since (even
    // though it cannot have won the claim we hold) — surface the observed
    // status instead of pretending the write landed.
    const transition = await prisma.wikiEditRun.updateMany({
      where: { id: runId, status: "APPLIED" },
      data: { previewJson: updatedPreviewJson },
    });
    if (transition.count === 0) {
      const fresh = await prisma.wikiEditRun.findUnique({
        where: { id: runId },
      });
      throw new WikiEditStateError(fresh?.status ?? "UNKNOWN", "APPLIED");
    }

    await establishBacklinks(
      archiveId,
      // WR-03: the created row's slug, never the requested one — on a
      // collision (`page-slug-2`) the requested slug names the page that
      // already existed, and its backlinks would land on the wrong page.
      createdSlug ?? pageSlug,
      previewJson.newContent,
      userId,
    );

    return { success: true as const, commitHash, warnings: allWarnings.map((v) => v.message), violations: allViolations.map((v) => v.message) };
  });

  logger.info("[wikiWrite] Edit applied", {
    runId,
    archiveId,
    pageSlug,
    commitHash: result.commitHash,
  });

  return result;
}

/**
 * Reject a pending wiki edit under the same per-page lock as its siblings.
 *
 * CR-01 v2: reject is a writer of the run's terminal state, so it must hold the
 * same critical section as `applyWikiEdit`. The transition is conditional on
 * PENDING, so a reject that loses to an approval cannot overwrite APPLIED —
 * the page stays applied and the client sees a state conflict (409), not a run
 * that claims to be REJECTED while its page is committed.
 *
 * `userId` is carried for symmetry with the sibling transitions and for the
 * audit log line; it is not persisted (there is no rejectedBy column).
 */
export async function rejectWikiEdit(runId: string, userId: string) {
  const run = await prisma.wikiEditRun.findUnique({
    where: { id: runId },
  });
  if (!run) {
    throw new Error(`WikiEditRun not found: ${runId}`);
  }
  if (run.status !== "PENDING") {
    throw new WikiEditStateError(run.status, "PENDING");
  }

  return withPageLock(run.archiveId, run.pageSlug, async () => {
    // Conditional transition: only a still-PENDING run is rejected. `count ===
    // 0` means an approval (or a peer) moved the run first — re-read and report
    // what the winner actually left behind, never our stale snapshot.
    const transition = await prisma.wikiEditRun.updateMany({
      where: { id: runId, status: "PENDING" },
      data: { status: "REJECTED" },
    });
    if (transition.count === 0) {
      const fresh = await prisma.wikiEditRun.findUnique({
        where: { id: runId },
      });
      throw new WikiEditStateError(fresh?.status ?? "UNKNOWN", "PENDING");
    }

    logger.info("[wikiWrite] Edit rejected", {
      runId,
      userId,
      archiveId: run.archiveId,
      pageSlug: run.pageSlug,
    });

    return { success: true as const };
  });
}

/**
 * Abort an in-progress git revert and restore the working tree.
 *
 * Only for failures that occur AFTER a successful `git revert --no-commit`:
 * the revert is staged and must be discarded before the typed error surfaces.
 * A failed INITIAL revert goes through `cleanupFailedRevert` instead, because
 * there may be no revert to discard at all (IN-03).
 */
async function cleanupRevert(git: SimpleGit) {
  try {
    await git.raw(["revert", "--abort"]);
  } catch {
    try {
      await git.raw(["reset", "--hard", "HEAD"]);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.warn("[wikiWrite] Failed to clean up revert working tree", {
        error: message,
      });
    }
  }
}

/**
 * Clean up a FAILED initial `git revert --no-commit`.
 *
 * `git revert --abort` also fails when no revert is in progress (a pruned
 * revision, an `index.lock`, a dirty tree), and the old unconditional fallback
 * then ran `git reset --hard HEAD` — discarding every uncommitted change in the
 * archive repository, not just the revert's own paths, and reporting a conflict
 * that never happened (IN-03).
 *
 * Only `.git/REVERT_HEAD` proves that git itself started a revert. With it the
 * abort (and, if that fails, the reset) is legitimate; without it the cleanup
 * is a best-effort `revert --quit` and the working tree is left untouched.
 *
 * Returns whether a revert was in progress, so the caller can label the failure
 * with its real cause instead of calling every failure a conflict.
 */
async function cleanupFailedRevert(
  git: SimpleGit,
  archiveDir: string,
): Promise<boolean> {
  let revertInProgress = true;
  try {
    await fs.access(path.join(archiveDir, ".git", "REVERT_HEAD"));
  } catch {
    revertInProgress = false;
  }

  if (!revertInProgress) {
    try {
      await git.raw(["revert", "--quit"]);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.warn("[wikiWrite] Failed to clear a failed revert", {
        error: message,
      });
    }
    return false;
  }

  await cleanupRevert(git);
  return true;
}

/**
 * Revert an applied wiki edit by reverting its git commit.
 *
 * Uses `git revert --no-commit` to restore the page to the state
 * before the edit. If conflict markers are detected, the revert is
 * aborted and an error is thrown.
 */
export async function revertWikiEdit(runId: string, userId: string) {
  const run = await prisma.wikiEditRun.findUnique({
    where: { id: runId },
  });
  if (!run) {
    throw new Error(`WikiEditRun not found: ${runId}`);
  }
  if (run.status !== "APPLIED") {
    throw new WikiEditStateError(run.status, "APPLIED");
  }

  const previewJson = run.previewJson as Record<string, any>;
  const commitHash = previewJson.commitHash;
  if (!commitHash) {
    throw new Error("WikiEditRun has no commitHash");
  }

  const archive = await getArchive(run.archiveId);
  const archiveDir = path.resolve(
    process.cwd(),
    "storage/archives",
    archive.slug,
  );
  const git = simpleGit(archiveDir);

  // The revert WRITES files and creates a commit, so it must hold the same
  // per-archive lock as every other write path. Unlocked, two replicas could
  // interleave `git add/commit` on one repository (index.lock, interleaved
  // refs) — the failure this lock exists to prevent (code review 249 CR-02).
  // `fail-closed` / `onUnavailable: fail`: an undo must not run unsynchronized
  // against a peer replica.
  return withPageLock(run.archiveId, run.pageSlug, async () => {
    // CR-01: the lock body is AUTHORITATIVE. The pre-lock read above only
    // supplied archiveId/pageSlug/commitHash; a caller queued behind a winner
    // must observe the winner's terminal status HERE, before any git call.
    const current = await prisma.wikiEditRun.findUnique({
      where: { id: runId },
    });
    if (!current) {
      throw new Error(`WikiEditRun not found: ${runId}`);
    }
    if (current.status !== "APPLIED") {
      throw new WikiEditStateError(current.status, "APPLIED");
    }
    const lockedPreviewJson = current.previewJson as Record<string, any>;
    const lockedCommitHash = lockedPreviewJson.commitHash;
    if (!lockedCommitHash) {
      throw new Error("WikiEditRun has no commitHash");
    }

    // WR-03: the commit reverted above created `createdSlug` when the page slug
    // was suffixed on a collision. Resolving the page by `run.pageSlug` would
    // read and rewrite the PRE-EXISTING row and leave the created one orphaned
    // on a file the revert deleted. Runs written before this change carry no
    // `createdSlug`, so fall back to the requested slug.
    const pageSlug =
      (lockedPreviewJson.createdSlug as string | undefined) ?? run.pageSlug;

    // CR-02: the FIRST revert writes files too. A conflicted `revert
    // --no-commit` exits non-zero and leaves REVERT_HEAD plus conflict
    // markers in the working tree, so the cleanup below must run before the
    // typed error surfaces — otherwise every later commit in the archive
    // fails on a repository abandoned mid-revert. The cleanup is
    // best-effort (it logs when the abort fails); the guarantee is that it
    // ALWAYS runs — but only a genuine in-progress revert may reach the
    // destructive `reset --hard` fallback (IN-03).
    try {
      await git.raw(["revert", "--no-commit", lockedCommitHash]);
    } catch (err: unknown) {
      // IN-03: the initial failure may not be a conflict at all — the
      // REVERT_HEAD probe decides whether the destructive cleanup is allowed,
      // and the message carries the real cause when it is not.
      const revertInProgress = await cleanupFailedRevert(git, archiveDir);
      if (revertInProgress) {
        throw new Error("Automatic undo failed due to conflicts", { cause: err });
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Automatic undo failed: ${message}`, { cause: err });
    }

    const page = await prisma.archivePage.findFirst({
      where: {
        archiveId: run.archiveId,
        slug: pageSlug,
        deletedAt: null,
      },
    });
    if (!page) {
      await cleanupRevert(git);
      throw new Error(
        `Page not found: ${run.archiveId}/${pageSlug}`,
      );
    }

    const relativeFilePath = path.join("wiki", page.category, `${pageSlug}.md`);
    // The revert READS a path derived from DB columns; refuse one that escapes
    // the archive's wiki/ directory before touching the filesystem.
    try {
      validateWritablePath(archiveDir, relativeFilePath);
    } catch (err: unknown) {
      await cleanupRevert(git);
      throw new Error(
        `Refusing to read outside the archive wiki directory: ${relativeFilePath}`,
        { cause: err },
      );
    }
    const filePath = path.join(archiveDir, relativeFilePath);

    let fileContent: string;
    try {
      fileContent = await fs.readFile(filePath, "utf-8");
    } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
      await cleanupRevert(git);
      throw new Error(`Failed to read reverted file: ${message}`, { cause: err });
    }

    if (fileContent.includes("<<<<<<<")) {
      await git.raw(["revert", "--abort"]);
      throw new Error("Automatic undo failed due to conflicts");
    }

    await git.add(".");
    await git.commit(`page:revert ${lockedCommitHash}`);

    const parsed = matter(fileContent);
    const frontmatterData = parsed.data;
    const bodyText = parsed.content;
    const wikilinks = extractWikilinks(bodyText);
    const contentHash = crypto
      .createHash("sha256")
      .update(fileContent)
      .digest("hex");

    await prisma.archivePage.update({
      where: { id: page.id },
      data: {
        bodyText,
        contentHash,
        wikilinks,
        frontmatter:
          (Object.keys(frontmatterData).length > 0 ? (frontmatterData as Prisma.InputJsonValue) : undefined),
      },
    });

    // Conditional transition: APPLIED → REVERTED only once, even for a caller
    // that bypassed the in-process lock (defence in depth, CR-01).
    const transition = await prisma.wikiEditRun.updateMany({
      where: { id: runId, status: "APPLIED" },
      data: { status: "REVERTED", approvedBy: userId },
    });
    if (transition.count === 0) {
      throw new WikiEditStateError(current.status, "APPLIED");
    }

    logger.info("[wikiWrite] Edit reverted", {
      runId,
      archiveId: run.archiveId,
      pageSlug,
      commitHash: lockedCommitHash,
    });

    return { success: true as const };
  });
}

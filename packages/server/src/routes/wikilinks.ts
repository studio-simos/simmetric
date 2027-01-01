// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { z } from "zod";
import matter from "gray-matter";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { wikilinkResolveSchema, mergePagesSchema } from "@simmetric-chat/shared";
import { resolveWikilinks, redirectWikilinks } from "../services/wikiLinkService";
import { getMaintenanceSuggestions } from "../services/archiveMaintenanceService";
import { createPage, getPage } from "../services/archivePageService";
import { logEvent } from "../services/eventLogService";
import { slugify } from "../utils/slugify";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
// Phase 215 (VIS-06): the shared visibility-scope primitive + the D-05
// creator-arm helper — ONE resolution per request, zero per-route copies.
import { getVisibilityScope, creatorArm } from "../services/visibilityScopeService";
// Phase 249 (LOCK-03, D-04): the merge handler takes the page lock downstream
// (createPage/updatePage → withPageLock); its lock-coordination failures rethrow
// to the ONE catch-all mapping (409/503 + Retry-After), never a local 500.
import { isLockCoordinationError } from "../services/distributedLock";

const router = Router();

// All endpoints require authentication
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// ===========================================================================
// GET /api/wikilinks/maintenance/:archiveId — Proactive maintenance suggestions
// ===========================================================================
router.get(
  "/maintenance/:archiveId",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.archiveId);
      z.string().uuid().parse(archiveId);

      // Phase 215 (VIS-06, D-04b): scoped archive resolve — a foreign
      // archiveId is 404 "Archive not found" (non-enumerating) before any
      // maintenance work runs. The archive:write gate stays (chain order
      // untouched); admin (null) resolves any org archive — byte-invariant.
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const scope = await getVisibilityScope(req.userId!, req.user);
      const archive = await prisma.archive.findFirst({
        where: {
          id: archiveId,
          deletedAt: null,
          ...(scope.visibleUserIds !== null
            ? { createdBy: { in: scope.visibleUserIds } }
            : {}),
        },
      });
      if (!archive) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      // Archive-scoped resolution; workspaceId is unused by getMaintenanceSuggestions
      const { suggestions, mergeSuggestions } = await getMaintenanceSuggestions("", archiveId);

      // D-10: backward-compatible — `suggestions` field preserved, `mergeSuggestions` added
      res.json({ suggestions, mergeSuggestions });
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: "Invalid archive ID" });
        return;
      }
      logger.error("[wikilinks] GET /maintenance/:archiveId error", {
        error: message,
      });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// ===========================================================================
// POST /api/wikilinks/maintenance/:archiveId/merge — Human-triggered page merge (D-10/D-11)
// Creates page C with combined body, soft-deletes A and B (deletedAt set, files kept),
// redirects [[A]]/[[B]] → [[C]] via propagateRename, and audit-logs archive_page.merged.
// Gated by authMiddleware (router.use) + requirePermission("archive:write") + UUID + Zod.
// ===========================================================================
router.post(
  "/maintenance/:archiveId/merge",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.archiveId);
      z.string().uuid().parse(archiveId);

      const parsed = mergePagesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid merge body",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { pageA, pageB, title, slug } = parsed.data;

      // Phase 215 (VIS-06, D-04b): scoped archive resolve — a foreign
      // archiveId is 404 "Archive not found" (non-enumerating) before any
      // page work runs; admin (null) byte-invariant.
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const scope = await getVisibilityScope(req.userId!, req.user);
      const archive = await prisma.archive.findFirst({
        where: {
          id: archiveId,
          deletedAt: null,
          ...(scope.visibleUserIds !== null
            ? { createdBy: { in: scope.visibleUserIds } }
            : {}),
        },
      });
      if (!archive) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      // 1. Load A and B — getPage is archive-scoped + deletedAt:null (IDOR-safe,
      // T-79-03: cross-archive slug returns 404 hiding existence).
      let pageARec: Awaited<ReturnType<typeof getPage>>;
      let pageBRec: Awaited<ReturnType<typeof getPage>>;
      try {
        pageARec = await getPage(archiveId, pageA);
        pageBRec = await getPage(archiveId, pageB);
      } catch {
        res.status(404).json({ error: "Page not found" });
        return;
      }

      // 2. Compose C body + Fonti frontmatter (RESEARCH D-11 example).
      const mergedBody = `${pageARec.bodyText}\n\n## Merged from ${pageBRec.title}\n\n${pageBRec.bodyText}`;
      const fonti = [
        ...(((pageARec.frontmatter as Record<string, unknown> | null)?.Fonti as string[]) || []),
        ...(((pageBRec.frontmatter as Record<string, unknown> | null)?.Fonti as string[]) || []),
      ];
      const content = matter.stringify(mergedBody, { Fonti: fonti, merged_from: [pageA, pageB] });
      const finalSlug = slug || slugify(title, "page");

      // 3. Create C FIRST (RESEARCH Pitfall 6 — abort-safe: if this fails, nothing to clean up).
      const pageC = await createPage(
        archiveId,
        {
          title,
          content,
          category: (pageARec.category as "entities" | "concepts" | "decisions") || "entities",
          // Pass the slug the redirects were computed from. Without it the
          // page was created under a title-derived slug while every redirect,
          // the audit event and the 201 body named `finalSlug` — a page that
          // did not exist (code review 249 CR-04).
          slug: finalSlug,
        },
        req.userId!,
      );
      // The row's OWN slug: `createPage` may have suffixed it on collision, so
      // every reference below must follow the value actually persisted.
      const createdSlug = pageC.slug;

      // 4. Soft-delete A and B (DB only — RESEARCH Pitfall 5: inline update, NOT the
      // hard-delete helper which unlinks the .md file; files are kept for git history).
      await prisma.archivePage.update({
        where: { id: pageARec.id },
        data: { deletedAt: new Date() },
      });
      await prisma.archivePage.update({
        where: { id: pageBRec.id },
        data: { deletedAt: new Date() },
      });

      // Audit fix: purge the merged-away pages' vectors — they are soft-deleted
      // and must not keep answering wiki searches (best-effort).
      try {
        const { deleteWikiVectors } = await import("../services/wikiEmbeddingService");
        await Promise.allSettled([deleteWikiVectors(pageARec.id), deleteWikiVectors(pageBRec.id)]);
      } catch (err: unknown) {
        logger.warn("[wikilinks] vector purge after merge failed (best-effort)", {
          archiveId,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      // 5. Redirect wikilinks [[A]]/[[B]] → [[C]] (best-effort per-page via propagateRename).
      await redirectWikilinks(
        archiveId,
        { [pageA]: createdSlug, [pageB]: createdSlug },
        req.userId!,
      );

      // 6. Audit log (fire-and-forget — pattern from archivePageService.ts:236).
      logEvent("archive_page", pageC.id, "archive_page.merged", req.userId ?? null, {
        archiveId,
        pageA,
        pageB,
        pageC: createdSlug,
      }).catch(() => {
        /* best-effort audit */
      });

      res.status(201).json({ pageC: createdSlug, message: "Merge complete" });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: "Invalid archive ID" });
        return;
      }
      // The Zod branch must stay FIRST; the lock guard comes next, before the
      // log and the 500 (the merge path takes withPageLock).
      if (isLockCoordinationError(err)) throw err;
      logger.error("[wikilinks] POST /maintenance/:archiveId/merge error", {
        error: message,
      });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// ===========================================================================
// POST /api/wikilinks/resolve — Batch wikilink resolution
// ===========================================================================
router.post("/resolve", async (req: Request, res: Response) => {
  try {
    const parsed = wikilinkResolveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { slugs, archiveId } = parsed.data;

    // Phase 215 (VIS-06, D-04b): when the body carries an archiveId, the
    // scoped archive resolve runs FIRST — a foreign archiveId is 404
    // "Archive not found" (non-enumerating), never a cross-archive page
    // resolution.
    // Phase 215 gap closure (CR-01): archiveId is REQUIRED — a body-less
    // resolve is a 400 arm (wiki.schema wikilinkResolveSchema). The former
    // cross-org body-less resolve arm is gone; the display-side chat
    // resolver (chat.ts) scopes the body-less service arm via the caller's
    // visibleSet instead.
    if (archiveId) {
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const scope = await getVisibilityScope(req.userId!, req.user);
      const archive = await prisma.archive.findFirst({
        where: {
          id: archiveId,
          deletedAt: null,
          ...(scope.visibleUserIds !== null
            ? { createdBy: { in: scope.visibleUserIds } }
            : {}),
        },
      });
      if (!archive) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }
    }

    const resolved = await resolveWikilinks(slugs, archiveId);

    logger.info("[wikilinks] Resolved", { count: resolved.length });
    res.json({ resolved });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[wikilinks] POST /resolve error", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ===========================================================================
// GET /api/wiki-edits/:archiveId — Wiki edit history
// ===========================================================================
router.get(
  "/:archiveId",
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.archiveId);
      z.string().uuid().parse(archiveId);

      const slug = req.query.slug as string | undefined;

      // Phase 215 (VIS-06, D-04b): the scoped archive resolve comes FIRST —
      // a foreign archiveId is 404 "Archive not found" (non-enumerating),
      // never a soft empty list. Then the run-creator arm WIDENS (A2/Q2 —
      // a plain user's visibleSet is [self], byte-identical).
      const scope = await getVisibilityScope(req.userId!, req.user);
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const archive = await prisma.archive.findFirst({
        where: {
          id: archiveId,
          deletedAt: null,
          ...(scope.visibleUserIds !== null
            ? { createdBy: { in: scope.visibleUserIds } }
            : {}),
        },
      });
      if (!archive) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const runs = await prisma.wikiEditRun.findMany({
        where: {
          archiveId,
          createdBy: creatorArm(scope, req.userId!),
          ...(slug && { pageSlug: slug }),
        },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          pageSlug: true,
          action: true,
          status: true,
          previewJson: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      res.json(runs);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: "Invalid archive ID" });
        return;
      }
      logger.error("[wikilinks] GET /:archiveId error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// ===========================================================================
// GET /api/wiki-edits/:archiveId/:pageSlug — Per-page edit history
// ===========================================================================
router.get(
  "/:archiveId/:pageSlug",
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.archiveId);
      const pageSlug = String(req.params.pageSlug);
      z.string().uuid().parse(archiveId);

      // Phase 215 (VIS-06, D-04b): the scoped archive resolve comes FIRST —
      // a foreign archiveId is 404 "Archive not found" (non-enumerating),
      // never a soft empty list. Then the run-creator arm WIDENS (A2/Q2).
      const scope = await getVisibilityScope(req.userId!, req.user);
      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const archive = await prisma.archive.findFirst({
        where: {
          id: archiveId,
          deletedAt: null,
          ...(scope.visibleUserIds !== null
            ? { createdBy: { in: scope.visibleUserIds } }
            : {}),
        },
      });
      if (!archive) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      // visibleSet: creator in scope (Phase 215 D-04 — grep-gate site)
      const runs = await prisma.wikiEditRun.findMany({
        where: {
          archiveId,
          pageSlug,
          createdBy: creatorArm(scope, req.userId!),
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          pageSlug: true,
          action: true,
          status: true,
          previewJson: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      res.json(runs);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: "Invalid archive ID" });
        return;
      }
      logger.error("[wikilinks] GET /:archiveId/:pageSlug error", {
        error: message,
      });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

export default router;

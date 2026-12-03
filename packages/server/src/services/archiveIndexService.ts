// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import path from "path";
import fs from "fs/promises";
import { logger } from "../utils/logger";
import { getArchive } from "./archiveService";
import { getPages } from "./archivePageService";
import { validateWritablePath } from "../utils/archivePath";

/**
 * Generate an _index.md file for a specific archive category directory.
 *
 * The _index.md is auto-generated from the database state — it is never user-edited
 * and is always regenerated when pages are created, updated, or deleted.
 *
 * @param archiveId - The UUID of the archive
 * @param category - Optional category subdirectory (entities, concepts, decisions).
 *                   If omitted, generates the root wiki _index.md.
 */
export async function generateIndexFile(
  archiveId: string,
  category?: string
): Promise<void> {
  const archive = await getArchive(archiveId);

  // Phase 249 / WR-02 (T-249-35): `category` is DB-derived at every route call
  // site (the updated page's new category, the old category, and the deleted
  // page's category), so the resolved directory must be proven inside this
  // archive's `wiki/` before any listing query or filesystem call. This is the
  // single choke point: `rebuildAllIndexFiles` calls through here too.
  const archiveDir = path.resolve(
    process.cwd(),
    "storage/archives",
    archive.slug
  );
  // CR-01 (incremental review 2026-11-20): ONE resolved value feeds both the
  // guard and the sink. Building the guard from `path.join("wiki", category)`
  // while the sink used `path.resolve(…, "wiki", category)` let an ABSOLUTE
  // category diverge: join collapses "/etc/passwd" into the relative
  // "wiki/etc/passwd" (guard passes), while resolve resets to "/etc/passwd"
  // (sink escapes the archive). Deriving the target from the joined relative
  // path keeps the guard's string and the write's string identical.
  // An ABSOLUTE category is never a legitimate category value: `path.join`
  // silently folds it into the relative tree, which would create a nested
  // directory nobody asked for. Refuse it at the boundary, before any query.
  if (category && path.isAbsolute(category)) {
    throw new Error(`Category must be a relative name: ${category}`);
  }
  const relativeDir = category ? path.join("wiki", category) : "wiki";
  const targetDir = path.resolve(archiveDir, relativeDir);
  validateWritablePath(archiveDir, targetDir);

  // Phase 155 / CSW-06 (D-07): getPages now defaults to take=500. Index
  // generation needs ALL pages in the archive/category to build the _index.md
  // listing, so pass an explicit large take that preserves the pre-bounding
  // behavior. This is a batch generation job, not a request-handler loop.
  const pages = await getPages(archiveId, category, 100000);

  const indexPath = path.join(targetDir, "_index.md");

  const heading = category || archive.name + " Wiki";
  const now = new Date().toISOString();

  const content = [
    "---",
    `title: ${category || "Wiki"}`,
    `generated: ${now}`,
    `page_count: ${pages.length}`,
    "---",
    "",
    `# ${heading}`,
    "",
    `_Auto-generated index file. Last updated: ${now}_`,
    "",
    "| Title | Slug | Category | Last Updated |",
    "|-------|------|----------|--------------|",
    ...pages.map(
      (page) =>
        `| ${page.title} | ${page.slug} | ${page.category || ""} | ${page.updatedAt} |`
    ),
    "",
  ].join("\n");

  await fs.mkdir(targetDir, { recursive: true });
  await fs.writeFile(indexPath, content, "utf-8");

  logger.info("[archive] _index.md generated", {
    archive: archive.slug,
    category: category || "root",
    pages: pages.length,
  });
}

/**
 * Regenerate all _index.md files for an archive (root + three categories).
 *
 * Called after a full `rebuildIndex()` to ensure every directory has an
 * up-to-date index file reflecting the current database state.
 *
 * @param archiveId - The UUID of the archive
 * @returns Object with the count of generated index files
 */
export async function rebuildAllIndexFiles(
  archiveId: string
): Promise<{ generated: number }> {
  await generateIndexFile(archiveId);
  await generateIndexFile(archiveId, "entities");
  await generateIndexFile(archiveId, "concepts");
  await generateIndexFile(archiveId, "decisions");

  logger.info("[archive] All _index.md files regenerated", { archiveId });

  return { generated: 4 };
}

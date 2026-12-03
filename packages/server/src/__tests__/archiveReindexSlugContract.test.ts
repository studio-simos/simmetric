// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 249 (WR-04): `rebuildIndex` must persist only slugs the rest of the
 * system accepts.
 *
 * Frontmatter (and the on-disk filename) is untrusted input. Before this
 * contract, the reindex charset was `/^[a-z0-9][a-z0-9._-]*$/`, so `v1.2` and
 * `my_page` were blessed into DB rows that `SLUG_PATTERN` — enforced by the
 * create/update schemas, the `/pages/:slug` routes and the backlink sink —
 * refuses. Such a row is unreadable and silently loses its backlinks.
 *
 * These cases pin the ONE shared charset: a hostile frontmatter slug falls
 * back to `slugify(pageSlug)`, and a canonical one is preserved verbatim.
 */

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    archive: { findFirst: jest.fn() },
    archivePage: { upsert: jest.fn() },
    $executeRaw: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/wikiLockService", () => ({
  __esModule: true,
  withPageLock: jest.fn(
    (_archiveId: string, _slug: string, fn: () => unknown) => fn(),
  ),
}));

jest.mock("../services/eventLogService", () => ({
  __esModule: true,
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("fs/promises", () => {
  // The module factory runs hoisted above the imports, so it resolves `path`
  // itself instead of closing over a top-level binding.
  const path = require("path");
  const mockFiles = ["v1.2.md", "my_page.md", "ok-page.md"];
  const mockFrontmatter: Record<string, string> = {
    "v1.2.md": "v1.2", // dot — outside SLUG_PATTERN
    "my_page.md": "my_page", // underscore — outside SLUG_PATTERN
    "ok-page.md": "good-slug", // already canonical, must be kept
  };
  const dirent = (name: string) => ({ name, isFile: () => true });
  const readdir = jest.fn(async (dir: string) => {
    if (dir.endsWith(`${path.sep}entities`)) {
      return mockFiles.map(dirent);
    }
    return [];
  });
  const readFile = jest.fn(async (filePath: string) => {
    const name = filePath.split(path.sep).pop() as string;
    return `---\nslug: ${mockFrontmatter[name]}\n---\nBody of ${name}\n`;
  });
  return { __esModule: true, default: { readdir, readFile } };
});

import { SLUG_PATTERN } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { rebuildIndex } from "../services/archivePageService";

const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440100";

describe("rebuildIndex slug contract (WR-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.archive.findFirst as jest.Mock).mockResolvedValue({
      id: ARCHIVE_ID,
      slug: "test-archive",
      createdBy: "admin-001",
    });
    (prisma.archivePage.upsert as jest.Mock).mockImplementation(
      async ({ where, create }: {
        where: { archiveId_slug: { archiveId: string; slug: string } };
        create: Record<string, unknown>;
      }) => ({ id: `id-${where.archiveId_slug.slug}`, ...create }),
    );
  });

  it("persists only SLUG_PATTERN slugs — dot and underscore frontmatter slugs are slugified", async () => {
    const result = await rebuildIndex(ARCHIVE_ID);

    expect(result).toEqual({ reindexed: 3, errors: 0 });

    const upsertCalls = (prisma.archivePage.upsert as jest.Mock).mock.calls;
    expect(upsertCalls).toHaveLength(3);
    const persistedSlugs = upsertCalls.map(
      (call) => call[0].where.archiveId_slug.slug as string,
    );

    // Hostile stems normalised, canonical one preserved — and no dot or
    // underscore survives anywhere.
    expect(persistedSlugs).toEqual(["v1-2", "my-page", "good-slug"]);
    for (const slug of persistedSlugs) {
      expect(slug).toMatch(SLUG_PATTERN);
      expect(slug).not.toContain(".");
      expect(slug).not.toContain("_");
    }

    // The row that reaches the DB is the same slug the query keyed on — a
    // derived slug only in the `create` payload would still be unreachable.
    for (const call of upsertCalls) {
      expect(call[0].create.slug).toBe(call[0].where.archiveId_slug.slug);
    }
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { establishBacklinks, propagateRename } from "../services/archiveBacklinkService";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    archivePage: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    archive: { findFirst: jest.fn() },
  },
}));

jest.mock("../services/archivePageService", () => ({
  __esModule: true,
  updatePage: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

jest.mock("gray-matter", () => ({
  __esModule: true,
  default: { stringify: jest.fn((body: string, fm: unknown) => JSON.stringify(fm) + "\n" + body) },
}));

jest.mock("simple-git", () => {
  const simpleGit = jest.fn(() => ({
    add: jest.fn().mockResolvedValue(undefined),
    commit: jest.fn().mockResolvedValue(undefined),
  }));
  return { __esModule: true, simpleGit, default: { simpleGit } };
});

jest.mock("fs/promises", () => {
  const writeFile = jest.fn().mockResolvedValue(undefined);
  return { __esModule: true, default: { writeFile }, writeFile };
});

jest.mock("crypto", () => ({
  __esModule: true,
  // `propagateRename` now runs under the archive lock, whose structured log
  // asks `getInstanceId()` for the process identity (it imports `node:crypto`,
  // which resolves to this same mocked module).
  randomUUID: jest.fn(() => "test-instance-id"),
  default: {
    createHash: jest.fn(() => ({
      update: jest.fn().mockReturnThis(),
      digest: jest.fn().mockReturnValue("hash-sha256"),
    })),
    randomUUID: jest.fn(() => "test-instance-id"),
  },
}));

import prisma from "../utils/prisma";
import { updatePage } from "../services/archivePageService";
import { logger } from "../utils/logger";
import matter from "gray-matter";
import fs from "fs/promises";

const mockPrisma = prisma as unknown as {
  archivePage: { findFirst: jest.Mock; findMany: jest.Mock; update: jest.Mock };
  archive: { findFirst: jest.Mock };
};
const mockUpdatePage = updatePage as jest.Mock;
const mockLogger = logger as unknown as { info: jest.Mock; error: jest.Mock; warn: jest.Mock };
const mockMatterStringify = (matter as unknown as { stringify: jest.Mock }).stringify;
const mockWriteFile = (fs as unknown as { writeFile: jest.Mock }).writeFile;

beforeEach(() => {
  jest.clearAllMocks();
});

const ARCHIVE_ID = "archive-1";
const SOURCE_SLUG = "source-page";
const USER_ID = "user-1";

describe("archiveBacklinkService.establishBacklinks", () => {
  test("content with no wikilinks -> established=0", async () => {
    mockPrisma.archivePage.findFirst.mockResolvedValue(null);
    await establishBacklinks(ARCHIVE_ID, SOURCE_SLUG, "Just plain text, no links.", USER_ID);
    // No target pages looked up (findMany not used here; findFirst per target)
    expect(mockUpdatePage).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith(
      "[archive] Backlink establishment complete",
      expect.objectContaining({ established: 0, skipped: 0, failed: 0 }),
    );
  });

  test("content with [[target]] but target page not found -> skipped++", async () => {
    mockPrisma.archivePage.findFirst.mockResolvedValue(null);
    await establishBacklinks(ARCHIVE_ID, SOURCE_SLUG, "See [[missing-target]] for more.", USER_ID);
    expect(mockUpdatePage).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith(
      "[archive] Backlink establishment complete",
      expect.objectContaining({ established: 0, skipped: 1, failed: 0 }),
    );
  });

  test("a regex-metachar source slug is refused at the guard, never reaching a regex", async () => {
    // IN-02: this case used to claim it covered the escaping, but the entry
    // guard refuses `(a+)+$` before any target lookup or probe construction.
    // It asserts the refusal; the escaping itself is covered by the
    // propagateRename case below, which does reach the escaped pattern.
    await expect(
      establishBacklinks(ARCHIVE_ID, "(a+)+$", "Link to [[target-page]].", USER_ID),
    ).resolves.toBeUndefined();
    expect(mockPrisma.archivePage.findFirst).not.toHaveBeenCalled();
    expect(mockUpdatePage).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      "[archive] Refusing backlinks for a non-conforming source slug",
      expect.objectContaining({ archiveId: ARCHIVE_ID, sourceSlug: "(a+)+$" }),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  test("a traversal-shaped source slug is refused before any lookup or write", async () => {
    await expect(
      establishBacklinks(ARCHIVE_ID, "../etc/passwd", "See [[target-page]].", USER_ID),
    ).resolves.toBeUndefined();
    expect(mockUpdatePage).not.toHaveBeenCalled();
    expect(mockPrisma.archivePage.findFirst).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      "[archive] Refusing backlinks for a non-conforming source slug",
      expect.objectContaining({ archiveId: ARCHIVE_ID, sourceSlug: "../etc/passwd" }),
    );
  });

  test("a wikilink-breaking source slug is refused before any lookup or write", async () => {
    const sourceSlug = "x]]\n[[evil";
    await expect(
      establishBacklinks(ARCHIVE_ID, sourceSlug, "See [[target-page]].", USER_ID),
    ).resolves.toBeUndefined();
    expect(mockUpdatePage).not.toHaveBeenCalled();
    expect(mockPrisma.archivePage.findFirst).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      "[archive] Refusing backlinks for a non-conforming source slug",
      expect.objectContaining({ archiveId: ARCHIVE_ID, sourceSlug }),
    );
  });

  test("target page already links back to source -> no update call", async () => {
    mockPrisma.archivePage.findFirst.mockResolvedValue({
      id: "t1",
      slug: "target-page",
      bodyText: "Earlier text.\n- [[source-page]]",
      frontmatter: {},
    });
    await establishBacklinks(ARCHIVE_ID, SOURCE_SLUG, "Link to [[target-page]].", USER_ID);
    expect(mockUpdatePage).not.toHaveBeenCalled();
  });

  test("target page found, no backlink -> updatePage called, established++", async () => {
    mockPrisma.archivePage.findFirst.mockResolvedValue({
      id: "t1",
      slug: "target-page",
      bodyText: "Target page body.",
      frontmatter: { title: "Target" },
    });
    await establishBacklinks(ARCHIVE_ID, SOURCE_SLUG, "Link to [[target-page]].", USER_ID);
    expect(mockMatterStringify).toHaveBeenCalled();
    expect(mockUpdatePage).toHaveBeenCalledWith(
      ARCHIVE_ID,
      "target-page",
      { content: expect.any(String) },
      USER_ID,
    );
    expect(mockLogger.info).toHaveBeenCalledWith(
      "[archive] Backlink establishment complete",
      expect.objectContaining({ established: 1, skipped: 0, failed: 0 }),
    );
  });

  test("source slug is filtered out (no self-backlink)", async () => {
    mockPrisma.archivePage.findFirst.mockResolvedValue(null);
    await establishBacklinks(ARCHIVE_ID, SOURCE_SLUG, "Self link [[source-page]].", USER_ID);
    // findFirst not called because source slug is filtered out before lookup
    expect(mockPrisma.archivePage.findFirst).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith(
      "[archive] Backlink establishment complete",
      expect.objectContaining({ established: 0, skipped: 0, failed: 0 }),
    );
  });
});

describe("archiveBacklinkService.propagateRename", () => {
  test("archive not found -> throws 'Archive not found'", async () => {
    mockPrisma.archive.findFirst.mockResolvedValue(null);
    await expect(
      propagateRename(ARCHIVE_ID, "old-slug", "new-slug", USER_ID),
    ).rejects.toThrow(/Archive not found/);
  });

  test("no pages contain [[oldSlug -> returns 0", async () => {
    mockPrisma.archive.findFirst.mockResolvedValue({ id: ARCHIVE_ID, slug: "archive-slug" });
    mockPrisma.archivePage.findMany.mockResolvedValue([]);
    const count = await propagateRename(ARCHIVE_ID, "old-slug", "new-slug", USER_ID);
    expect(count).toBe(0);
  });

  test("pages found -> bodyText replaced, writeFile + archivePage.update + git commit called", async () => {
    mockPrisma.archive.findFirst.mockResolvedValue({ id: ARCHIVE_ID, slug: "archive-slug" });
    mockPrisma.archivePage.findMany.mockResolvedValue([
      {
        id: "p1",
        slug: "page-1",
        category: "docs",
        bodyText: "Link to [[old-slug]] here.",
        frontmatter: {},
      },
    ]);

    const count = await propagateRename(ARCHIVE_ID, "old-slug", "new-slug", USER_ID);
    // If the per-page catch swallowed an error, logger.error would have been called.
    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(count).toBe(1);
    // bodyText replaced — update called with new body
    expect(mockPrisma.archivePage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ bodyText: "Link to [[new-slug]] here." }),
      }),
    );
    // file written to disk
    expect(mockWriteFile).toHaveBeenCalled();
  });

  test("a traversal-shaped new slug is refused before any lookup, lock or write", async () => {
    const count = await propagateRename(ARCHIVE_ID, "old-slug", "../../evil", USER_ID);

    expect(count).toBe(0);
    expect(mockPrisma.archive.findFirst).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
    expect(mockPrisma.archivePage.update).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      "[archive] Refusing to propagate a non-conforming target slug",
      expect.objectContaining({ archiveId: ARCHIVE_ID, oldSlug: "old-slug", newSlug: "../../evil" }),
    );
  });

  test("a conforming new slug still propagates (positive control)", async () => {
    mockPrisma.archive.findFirst.mockResolvedValue({ id: ARCHIVE_ID, slug: "archive-slug" });
    mockPrisma.archivePage.findMany.mockResolvedValue([
      {
        id: "p1",
        slug: "page-1",
        category: "docs",
        bodyText: "Link to [[old-slug]] here.",
        frontmatter: {},
      },
    ]);

    const count = await propagateRename(ARCHIVE_ID, "old-slug", "new-slug", USER_ID);

    expect(count).toBe(1);
    expect(mockWriteFile).toHaveBeenCalled();
  });

  // IN-02: this is the case that actually exercises the escaping at
  // `archiveBacklinkService.ts` (`oldSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")`).
  // Without it the probe pattern cannot match the literal reference, the body
  // is left unchanged, and `count` stays 0 — so deleting the escape turns this
  // test red (verified by temporarily removing it during the plan).
  test("a hostile old slug is escaped, so its referrers are really rewritten", async () => {
    mockPrisma.archive.findFirst.mockResolvedValue({ id: ARCHIVE_ID, slug: "archive-slug" });
    mockPrisma.archivePage.findMany.mockResolvedValue([
      {
        id: "p1",
        slug: "target-page",
        category: "entities",
        bodyText: "Link to [[(a+)+$]] now",
        frontmatter: {},
      },
    ]);

    const count = await propagateRename(ARCHIVE_ID, "(a+)+$", "new-slug", USER_ID);

    expect(count).toBe(1);
    expect(mockPrisma.archivePage.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ bodyText: "Link to [[new-slug]] now" }),
      }),
    );
    // The old literal is gone — a rewrite, not a no-op skip.
    const writtenBody = mockPrisma.archivePage.update.mock.calls[0][0].data
      .bodyText as string;
    expect(writtenBody).toContain("[[new-slug]]");
    expect(writtenBody).not.toContain("(a+)+$");
  });

  test("a traversal slug is skipped, never written (security review)", async () => {
    mockPrisma.archive.findFirst.mockResolvedValue({ id: ARCHIVE_ID, slug: "archive-slug" });
    mockPrisma.archivePage.findMany.mockResolvedValue([
      {
        id: "p-evil",
        // A frontmatter-derived slug that escapes wiki/: the containment gate
        // must reject it and the loop must skip the page.
        slug: "../../etc/passwd",
        category: "docs",
        bodyText: "Link to [[old-slug]] here.",
        frontmatter: {},
      },
    ]);

    const count = await propagateRename(ARCHIVE_ID, "old-slug", "new-slug", USER_ID);

    expect(count).toBe(0);
    expect(mockWriteFile).not.toHaveBeenCalled();
    expect(mockPrisma.archivePage.update).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalled();
  });
});
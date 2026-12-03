// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 249 plan 08 (LOCK-03, T-249-19/T-249-20) — one containment decision for
 * both old-path sinks of `updatePage`.
 *
 * Before this fix `fs.unlink` was gated by `validateWritablePath` but
 * `git.rm(oldRelativePath)` was not, while both are built from the SAME
 * DB-derived `category`/`slug` columns. A poisoned row could drive the git
 * sink and not the filesystem sink (or vice versa). This suite pins the
 * refusal at both sinks while the new path still gets written, added and
 * committed.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../services/wikiLockService", () => ({
  withPageLock: (
    _archiveId: string,
    _slug: string,
    fn: () => Promise<unknown>,
  ) => fn(),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

const gitMock = {
  rm: jest.fn(async () => undefined),
  add: jest.fn(async () => undefined),
  commit: jest.fn(async () => undefined),
};
jest.mock("simple-git", () => ({
  simpleGit: jest.fn(() => gitMock),
}));

import fs from "fs/promises";
import { updatePage } from "../services/archivePageService";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";

const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440108";

const mockArchive = { id: ARCHIVE_ID, slug: "arch" };
const now = new Date(0);

/** Normalize a filesystem path's separators so assertions are POSIX-stable. */
const posix = (target: unknown): string => String(target).replace(/\\/g, "/");

let unlinkSpy: jest.SpyInstance;
let writeFileSpy: jest.SpyInstance;
let mkdirSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();

  (prisma.archive.findFirst as jest.Mock).mockResolvedValue(mockArchive);
  (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.archivePage.update as jest.Mock).mockReset();
  (logEvent as jest.Mock).mockClear();

  gitMock.rm.mockClear();
  gitMock.add.mockClear();
  gitMock.commit.mockClear();

  mkdirSpy = jest.spyOn(fs, "mkdir").mockResolvedValue(undefined as never);
  writeFileSpy = jest
    .spyOn(fs, "writeFile")
    .mockResolvedValue(undefined as never);
  unlinkSpy = jest.spyOn(fs, "unlink").mockResolvedValue(undefined as never);
});

afterEach(() => {
  mkdirSpy.mockRestore();
  writeFileSpy.mockRestore();
  unlinkSpy.mockRestore();
});

/** The write target of the last `fs.writeFile` call, normalized. */
function lastWriteTarget(): string {
  const calls = writeFileSpy.mock.calls;
  return posix(calls[calls.length - 1]?.[0]);
}

describe("updatePage old-path containment — both sinks share one decision", () => {
  it("a DB-derived old category escaping wiki/ reaches neither fs.unlink nor git.rm, and the new path is still written and added", async () => {
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "p1",
      slug: "page-a",
      title: "Page A",
      bodyText: "Body",
      category: "../../etc",
      updatedAt: now,
    });
    (prisma.archivePage.update as jest.Mock).mockResolvedValue({
      id: "p1",
      slug: "page-a",
      category: "entities",
    });

    await updatePage(ARCHIVE_ID, "page-a", { category: "entities" }, "admin-001");

    // New path is written and staged as before.
    expect(lastWriteTarget()).toMatch(/\/wiki\/entities\/page-a\.md$/);
    expect(gitMock.add).toHaveBeenCalledWith("wiki/entities/page-a.md");
    // The refusal must not skip the commit for the new path.
    expect(gitMock.commit).toHaveBeenCalledTimes(1);

    // Neither old-path sink is driven by the escaping relative path.
    expect(unlinkSpy).not.toHaveBeenCalled();
    expect(gitMock.rm).not.toHaveBeenCalled();
  });

  it("a legitimate category move still unlinks the old file, git-rm's the old relative path, adds the new one and commits", async () => {
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "p2",
      slug: "page-a",
      title: "Page A",
      bodyText: "Body",
      category: "entities",
      updatedAt: now,
    });
    (prisma.archivePage.update as jest.Mock).mockResolvedValue({
      id: "p2",
      slug: "page-a",
      title: "Page A",
      category: "concepts",
    });

    await updatePage(ARCHIVE_ID, "page-a", { category: "concepts" }, "admin-001");

    expect(unlinkSpy).toHaveBeenCalledTimes(1);
    expect(posix(unlinkSpy.mock.calls[0]?.[0])).toMatch(
      /\/wiki\/entities\/page-a\.md$/,
    );
    expect(gitMock.rm).toHaveBeenCalledWith("wiki/entities/page-a.md");
    expect(gitMock.add).toHaveBeenCalledWith("wiki/concepts/page-a.md");
    expect(gitMock.commit).toHaveBeenCalledTimes(1);
  });
});

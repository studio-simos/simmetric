// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Code review 249 CR-02 — every archive git write path takes the lock.
 *
 * `revertWikiEdit` (the undo route) and `propagateRename` (the merge route and
 * `updatePage`'s post-release rename) both write files and create a git commit.
 * Unlocked, two replicas can interleave `git add/commit` on one repository and
 * a run can record a peer's commit. `withPageLock` is replaced by a spy so the
 * assertion is about the ACQUISITION at each call site, not about the lock's
 * own behaviour (covered by wikiLockDetached / wikiLockDistributedSeam).
 */

import "./helpers/setupEnv";

const withPageLock = jest.fn(
  async (_archiveId: string, _slug: string, fn: () => Promise<unknown>) => fn(),
);

jest.mock("../services/wikiLockService", () => ({
  withPageLock: (id: string, slug: string, fn: () => Promise<unknown>) =>
    withPageLock(id, slug, fn),
}));

jest.mock("../utils/prisma", () => {
  const prisma = {
    wikiEditRun: {
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    archive: { findFirst: jest.fn() },
    archivePage: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  };
  return { __esModule: true, default: prisma };
});

jest.mock("../services/archiveService", () => ({
  getArchive: jest.fn(async () => ({ id: "archive-cr02", slug: "cr02-archive" })),
}));

const gitMock = {
  raw: jest.fn(async () => ""),
  add: jest.fn(async () => undefined),
  commit: jest.fn(async () => undefined),
};
jest.mock("simple-git", () => ({
  simpleGit: jest.fn(() => gitMock),
}));

// IN-03 (plan 249-12): the initial-revert cleanup probes `.git/REVERT_HEAD`
// through `fs.access` before it may run the destructive `reset --hard`. The
// probe is the case under test, so the filesystem is fully mocked: `access`
// resolves only when a test says a revert is genuinely in progress.
const mockAccess = jest.fn(async (_target: string): Promise<void> => undefined);
const mockReadFile = jest.fn(
  async (_target: string, _encoding: string): Promise<string> =>
    "---\ntitle: Page A\n---\n\n# Page A\n\nBody",
);
jest.mock("fs/promises", () => ({
  __esModule: true,
  default: {
    access: (target: string) => mockAccess(target),
    readFile: (target: string, encoding: string) =>
      mockReadFile(target, encoding),
  },
}));

import prisma from "../utils/prisma";
import { revertWikiEdit } from "../services/wikiWriteService";
import { propagateRename } from "../services/archiveBacklinkService";

const ARCHIVE_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  withPageLock.mockClear();
  gitMock.raw.mockReset();
  gitMock.raw.mockResolvedValue("");
  (prisma.wikiEditRun.updateMany as jest.Mock).mockClear();
  mockAccess.mockReset();
  // Default: a revert IS in progress, so the cleanup may abort it. Cases that
  // assert the non-conflict branch reject this probe explicitly.
  mockAccess.mockResolvedValue(undefined);
  mockReadFile.mockReset();
  mockReadFile.mockResolvedValue(
    "---\ntitle: Page A\n---\n\n# Page A\n\nBody",
  );
});

describe("CR-02 — archive git writes hold the per-archive lock", () => {
  it("revertWikiEdit acquires the archive lock before reverting", async () => {
    (prisma.wikiEditRun.findUnique as jest.Mock).mockResolvedValue({
      id: "run-1",
      archiveId: ARCHIVE_ID,
      pageSlug: "page-a",
      status: "APPLIED",
      previewJson: { commitHash: "abc1234" },
    });
    // No page row: the lock is taken, then the revert aborts cleanly.
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(revertWikiEdit("run-1", "admin-001")).rejects.toThrow(/Page not found/);

    expect(withPageLock).toHaveBeenCalledTimes(1);
    expect(withPageLock.mock.calls[0]![0]).toBe(ARCHIVE_ID);
  });

  it("revertWikiEdit refuses a DB-derived path outside wiki/ (security review)", async () => {
    (prisma.wikiEditRun.findUnique as jest.Mock).mockResolvedValue({
      id: "run-evil",
      archiveId: ARCHIVE_ID,
      pageSlug: "../../etc/passwd",
      status: "APPLIED",
      previewJson: { commitHash: "abc1234" },
    });
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "p-evil",
      slug: "../../etc/passwd",
      category: "docs",
    });

    await expect(revertWikiEdit("run-evil", "admin-001")).rejects.toThrow(
      /outside the archive wiki directory/
    );
    expect(gitMock.raw).toHaveBeenCalledWith(["revert", "--abort"]);
  });

  it("revertWikiEdit cleans up a CONFLICTED initial revert before rethrowing (CR-02)", async () => {
    (prisma.wikiEditRun.findUnique as jest.Mock).mockResolvedValue({
      id: "run-conflict",
      archiveId: ARCHIVE_ID,
      pageSlug: "page-a",
      status: "APPLIED",
      previewJson: { commitHash: "abc1234" },
    });
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "p-conflict",
      slug: "page-a",
      category: "entities",
    });
    // The first revert exits non-zero (conflict); git left REVERT_HEAD behind,
    // so the probe succeeds and the abort must run.
    mockAccess.mockResolvedValue(undefined);
    (gitMock.raw as jest.Mock).mockImplementation(async (args: string[]) => {
      if (args[0] === "revert" && args[1] === "--no-commit") {
        throw new Error("CONFLICT (content): Merge conflict in wiki/entities/page-a.md");
      }
      return "";
    });

    await expect(revertWikiEdit("run-conflict", "admin-001")).rejects.toThrow(
      /Automatic undo failed due to conflicts/
    );
    expect(gitMock.raw).toHaveBeenCalledWith(["revert", "--abort"]);
    // The run stays APPLIED: the conflicted revert never reached a transition.
    expect(prisma.wikiEditRun.updateMany).not.toHaveBeenCalled();
  });

  it("a NON-conflict initial revert never runs reset --hard and reports the real cause (IN-03)", async () => {
    (prisma.wikiEditRun.findUnique as jest.Mock).mockResolvedValue({
      id: "run-noconflict",
      archiveId: ARCHIVE_ID,
      pageSlug: "page-a",
      status: "APPLIED",
      previewJson: { commitHash: "abc1234" },
    });
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "p-noconflict",
      slug: "page-a",
      category: "entities",
    });
    // No REVERT_HEAD: the failure happened BEFORE git started a revert
    // (a pruned/rewritten revision). `revert --abort` would fail too, which is
    // exactly what made the old code fall through to `reset --hard HEAD`.
    mockAccess.mockRejectedValue(
      Object.assign(new Error("ENOENT: no such file or directory"), {
        code: "ENOENT",
      }),
    );
    (gitMock.raw as jest.Mock).mockImplementation(async (args: string[]) => {
      if (args[0] === "revert" && args[1] === "--no-commit") {
        throw new Error("fatal: bad revision 'abc1234'");
      }
      if (args[0] === "revert" && args[1] === "--abort") {
        throw new Error("fatal: no revert in progress");
      }
      return "";
    });

    const outcome = await revertWikiEdit("run-noconflict", "admin-001").then(
      () => null,
      (err: unknown) => err,
    );

    expect(outcome).toBeInstanceOf(Error);
    const message = (outcome as Error).message;
    // On HEAD 2c02fca0c the message is hard-coded "due to conflicts".
    expect(message).toContain("bad revision");
    expect(message).not.toContain("conflicts");
    // On HEAD 2c02fca0c this reset discards every uncommitted archive change.
    expect(gitMock.raw).not.toHaveBeenCalledWith(["reset", "--hard", "HEAD"]);
    // The run stays APPLIED: the failed revert never reached a transition.
    expect(prisma.wikiEditRun.updateMany).not.toHaveBeenCalled();
  });

  it("propagateRename acquires the archive lock before writing referring pages", async () => {
    (prisma.archive.findFirst as jest.Mock).mockResolvedValue({
      id: ARCHIVE_ID,
      slug: "cr02-archive",
      deletedAt: null,
    });
    // No referring page: zero writes, but the acquisition already happened.
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([]);

    await expect(propagateRename(ARCHIVE_ID, "old", "new", "admin-001")).resolves.toBe(0);

    expect(withPageLock).toHaveBeenCalledTimes(1);
    expect(withPageLock.mock.calls[0]![0]).toBe(ARCHIVE_ID);
  });
});

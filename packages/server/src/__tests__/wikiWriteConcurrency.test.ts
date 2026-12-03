// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 249 Plan 07 — CR-01: the WikiEditRun transition is arbitrated inside
 * the archive lock.
 *
 * `withPageLock` serializes bodies but does not arbitrate a run's state, so
 * two approvals (or two undos) of ONE run could both write the page. The
 * service now re-reads the run as the FIRST statement inside the lock and
 * transitions with a status-filtered `updateMany`; the loser reads a terminal
 * status and throws `WikiEditStateError` before touching the page or git.
 *
 * `wikiLockService` is deliberately NOT mocked: the real in-process chain is
 * what serializes the two callers, so this suite observes the actual
 * interleaving rather than a hand-rolled barrier.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const prisma = {
    wikiEditRun: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    archive: { findFirst: jest.fn() },
    archivePage: { findFirst: jest.fn(), update: jest.fn() },
  };
  return { __esModule: true, default: prisma };
});

jest.mock("../services/archiveConfigService", () => ({
  getArchiveConfig: jest.fn(async () => undefined),
}));

jest.mock("../services/archiveService", () => ({
  getArchive: jest.fn(async () => ({ id: "archive-cc", slug: "cc-archive" })),
}));

jest.mock("../services/archivePageService", () => ({
  createPage: jest.fn(async () => ({
    id: "page-1",
    slug: "concurrent-page",
    category: "entities",
  })),
  updatePage: jest.fn(async () => ({
    id: "page-1",
    slug: "concurrent-page",
    category: "entities",
  })),
  getPage: jest.fn(),
}));

jest.mock("../services/archiveBacklinkService", () => ({
  establishBacklinks: jest.fn(async () => undefined),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

jest.mock("fs/promises", () => ({
  __esModule: true,
  default: {
    readFile: jest.fn(async () => "---\ntitle: Concurrent\n---\n\n# Concurrent\n\nBody"),
  },
}));

const gitMock = {
  log: jest.fn(async () => ({ latest: { hash: "abc1234" } })),
  raw: jest.fn(async () => ""),
  add: jest.fn(async () => undefined),
  commit: jest.fn(async () => undefined),
};
jest.mock("simple-git", () => ({
  __esModule: true,
  simpleGit: jest.fn(() => gitMock),
}));

import prisma from "../utils/prisma";
import { createPage } from "../services/archivePageService";
import { establishBacklinks } from "../services/archiveBacklinkService";
import {
  applyWikiEdit,
  rejectWikiEdit,
  revertWikiEdit,
  WikiEditStateError,
} from "../services/wikiWriteService";

const RUN_ID = "9c7e8400-e29b-41d4-a716-446655440777";
const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440102";
const PAGE_SLUG = "concurrent-page";
const USER = "user-1";

interface RunRecord {
  id: string;
  archiveId: string;
  pageSlug: string;
  action: string;
  previewJson: Record<string, unknown>;
}

let runState: RunRecord;
let status: string;

// Deferred barrier: OPT-IN per test. When armed, the first TWO lookups await a
// promise resolved only once the second arrives, so both callers read the same
// pre-lock status and the race is genuinely concurrent. In-lock re-reads
// resolve immediately (they must observe the winner's transition).
let barrierArmed = false;
let preLockLookups = 0;
let releaseBarrier!: () => void;
let barrier: Promise<void> | undefined;

function armBarrier(): void {
  barrierArmed = true;
  preLockLookups = 0;
  barrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  runState = {
    id: RUN_ID,
    archiveId: ARCHIVE_ID,
    pageSlug: PAGE_SLUG,
    action: "create",
    previewJson: {
      oldContent: "",
      newContent: "# Concurrent\n\nBody",
      category: "entities",
      commitHash: "abc1234",
    },
  };
  status = "PENDING";
  barrierArmed = false;
  preLockLookups = 0;
  barrier = undefined;

  (prisma.wikiEditRun.findUnique as jest.Mock).mockImplementation(async () => {
    if (barrierArmed && preLockLookups < 2) {
      preLockLookups += 1;
      if (preLockLookups === 2) releaseBarrier();
      await barrier;
    }
    return { ...runState, status };
  });

  (prisma.wikiEditRun.updateMany as jest.Mock).mockImplementation(
    async ({
      where,
      data,
    }: {
      where: { status: unknown };
      data: { status?: string };
    }) => {
      // A status-less update (the commit-hash persist onto the claimed run)
      // performs no transition and always matches the row we hold.
      if (data.status === undefined) return { count: 1 };
      const filter = where.status;
      const allowed: string[] =
        typeof filter === "string"
          ? [filter]
          : (filter as { in: string[] }).in;
      if (!allowed.includes(status)) return { count: 0 };
      status = data.status;
      return { count: 1 };
    },
  );
  (prisma.wikiEditRun.update as jest.Mock).mockResolvedValue({});

  (createPage as jest.Mock).mockResolvedValue({
    id: "page-1",
    slug: PAGE_SLUG,
    category: "entities",
  });
  (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.archivePage.update as jest.Mock).mockResolvedValue({});
  (gitMock.log as jest.Mock).mockResolvedValue({ latest: { hash: "abc1234" } });
  (gitMock.raw as jest.Mock).mockResolvedValue("");
  (gitMock.add as jest.Mock).mockResolvedValue(undefined);
  (gitMock.commit as jest.Mock).mockResolvedValue(undefined);
});

describe("CR-01 — one WikiEditRun transition per run, under the archive lock", () => {
  it("two concurrent approvals perform exactly ONE page write; the loser sees WikiEditStateError", async () => {
    armBarrier();

    const results = await Promise.allSettled([
      applyWikiEdit(RUN_ID, USER),
      applyWikiEdit(RUN_ID, USER),
    ]);

    expect(createPage).toHaveBeenCalledTimes(1);
    expect(status).toBe("APPLIED");

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(WikiEditStateError);
    expect((rejected[0]!.reason as WikiEditStateError).status).toBe("APPLIED");
  });

  it("two concurrent undos perform exactly ONE revert; the loser sees WikiEditStateError", async () => {
    status = "APPLIED";
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "page-1",
      slug: PAGE_SLUG,
      category: "entities",
    });
    armBarrier();

    const results = await Promise.allSettled([
      revertWikiEdit(RUN_ID, USER),
      revertWikiEdit(RUN_ID, USER),
    ]);

    const revertCalls = (gitMock.raw as jest.Mock).mock.calls.filter(
      (call) => call[0]?.[0] === "revert" && call[0]?.[1] === "--no-commit",
    );
    expect(revertCalls).toHaveLength(1);
    expect(revertCalls[0]![0]).toEqual(["revert", "--no-commit", "abc1234"]);

    const revertedTransitions = (prisma.wikiEditRun.updateMany as jest.Mock).mock.calls.filter(
      (call) => call[0]?.data?.status === "REVERTED",
    );
    expect(revertedTransitions).toHaveLength(1);
    expect(status).toBe("REVERTED");

    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(WikiEditStateError);
  });

  it("a terminal-status run rejects at the PRE-LOCK guard without writing the page", async () => {
    // No barrier: a single call resolves at once. This is the interleaving a
    // deferred-barrier test cannot reach — the run was already terminal before
    // the caller entered the service at all.
    status = "APPLIED";

    await expect(applyWikiEdit(RUN_ID, USER)).rejects.toBeInstanceOf(WikiEditStateError);
    expect(createPage).not.toHaveBeenCalled();
    expect(gitMock.log).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// CR-01 v2 (plan 249-11) — the claim is the FIRST side effect inside the lock,
// not the last. These three cases pin the ORDER, not just the presence:
//   (a) the page write observes an APPLIED run (claim before write);
//   (b) a lost claim writes nothing and reports the FRESH status (IN-01);
//   (c) a failure before the page write releases the claim (T-249-27).
// ---------------------------------------------------------------------------

describe("CR-01 v2 — the run is claimed before the page write", () => {
  it("the page write observes the run already APPLIED (claim precedes createPage)", async () => {
    let observedStatusAtWrite: string | undefined;
    (createPage as jest.Mock).mockImplementationOnce(async () => {
      observedStatusAtWrite = status;
      return { id: "page-1", slug: PAGE_SLUG, category: "entities" };
    });

    await applyWikiEdit(RUN_ID, USER);

    expect(createPage).toHaveBeenCalledTimes(1);
    // On HEAD 2c02fca0c this is "PENDING": the transition ran after the write.
    expect(observedStatusAtWrite).toBe("APPLIED");
    expect(status).toBe("APPLIED");
  });

  it("a lost claim writes no page and reports the freshly read status (IN-01)", async () => {
    // The run is PENDING when the caller enters. Between that read and the
    // transition the winner moved it to REJECTED — so the arbitration attempt
    // matches zero rows. The service must report REJECTED, the status a peer
    // actually left behind, not the PENDING snapshot it read earlier.
    let freshReadArmed = false;
    (prisma.wikiEditRun.findUnique as jest.Mock).mockImplementation(async () => ({
      ...runState,
      status: freshReadArmed ? "REJECTED" : "PENDING",
    }));
    (prisma.wikiEditRun.updateMany as jest.Mock).mockImplementationOnce(
      async () => {
        freshReadArmed = true;
        return { count: 0 };
      },
    );

    const outcome = await applyWikiEdit(RUN_ID, USER).then(
      () => null,
      (err: unknown) => err,
    );

    expect(outcome).toBeInstanceOf(WikiEditStateError);
    // On HEAD 2c02fca0c this reported "PENDING" (the stale pre-transition
    // snapshot) and had already written the page by then.
    expect((outcome as WikiEditStateError).status).toBe("REJECTED");
    expect(createPage).not.toHaveBeenCalled();
    expect(gitMock.log).not.toHaveBeenCalled();
  });

  it("a failed page write releases the claim back to PENDING", async () => {
    (createPage as jest.Mock).mockRejectedValueOnce(new Error("write failed"));

    await expect(applyWikiEdit(RUN_ID, USER)).rejects.toThrow("write failed");

    expect(status).toBe("PENDING");
    const release = (prisma.wikiEditRun.updateMany as jest.Mock).mock.calls.find(
      (call) => call[0]?.data?.status === "PENDING",
    );
    expect(release).toBeDefined();
    expect(release![0].where).toEqual({ id: RUN_ID, status: "APPLIED" });
    expect(gitMock.log).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// CR-01 v2 (plan 249-11, Task 2) — approve and reject are writers of the SAME
// terminal state. They serialize on the same per-page lock, and the reject
// transition is conditional on PENDING so it can never overwrite APPLIED.
// ---------------------------------------------------------------------------

describe("CR-01 v2 — approve and reject race on one run under one lock", () => {
  it("approve↔reject: the reject that arrives after the claim loses and the run stays APPLIED", async () => {
    let releaseCreatePage!: () => void;
    const createPageGate = new Promise<void>((resolve) => {
      releaseCreatePage = resolve;
    });
    let noteCreatePageEntered!: () => void;
    const createPageEntered = new Promise<void>((resolve) => {
      noteCreatePageEntered = resolve;
    });

    (createPage as jest.Mock).mockImplementationOnce(async () => {
      // The approval reached the page write, so the claim has ALREADY moved
      // the run to APPLIED.
      noteCreatePageEntered();
      await createPageGate;
      return { id: "page-1", slug: PAGE_SLUG, category: "entities" };
    });

    const approve = applyWikiEdit(RUN_ID, USER);
    await createPageEntered;
    const reject = rejectWikiEdit(RUN_ID, USER);
    releaseCreatePage();

    const [approveResult, rejectResult] = await Promise.allSettled([
      approve,
      reject,
    ]);

    expect(approveResult.status).toBe("fulfilled");
    expect(rejectResult.status).toBe("rejected");
    const reason = (rejectResult as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(WikiEditStateError);
    expect((reason as WikiEditStateError).status).toBe("APPLIED");
    expect(status).toBe("APPLIED");
    expect(createPage).toHaveBeenCalledTimes(1);
  });

  it("reject↔approve: once REJECTED, an approval writes nothing", async () => {
    await rejectWikiEdit(RUN_ID, USER);
    expect(status).toBe("REJECTED");

    const outcome = await applyWikiEdit(RUN_ID, USER).then(
      () => null,
      (err: unknown) => err,
    );

    expect(outcome).toBeInstanceOf(WikiEditStateError);
    expect((outcome as WikiEditStateError).status).toBe("REJECTED");
    expect(createPage).not.toHaveBeenCalled();
    expect(gitMock.log).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// WR-03 (plan 249-12) — `createPage` suffixes the slug on a collision, so only
// its RETURN VALUE names the page that was actually created. The requested
// `pageSlug` still names the pre-existing row. These cases pin the returned
// slug as the one that drives backlinks, the run record and the later undo;
// on HEAD 2c02fca0c all three follow the requested (wrong) slug instead.
// ---------------------------------------------------------------------------

interface PersistedRunCall {
  data?: { status?: string; previewJson?: Record<string, unknown> };
}

describe("WR-03 — the page createPage actually created drives backlinks, the run and the undo", () => {
  const CREATED_SLUG = "concurrent-page-2";

  it("a collision suffix from createPage reaches establishBacklinks and the persisted run", async () => {
    (createPage as jest.Mock).mockResolvedValueOnce({
      id: "page-2",
      slug: CREATED_SLUG,
      category: "entities",
    });

    await applyWikiEdit(RUN_ID, USER);

    // Backlinks must point at the NEW page, not the pre-existing collision.
    expect(establishBacklinks).toHaveBeenCalledWith(
      ARCHIVE_ID,
      CREATED_SLUG,
      "# Concurrent\n\nBody",
      USER,
    );

    const persist = (
      prisma.wikiEditRun.updateMany as jest.Mock
    ).mock.calls.find(
      (call: [PersistedRunCall]) =>
        call[0]?.data?.previewJson?.commitHash === "abc1234",
    ) as [PersistedRunCall] | undefined;
    expect(persist).toBeDefined();
    expect(persist![0].data!.previewJson!.createdSlug).toBe(CREATED_SLUG);
  });

  it("undo resolves the suffixed page by the recorded createdSlug", async () => {
    status = "APPLIED";
    runState.previewJson = {
      ...runState.previewJson,
      createdSlug: CREATED_SLUG,
    };
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "page-2",
      slug: CREATED_SLUG,
      category: "entities",
    });

    await revertWikiEdit(RUN_ID, USER);

    expect(prisma.archivePage.findFirst).toHaveBeenCalledWith({
      where: { archiveId: ARCHIVE_ID, slug: CREATED_SLUG, deletedAt: null },
    });
  });

  it("undo falls back to the run's requested slug for runs written before createdSlug", async () => {
    status = "APPLIED";
    (prisma.archivePage.findFirst as jest.Mock).mockResolvedValue({
      id: "page-1",
      slug: PAGE_SLUG,
      category: "entities",
    });

    // beforeEach's previewJson carries no createdSlug — the pre-249-12 shape.
    await revertWikiEdit(RUN_ID, USER);

    expect(prisma.archivePage.findFirst).toHaveBeenCalledWith({
      where: { archiveId: ARCHIVE_ID, slug: PAGE_SLUG, deletedAt: null },
    });
  });
});

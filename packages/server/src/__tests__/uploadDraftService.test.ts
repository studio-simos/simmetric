// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck

/**
 * Phase 210 (FILEORG-01, D-03) — uploadDraftService OCR persistent-copy
 * relocation + restore gating.
 *
 * Pins:
 *   1. dispatchKbLeg writes the persistent OCR copy under the per-user v2
 *      destination `storage/uploads/ocr-sources/{org}/users/{folder}/`
 *      (RESEARCH Open Q5 — INSIDE the existing uploads prefix, no new
 *      top-level storage namespace; 184 D-07 LocalFS-only preserved).
 *   2. tryRestoreDraftFromOcrCopy is BYTE-IDENTICAL: v2-layout rows return
 *      false (their per-user copies are not in the legacy OCR_SOURCES_DIR —
 *      the accepted restore narrowing, pinned as an explicit edge), legacy
 *      rows keep the exact copy-back behavior from OCR_SOURCES_DIR.
 */
import "./helpers/setupEnv";

import path from "path";

// --- Prisma mock (TDZ-safe factory — uploadDraftReaperJob.test.ts shape) ---
jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    user: { findUnique: jest.fn() },
    archiveImportJob: { create: jest.fn(), update: jest.fn() },
    uploadDraft: { update: jest.fn() },
    workspace: { findUnique: jest.fn() },
    // 261205-jg3 (D-06): dispatchRagLeg creates the Document row before the
    // shared forwardToCollector image branch runs.
    document: { create: jest.fn(async () => ({ id: "doc-1" })) },
    // FT-1 + QT-4: the KB leg stamps the workspaceId into the ocrJob's result
    // JSON (the usage-ledger arm keys it) — the mock needs the method.
    ocrJob: { update: jest.fn(async () => ({})) },
    // Audit fix: AIJ creation inherits the archive's organizationId.
    archive: { findUnique: jest.fn(async () => ({ organizationId: "org-abc" })) },
  },
  withSoftDelete: (where: unknown) => where,
}));
const mockPrisma = require("../utils/prisma").default;

// --- logger (silent) ------------------------------------------------------
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

// --- heavy import isolation ----------------------------------------------
// uploadDraftService imports forwardToCollector from ../routes/documents —
// mock the router module to keep the suite light (no pdfjs/collector chain).
jest.mock("../routes/documents", () => ({
  __esModule: true,
  default: { use: () => {} },
  forwardToCollector: jest.fn(() => Promise.resolve()),
}));
jest.mock("./../services/archiveImportService", () => ({
  dispatchUploadToArchive: jest.fn(() => Promise.resolve({ jobId: "job-1" })),
}));
jest.mock("../services/ocrJobService", () => ({
  createOcrJob: jest.fn(() => Promise.resolve({ id: "ocr-job-1" })),
  cancelOcrJob: jest.fn(),
  parseOcrJobResult: jest.fn((r: unknown) => (r && typeof r === "object" ? r : {})),
}));
jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(() => ({ key: "k", value: "" })),
  seedConfigDefaults: jest.fn(),
}));
// Phase 184 (D-06): provider mock surface (readDraftSourceBuffer's
// new-layout arm reads through provider.get).
jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

// --- fs mock: control the write/copy/exists arms, keep the rest real -----
jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return {
    ...actual,
    writeFileSync: jest.fn(),
    mkdirSync: jest.fn(),
    existsSync: jest.fn(),
    copyFileSync: jest.fn(),
    readFileSync: actual.readFileSync,
  };
});

// ADV-07 (D-04): controllable attach surface — raw `(...args)` forwarding
// preserves real call arity (a fixed-arity wrapper would pad two-argument
// calls and hide the pre-fix branch).
const mockAttachHoldToDocument = jest.fn();
const mockReleaseIngestHold = jest.fn();

jest.mock("../services/costQuotaService", () => ({
  __esModule: true,
  ...jest.requireActual("../services/costQuotaService"),
  attachHoldToDocument: (...args: unknown[]) => mockAttachHoldToDocument(...args),
  releaseIngestHold: (...args: unknown[]) => mockReleaseIngestHold(...args),
}));

import fs from "fs";
import { dispatchKbLeg, dispatchRagLeg, tryRestoreDraftFromOcrCopy } from "../services/uploadDraftService";
import { mockProviderGet } from "./helpers/mockStorageProvider";
import { forwardToCollector } from "../routes/documents";

const mockFsWriteFileSync = fs.writeFileSync as unknown as jest.Mock;
const mockFsExistsSync = fs.existsSync as unknown as jest.Mock;
const mockFsCopyFileSync = fs.copyFileSync as unknown as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

const UUID_USER = "a1b2c3d4-1111-4111-8111-111111111111";

const draftFixture = (overrides: Record<string, unknown> = {}) => ({
  id: "draft-uuid-1234",
  workspaceId: "ws-1",
  organizationId: "org-abc",
  uploadedBy: UUID_USER,
  assignedArchiveId: null,
  ragEnabled: false,
  kbEnabled: false,
  filePath: "storage/uploads/drafts/staged-xyz.pdf",
  storageKey: `${"org-abc"}/users/alice-a1b2c3/uploads/drafts/9f1c-2a3b-x.pdf`,
  originalName: "preventivo.pdf",
  originalNameRaw: null,
  fileSize: 11,
  mimeType: "application/pdf",
  parseStatus: "uploaded",
  ragJobId: null,
  kbJobId: null,
  expiresAt: new Date(Date.now() + 86400000),
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe("dispatchKbLeg — Phase 210 per-user OCR persistent copy (FILEORG-01, D-03)", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "alice" });
    mockPrisma.archiveImportJob.create.mockResolvedValue({ id: "aij-1" });
    mockPrisma.archiveImportJob.update.mockResolvedValue({});
    mockPrisma.uploadDraft.update.mockResolvedValue({});
    mockPrisma.workspace.findUnique.mockResolvedValue({ id: "ws-1", name: "WS" });
    mockProviderGet.mockResolvedValue(Buffer.from("draft-bytes"));
    (fs.mkdirSync as unknown as jest.Mock).mockImplementation(() => {});
  });

  it("writes the OCR persistent copy under storage/uploads/ocr-sources/{org}/users/{folder}/", async () => {
    const draft = draftFixture();

    await dispatchKbLeg(draft, "arch-1");

    // The write lands at the per-user v2 destination with the unchanged
    // `${draft.id}_${draft.originalName}` leaf (alice-a1b2c3 = username +
    // code6 of the uuid userId).
    expect(mockFsWriteFileSync).toHaveBeenCalledTimes(1);
    const [writePath] = mockFsWriteFileSync.mock.calls[0] as [string, Buffer];
    expect(writePath).toMatch(
      /storage\/uploads\/ocr-sources\/org-abc\/users\/alice-a1b2c3\/draft-uuid-1234_preventivo\.pdf$/,
    );
    // RESEARCH Open Q5 / Pitfall 9: the destination sits INSIDE the existing
    // storage/uploads prefix — never a new top-level storage namespace.
    expect(writePath.startsWith(path.resolve(process.cwd(), "storage", "uploads"))).toBe(true);
    // The LEGACY module-scope dir is NOT the write destination anymore.
    expect(writePath).not.toContain(path.join("storage", "ocr-sources"));
    // The copy source is the provider (new-layout row → provider.get arm).
    expect(mockProviderGet).toHaveBeenCalledWith(draft.storageKey);
    // The OcrJob rides the persistent copy path (9th arg).
    const { createOcrJob } = jest.requireMock("../services/ocrJobService");
    expect(createOcrJob).toHaveBeenCalledWith(
      "arch-1", "OCR", UUID_USER, "preventivo.pdf",
      undefined, undefined, undefined, undefined,
      expect.stringMatching(/ocr-sources\/org-abc\/users\/alice-a1b2c3\/draft-uuid-1234_preventivo\.pdf$/),
    );
  });

  it("fail-soft folder: a missing User row lands the copy under unknown-{code6} (D-05, write never blocks)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const draft = draftFixture();

    await expect(dispatchKbLeg(draft, "arch-1")).resolves.toBeDefined();

    expect(mockFsWriteFileSync).toHaveBeenCalledTimes(1);
    const [writePath] = mockFsWriteFileSync.mock.calls[0] as [string, Buffer];
    expect(writePath).toMatch(
      /storage\/uploads\/ocr-sources\/org-abc\/users\/unknown-a1b2c3\/draft-uuid-1234_preventivo\.pdf$/,
    );
  });
});

describe("tryRestoreDraftFromOcrCopy — byte-identical gating (Phase 210 narrowing pinned)", () => {
  beforeEach(() => {
    // Legacy OCR_SOURCES_DIR probe target (the ONLY source the helper reads).
    mockFsExistsSync.mockReturnValue(false);
  });

  it("v2-layout row: the legacy copy does not exist for it → false (accepted restore narrowing)", async () => {
    const draft = draftFixture({
      // v2 storageKey (no `storage/` substring) — the route guard treats it
      // as new-layout; the helper itself stays key-agnostic and probes the
      // LEGACY dir, where a v2 copy is never written.
      filePath: "storage/uploads/drafts/v2-gone.pdf",
    });

    const restored = tryRestoreDraftFromOcrCopy(draft);

    expect(restored).toBe(false);
    // The probe went to the LEGACY dir with the unchanged naming — NOT the
    // per-user dir (the narrowing is explicit, not silent).
    expect(mockFsExistsSync).toHaveBeenCalledWith(
      path.join(path.resolve(process.cwd(), "storage", "ocr-sources"), `${draft.id}_${draft.originalName}`),
    );
    expect(mockFsCopyFileSync).not.toHaveBeenCalled();
  });

  it("legacy row: reads from OCR_SOURCES_DIR and copies back into drafts (byte-identical)", () => {
    const draft = draftFixture({
      id: "draft-legacy-1",
      originalName: "legacy-x.pdf",
      filePath: "storage/uploads/drafts/legacy-gone.pdf",
    });
    const legacyCopyPath = path.join(
      path.resolve(process.cwd(), "storage", "ocr-sources"),
      `${draft.id}_${draft.originalName}`,
    );
    mockFsExistsSync.mockImplementation((p: string) => p === legacyCopyPath);

    const restored = tryRestoreDraftFromOcrCopy(draft);

    expect(restored).toBe(true);
    expect(mockFsCopyFileSync).toHaveBeenCalledWith(legacyCopyPath, path.resolve(draft.filePath));
  });

  it("text/url drafts are a no-op (no disk artifacts — gate unchanged)", () => {
    const draft = draftFixture({ mimeType: "text/url", storageKey: "https://example.com/a" });

    expect(tryRestoreDraftFromOcrCopy(draft)).toBe(false);
    expect(mockFsExistsSync).not.toHaveBeenCalled();
  });
});

// =========================================================================
// 261205-jg3 (D-01/D-06) — the RAG leg hands the image MIME to the shared
// forwardToCollector image branch; the Document row exists before dispatch.
// =========================================================================
describe("dispatchRagLeg image handoff (261205-jg3)", () => {
  it("image draft → sourceMimeType rides the forwardToCollector options after document.create", async () => {
    const mockedForward = forwardToCollector as unknown as jest.Mock;
    mockedForward.mockClear();
    (mockPrisma.workspace.findUnique as jest.Mock).mockResolvedValue({ id: "ws-1", name: "WS" });
    (mockPrisma.document.create as jest.Mock).mockClear().mockResolvedValue({ id: "doc-1" });
    (mockPrisma.uploadDraft.update as jest.Mock).mockResolvedValue({});

    const draft = draftFixture({ mimeType: "image/png", originalName: "scan.png" });
    const result = await dispatchRagLeg(draft);

    expect(result).toEqual({ ragJobId: "doc-1" });
    expect(mockPrisma.document.create).toHaveBeenCalledTimes(1);
    expect(mockedForward).toHaveBeenCalledTimes(1);
    const args = mockedForward.mock.calls[0];
    expect(args[0]).toBe("doc-1");
    expect(args[8]).toEqual(
      expect.objectContaining({
        deleteSourceOnFailure: false,
        sourceMimeType: "image/png",
        organizationId: "org-abc",
      }),
    );
    // The row must exist before the collector dispatch (it carries the
    // documentId the status callback settles).
    expect((mockPrisma.document.create as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      mockedForward.mock.invocationCallOrder[0],
    );
  });
});

// Audit fix: the RAG leg used to await forwardToCollector (the full collector
// ingest) BEFORE saving ragJobId — /assign blocked for the whole ingest and an
// aborted request lost the draft↔document link (duplicate on retry).
describe("dispatchRagLeg non-blocking RAG ingest (audit fix)", () => {
  it("persists ragJobId before the ingest starts and returns while forwardToCollector is still pending", async () => {
    const mockedForward = forwardToCollector as unknown as jest.Mock;
    let resolveForward!: () => void;
    mockedForward.mockReset();
    mockedForward.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveForward = resolve; }),
    );
    (mockPrisma.workspace.findUnique as jest.Mock).mockResolvedValue({ id: "ws-1", name: "WS" });
    (mockPrisma.document.create as jest.Mock).mockResolvedValue({ id: "doc-async" });
    (mockPrisma.uploadDraft.update as jest.Mock).mockResolvedValue({});

    const draft = draftFixture({ mimeType: "image/png", originalName: "scan.png" });
    const result = await dispatchRagLeg(draft);

    expect(result).toEqual({ ragJobId: "doc-async" });
    const updateArg = (mockPrisma.uploadDraft.update as jest.Mock).mock.calls[0][0];
    expect(updateArg).toEqual({
      where: { id: "draft-uuid-1234" },
      data: { ragJobId: "doc-async", ragEnabled: true },
    });
    // The draft link is persisted BEFORE the collector dispatch starts.
    expect(
      (mockPrisma.uploadDraft.update as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan(mockedForward.mock.invocationCallOrder[0]);
    // Returned while the ingest promise is still pending (no HTTP block).
    expect(mockedForward).toHaveBeenCalledTimes(1);
    resolveForward();
    await Promise.resolve();
    mockedForward.mockImplementation(() => Promise.resolve());
  });
});

// Audit fix: a pre-dispatch failure (e.g. a concurrent row-create error) must
// release the reserved ingest holds instead of stranding them until the reaper.
describe("dispatchRagLeg hold release on pre-dispatch failure (audit fix)", () => {
  it("releases the reserved hold when the Document row cannot be created", async () => {
    mockReleaseIngestHold.mockReset().mockResolvedValue(undefined);
    (mockPrisma.workspace.findUnique as jest.Mock).mockResolvedValue({ id: "ws-1", name: "WS" });
    (mockPrisma.document.create as jest.Mock).mockRejectedValueOnce(new Error("unique race"));

    const hold = { costHoldId: "cost-h", tokenHoldId: "tok-h", dispatchId: "d-1" };
    await expect(dispatchRagLeg(draftFixture({ mimeType: "image/png", originalName: "scan.png" }), hold)).rejects.toThrow(
      "unique race",
    );

    expect(mockReleaseIngestHold).toHaveBeenCalledTimes(1);
    expect(mockReleaseIngestHold).toHaveBeenCalledWith(hold);
  });
});

// =========================================================================
// ADV-07 (D-04) — dispatchRagLeg attach calls are unconditional three-argument
// calls; the outer empty-id guards and multipart spread stay intact.
// =========================================================================
describe("dispatchRagLeg attach call arity (ADV-07)", () => {
  beforeEach(() => {
    mockAttachHoldToDocument.mockReset().mockResolvedValue(undefined);
    (mockPrisma.workspace.findUnique as jest.Mock).mockResolvedValue({ id: "ws-1", name: "WS" });
    (mockPrisma.document.create as jest.Mock).mockResolvedValue({ id: "doc-1" });
    (mockPrisma.uploadDraft.update as jest.Mock).mockResolvedValue({});
  });

  it("hold without dispatchId: both walls attach with three arguments and undefined third", async () => {
    const draft = draftFixture({ mimeType: "image/png", originalName: "scan.png" });
    await dispatchRagLeg(draft, { costHoldId: "cost-1", tokenHoldId: "token-1", estimateCents: 1 });

    expect(mockAttachHoldToDocument).toHaveBeenCalledTimes(2);
    expect(mockAttachHoldToDocument.mock.calls[0]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[0]).toEqual(["cost-1", "doc-1", undefined]);
    expect(mockAttachHoldToDocument.mock.calls[1]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[1]).toEqual(["token-1", "doc-1", undefined]);
  });

  it("hold with dispatchId: both walls attach with the minted identity as third argument", async () => {
    const draft = draftFixture({ mimeType: "image/png", originalName: "scan.png" });
    await dispatchRagLeg(draft, {
      costHoldId: "cost-1",
      tokenHoldId: "token-1",
      estimateCents: 1,
      dispatchId: "d-1",
    });

    expect(mockAttachHoldToDocument).toHaveBeenCalledTimes(2);
    expect(mockAttachHoldToDocument.mock.calls[0]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[0]).toEqual(["cost-1", "doc-1", "d-1"]);
    expect(mockAttachHoldToDocument.mock.calls[1]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[1]).toEqual(["token-1", "doc-1", "d-1"]);
  });

  it("empty hold ids trigger no attach call (outer guards preserved)", async () => {
    const draft = draftFixture({ mimeType: "image/png", originalName: "scan.png" });
    await dispatchRagLeg(draft, { costHoldId: "", tokenHoldId: "", estimateCents: 0 });

    expect(mockAttachHoldToDocument).not.toHaveBeenCalled();
  });
});
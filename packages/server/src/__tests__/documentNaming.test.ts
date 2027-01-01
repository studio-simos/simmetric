// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 211 (DOCS-01) — document naming pins.
 *
 * Task 211-01-01: direct upload stores the EXACT source file name in
 * Document.name (D-01), and the row's name rides the collector dispatch as
 * the multipart `documentName` field (D-09) so vector metadata cites the
 * stored name verbatim. The legacy default arm (callers that do not send the
 * field) keeps the byte-identical sanitized fallback.
 *
 * Mock surface mirrors documentUpload.test.ts (shared helpers, same jest.mock
 * preamble) so the route module loads identically.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: any) => where,
  };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn((key: string) => {
    if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "true" };
    if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
    if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
    return { value: "" };
  }),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/ragOcrService", () => ({
  extractTextFromPdf: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
import { createApp } from "../index";
import { generateTestToken, adminWithWorkspaceAccess } from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { forwardToCollector } from "../routes/documents";
import { deriveDocumentName } from "@simmetric-chat/shared";
import { dispatchRagLeg } from "../services/uploadDraftService";
import { createAndDispatchConnectorDocument } from "../agent/connectors/ingestBridge";
import {
  mockProviderPut,
  mockProviderGet,
  mockProviderDelete,
  mockGetStorageProvider,
} from "./helpers/mockStorageProvider";

const app = createApp();

const WS_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

const workspaceFixture = () => ({
  id: WS_ID,
  projectId: "proj-1",
  name: "Test Workspace",
  allowMemberUploads: true,
  organizationId: ORG_ID,
  project: { id: "proj-1", createdBy: "other-user" },
});

beforeEach(() => {
  jest.clearAllMocks();
  mockProviderPut.mockReset().mockResolvedValue({ key: "k", size: 5 });
  mockProviderGet.mockReset().mockResolvedValue(Buffer.from("hello world"));
  mockProviderDelete.mockReset().mockResolvedValue(undefined);
  mockGetStorageProvider.mockReset().mockResolvedValue({
    put: mockProviderPut,
    get: mockProviderGet,
    getReadStream: jest.fn(),
    delete: mockProviderDelete,
    exists: jest.fn(),
  });
  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
    return Promise.resolve(null);
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture());
  (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
    if (args?.where?.userId === adminWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
      return Promise.resolve({ userId: adminWithWorkspaceAccess.id, workspaceId: WS_ID });
    }
    return Promise.resolve(null);
  });
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.document.create as jest.Mock).mockImplementation((args: any) =>
    Promise.resolve({ id: "doc-new", workspaceId: WS_ID, ...args.data }),
  );
  (prisma.document.update as jest.Mock).mockResolvedValue({});
  (prisma.document.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** The direct-upload dispatch is fire-and-forget (void) — poll for the fetch. */
async function waitForFetchCalled(fetchSpy: jest.SpyInstance, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (fetchSpy.mock.calls.length > 0) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("forwardToCollector never dispatched (fetch not called)");
}

function stubCollectorFetch(): jest.SpyInstance {
  return jest.spyOn(global, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ chunkCount: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }) as unknown as Response,
  );
}

// =========================================================================
// Phase 211 (DOCS-01, D-01) — the direct upload stores the EXACT source
// file name; sanitizeFileName stays ONLY on the path-safety surfaces.
// =========================================================================
describe("Phase 211 (DOCS-01, D-01) — exact-name direct upload", () => {
  it("stores the EXACT source file name in Document.name (spaces preserved, not dash-mangled)", async () => {
    // ASCII-with-spaces name: the multipart transport (multer/busboy,
    // defParamCharset latin1) mangles multibyte filenames BEFORE the seam —
    // a pre-existing transport condition out of this plan's scope. Accent
    // fidelity is pinned at the seam level (naming.test.ts) and in the
    // forwardToCollector pass-through pin; spaces fidelity (the D-01 core
    // complaint) is pinned here at the HTTP boundary.
    const fetchSpy = stubCollectorFetch();
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello world"), {
        filename: "Bilancio 2024 N.3.txt",
        contentType: "text/plain",
      })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data.name).toBe("Bilancio 2024 N.3.txt");
    fetchSpy.mockRestore();
  });

  it("storageKey is STILL sanitize-derived (path-safety surface untouched — T-211-03)", async () => {
    const fetchSpy = stubCollectorFetch();
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello world"), {
        filename: "Bilancio 2024 N.3.txt",
        contentType: "text/plain",
      })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    // sanitizeFileName("Bilancio 2024 N.3.txt") → "Bilancio-2024-N.3.txt"
    // (the dot is in the allowed class; spaces become dashes).
    // Phase 210 (FILEORG-01): the KEY's folder segment is now per-user
    // ({org}/users/{slug}-{code6}/uploads/…) but the LEAF is still
    // sanitize-derived — T-211-03's path-safety contract is untouched.
    expect(createArgs.data.storageKey).toMatch(
      new RegExp(`^${ORG_ID}/users/[a-z0-9._-]+/uploads/[0-9a-f-]{36}-Bilancio-2024-N\\.3\\.txt$`),
    );
    fetchSpy.mockRestore();
  });
});

// =========================================================================
// Phase 211 (DOCS-01, D-09) — the row's name travels the chain: multipart
// documentName === Document.name (one name, whole chain).
// =========================================================================
describe("Phase 211 (DOCS-01, D-09) — documentName transport (name equality)", () => {
  it("the multipart documentName equals the stored Document.name for a direct upload", async () => {
    const fetchSpy = stubCollectorFetch();
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello world"), {
        filename: "Bilancio 2024.txt",
        contentType: "text/plain",
      })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    await waitForFetchCalled(fetchSpy);

    const createName = (prisma.document.create as jest.Mock).mock.calls[0][0].data
      .name as string;
    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(createName).toBe("Bilancio 2024.txt");
    expect(formData.get("documentName")).toBe(createName);
    fetchSpy.mockRestore();
  });
});

// =========================================================================
// forwardToCollector — additive documentName option (D-09): pass-through
// when provided, byte-identical sanitized default for legacy callers.
// =========================================================================
describe("Phase 211 forwardToCollector — documentName default arm (legacy byte-identical)", () => {
  it("without options.documentName the FormData documentName is byte-identical to the caller's originalName (the route sends the sanitized safeName — legacy behavior unchanged)", async () => {
    const fetchSpy = stubCollectorFetch();
    const tmp = path.join(os.tmpdir(), `gsd211-${Date.now()}-legacy.txt`);
    fs.writeFileSync(tmp, "hello world");
    try {
      // The direct-upload route passes safeName as the originalName arg
      // (pre-211 callers) — the default arm must forward it verbatim.
      await forwardToCollector(
        "doc-legacy",
        tmp,
        "My-Report-final.txt",
        WS_ID,
        "Test Workspace",
        "Xenova/all-MiniLM-L6-v2",
        "txt",
        "glm-ocr:latest",
        // no documentName — the legacy call shape
      );

      const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
      const formData = dispatchInit.body as FormData;
      expect(formData.get("documentName")).toBe("My-Report-final.txt");
    } finally {
      fs.rmSync(tmp, { force: true });
      fetchSpy.mockRestore();
    }
  });

  it("with options.documentName the FormData documentName is the row's display name verbatim (pass-through — NOT re-derived from the upload name)", async () => {
    const fetchSpy = stubCollectorFetch();
    const tmp = path.join(os.tmpdir(), `gsd211-${Date.now()}-exact.txt`);
    fs.writeFileSync(tmp, "hello world");
    try {
      await forwardToCollector(
        "doc-exact",
        tmp,
        "My-Report-final.txt",
        WS_ID,
        "Test Workspace",
        "Xenova/all-MiniLM-L6-v2",
        "txt",
        "glm-ocr:latest",
        {
          documentName: "Rapporto Finale — N.3.txt",
          storageKey: `${ORG_ID}/uploads/some-key.txt`,
          organizationId: ORG_ID,
        },
      );

      const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
      const formData = dispatchInit.body as FormData;
      expect(formData.get("documentName")).toBe("Rapporto Finale — N.3.txt");
      // provider-read source (storageKey arm) still feeds the file blob.
      expect(mockProviderGet).toHaveBeenCalledWith(`${ORG_ID}/uploads/some-key.txt`);
    } finally {
      fs.rmSync(tmp, { force: true });
      fetchSpy.mockRestore();
    }
  });
});
// =========================================================================
// Phase 37 (MONEY-07) — forwardToCollector dispatchId multipart option
// =========================================================================
describe("Phase 37 (MONEY-07) — forwardToCollector dispatchId multipart option", () => {
  it("appends the dispatchId multipart field when options.dispatchId is provided", async () => {
    const fetchSpy = stubCollectorFetch();
    const tmp = path.join(os.tmpdir(), `gsd37-${Date.now()}-dispatch.txt`);
    fs.writeFileSync(tmp, "hello world");
    try {
      const dispatchId = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
      await forwardToCollector(
        "doc-37",
        tmp,
        "notes.txt",
        WS_ID,
        "Test Workspace",
        "Xenova/all-MiniLM-L6-v2",
        "txt",
        "glm-ocr:latest",
        { dispatchId },
      );

      const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
      const formData = dispatchInit.body as FormData;
      expect(formData.get("dispatchId")).toBe(dispatchId);
    } finally {
      fs.rmSync(tmp, { force: true });
      fetchSpy.mockRestore();
    }
  });

  it("omits the dispatchId multipart field when the option is absent", async () => {
    const fetchSpy = stubCollectorFetch();
    const tmp = path.join(os.tmpdir(), `gsd37-${Date.now()}-nodispatch.txt`);
    fs.writeFileSync(tmp, "hello world");
    try {
      await forwardToCollector(
        "doc-37b",
        tmp,
        "notes.txt",
        WS_ID,
        "Test Workspace",
        "Xenova/all-MiniLM-L6-v2",
        "txt",
        "glm-ocr:latest",
      );

      const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
      const formData = dispatchInit.body as FormData;
      expect(formData.get("dispatchId")).toBeNull();
    } finally {
      fs.rmSync(tmp, { force: true });
      fetchSpy.mockRestore();
    }
  });
});

// =========================================================================
// Phase 211 (DOCS-01, D-02) — draft-commit arm: the RAW staged name is the
// display source via the seam; legacy rows (null raw) fall back to the
// staged sanitized name byte-identically; cacheKey/storageKey stay
// sanitize/path-derived.
// =========================================================================
describe("Phase 211 (DOCS-01, D-02) — draft-commit seam (dispatchRagLeg)", () => {
  const draftFixture = (overrides: Record<string, unknown> = {}) => ({
    id: "draft-1",
    workspaceId: WS_ID,
    organizationId: ORG_ID,
    uploadedBy: adminWithWorkspaceAccess.id,
    assignedArchiveId: null,
    ragEnabled: false,
    kbEnabled: false,
    filePath: "storage/uploads/drafts/draft-1.txt",
    storageKey: `${ORG_ID}/uploads/drafts/draft-uuid-My-Report-final.txt`,
    originalName: "My-Report-final.txt",
    originalNameRaw: null as string | null,
    fileSize: 11,
    mimeType: "text/plain",
    parseStatus: "uploaded",
    ragJobId: null,
    kbJobId: null,
    expiresAt: new Date(Date.now() + 86400000),
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  beforeEach(() => {
    // dispatchRagLeg resolves the workspace NAME server-side (Pitfall 2 —
    // the same mock serves forwardToCollector's DLP toggle read, whose
    // dlpDocumentScanEnabled stays undefined → no enqueue).
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      id: WS_ID,
      name: "Test Workspace",
    });
    (prisma.uploadDraft.update as jest.Mock).mockResolvedValue({});
  });

  it("commits the Document name from originalNameRaw via the seam (raw preferred, exact)", async () => {
    const fetchSpy = stubCollectorFetch();
    const draft = draftFixture({
      originalName: "My-Report-final.txt",
      originalNameRaw: "Rapporto Finale.pdf",
    }) as never;

    const { ragJobId } = await dispatchRagLeg(draft);
    expect(ragJobId).toBe("doc-new");

    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data.name).toBe("Rapporto Finale.pdf");
    // Path surfaces untouched: cacheKey still derives from the staged
    // filePath basename (NOT the display name); storageKey passes through.
    expect(createArgs.data.cacheKey).toMatch(/^draft-1\.txt-[0-9]+$/);
    expect(createArgs.data.storageKey).toBe(
      `${ORG_ID}/uploads/drafts/draft-uuid-My-Report-final.txt`,
    );
    fetchSpy.mockRestore();
  });

  it("legacy draft (originalNameRaw null) falls back to the staged sanitized name — byte-identical behavior", async () => {
    const fetchSpy = stubCollectorFetch();
    const draft = draftFixture({ originalNameRaw: null }) as never;

    await dispatchRagLeg(draft);

    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data.name).toBe("My-Report-final.txt");
    fetchSpy.mockRestore();
  });

  it("MONEY-07: dispatchRagLeg forwards hold.dispatchId into the collector multipart field", async () => {
    const fetchSpy = stubCollectorFetch();
    const draft = draftFixture() as never;
    const dispatchId = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

    await dispatchRagLeg(draft, {
      costHoldId: "cost-hold",
      tokenHoldId: "token-hold",
      dispatchId,
    });
    // Audit fix: the RAG ingest is fire-and-forget — flush the dispatch.
    for (let i = 0; i < 10 && fetchSpy.mock.calls.length === 0; i++) {
      await new Promise((r) => setImmediate(r));
    }

    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(formData.get("dispatchId")).toBe(dispatchId);
    fetchSpy.mockRestore();
  });

  it("MONEY-07: dispatchRagLeg without a hold dispatchId leaves the multipart dispatchId absent", async () => {
    const fetchSpy = stubCollectorFetch();
    const draft = draftFixture() as never;

    await dispatchRagLeg(draft);
    // Audit fix: the RAG ingest is fire-and-forget — flush the dispatch.
    for (let i = 0; i < 10 && fetchSpy.mock.calls.length === 0; i++) {
      await new Promise((r) => setImmediate(r));
    }

    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(formData.get("dispatchId")).toBeNull();
    fetchSpy.mockRestore();
  });

  it("cacheKey still derives from the staged filePath basename (sanitize/path surface — NOT the display name)", async () => {
    const fetchSpy = stubCollectorFetch();
    const draft = draftFixture({
      originalNameRaw: "Bilancio 2024.pdf",
      originalName: "Bilancio-2024.pdf",
    }) as never;

    await dispatchRagLeg(draft);

    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    // documents.ts:326 mirror — path.basename(filePath)-Date.now().
    expect(createArgs.data.cacheKey.startsWith("draft-1.txt-")).toBe(true);
    expect(createArgs.data.storageKey).toBe(
      `${ORG_ID}/uploads/drafts/draft-uuid-My-Report-final.txt`,
    );
    fetchSpy.mockRestore();
  });
});

// =========================================================================
// Phase 211 (DOCS-01, D-02/D-09) — connector arm: the bridge mints the row
// name through the seam and sends documentName = the row name so connector
// citations carry the exact file name too.
// =========================================================================
describe("Phase 211 connector arm (createAndDispatchConnectorDocument)", () => {
  beforeEach(() => {
    // The bridge resolves the workspace NAME server-side (Pitfall 2).
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      id: WS_ID,
      name: "Test Workspace",
    });
  });

  it("row name == FormData documentName == the exact source file name", async () => {
    const fetchSpy = stubCollectorFetch();
    const outcome = await createAndDispatchConnectorDocument({
      workspaceId: WS_ID,
      fileName: "Bilancio 2024.pdf",
      fileBytes: Buffer.from("bytes"),
      fileId: "file-1",
      provider: "google",
      docType: "pdf",
      embeddingModel: "Xenova/all-MiniLM-L6-v2",
    });

    expect(outcome).toEqual({ ok: true, documentId: "doc-new", chunkCount: 0 });

    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data.name).toBe("Bilancio 2024.pdf");
    // cacheKey STILL run-suffixed (id surface untouched).
    expect(createArgs.data.cacheKey).toMatch(/^connector-google-file-1-[0-9]+$/);

    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(formData.get("documentName")).toBe("Bilancio 2024.pdf");
    expect(formData.get("documentName")).toBe(createArgs.data.name);
    fetchSpy.mockRestore();
  });

  it("connector placeholder rejection: a generated-<uuid> fileName never becomes the row name", async () => {
    const fetchSpy = stubCollectorFetch();
    await createAndDispatchConnectorDocument({
      workspaceId: WS_ID,
      fileName: "generated-3f2504e0-4f89-11d3-9a0c-0305e82c3301.pdf",
      fileBytes: Buffer.from("bytes"),
      fileId: "file-2",
      provider: "microsoft",
      docType: "pdf",
      embeddingModel: "Xenova/all-MiniLM-L6-v2",
    });

    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    expect(createArgs.data.name).toBe("untitled");
    fetchSpy.mockRestore();
  });
});


// =========================================================================
// Phase 211 (DOCS-02, D-05) — OCR approval + archive-import chains route
// through the seam: the generic terminal literals ("OCR import" /
// "Untitled") are unreachable for non-empty content; createPage's D-12
// rejection stays as defense-in-depth (D-07 synthesis pin).
// =========================================================================
describe("Phase 211 (DOCS-02, D-05) — ocr.ts approval title chain via the seam", () => {
  it("extractedTitle missing → H1/sentence-derived title (never 'OCR import' when content exists)", () => {
    // The route feeds content.slice(0, 2000) of the joined pages markdown
    // into the seam; this pin mirrors that exact call shape.
    const content =
      "## Page 1\n\n# Relazione Annuale 2026\n\nPrima pagina del documento.\n\n## Page 2\n\nSeconda pagina.";
    const title = deriveDocumentName(
      { fileName: "scan.pdf", extractedTitle: undefined, content: content.slice(0, 2000) },
      "ocr",
    );
    expect(title).toBe("Relazione Annuale 2026");
    expect(title).not.toBe("OCR import");
  });

  it("extractedTitle present → arm 1 wins (pipeline title source feeds the seam)", () => {
    const title = deriveDocumentName(
      {
        fileName: "scan.pdf",
        extractedTitle: "Titolo estratto dall'OCR",
        content: "## Page 1\n\n# Titolo nel corpo\n\nCorpo.",
      },
      "ocr",
    );
    expect(title).toBe("Titolo estratto dall'OCR");
  });
});

describe("Phase 211 (DOCS-02, D-05) — archiveImportService title chain via the seam", () => {
  it("empty callback title + non-empty extractedText → content-derived title (never 'Untitled')", () => {
    // Mirror the service's seam call: fileName = job.sourceFileName,
    // extractedTitle = body.title (undefined when the callback omits it),
    // content = body.extractedText.slice(0, 2000).
    const resolvedTitle = deriveDocumentName(
      {
        fileName: "documento-sorgente.pdf",
        extractedTitle: undefined,
        content: "Testo estratto dal documento importato. Contiene frasi complete.",
      },
      "archive-import",
    );
    expect(resolvedTitle).toBe("Testo estratto dal documento importato.");
    expect(resolvedTitle).not.toBe("Untitled");
  });

  it("callback title present → arm 1 wins (job sourceFileName only feeds path surfaces)", () => {
    const resolvedTitle = deriveDocumentName(
      {
        fileName: "documento-sorgente.pdf",
        extractedTitle: "Titolo dal callback",
        content: "Testo estratto. Altro testo.",
      },
      "archive-import",
    );
    expect(resolvedTitle).toBe("Titolo dal callback");
  });

  it("empty extractedText + no callback title → the fileName arm 4b (quick 261006-s8v — the kind+date terminal now fires only with NO usable fileName)", () => {
    // WITH a usable fileName → the file that generated the import wins (4b):
    const resolvedTitle = deriveDocumentName(
      { fileName: "documento-sorgente.pdf", extractedTitle: undefined, content: "" },
      "archive-import",
    );
    expect(resolvedTitle).toBe("documento-sorgente.pdf");
    // placeholder fileName → the honest kind+date terminal still yields
    const UUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
    expect(
      deriveDocumentName(
        { fileName: `generated-${UUID}`, extractedTitle: undefined, content: "" },
        "archive-import",
      ),
    ).toMatch(/^archive-import \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});

describe("Phase 211 (DOCS-02, D-07) — synthesis placeholder rejection pin (createPage D-12)", () => {
  it("a bare-UUID synthesis title is STILL rejected by createPage D-12 (defense-in-depth intact)", async () => {
    // Synthesis pages already mint LLM-proposed titles (D-07: verified, not
    // reworked); the pin proves the independent rejection still fires for an
    // LLM-proposed placeholder riding past the seam.
    (prisma.archive.findFirst as jest.Mock).mockResolvedValue({
      id: "arch-1",
      slug: "test-archive",
      deletedAt: null,
    });

    const { createPage } = await import("../services/archivePageService");
    await expect(
      createPage(
        "arch-1",
        { title: "3f2504e0-4f89-11d3-9a0c-0305e82c3301", content: "body", category: "entities" },
        adminWithWorkspaceAccess.id,
      ),
    ).rejects.toThrow(/cannot be a UUID or placeholder/);
  });
});

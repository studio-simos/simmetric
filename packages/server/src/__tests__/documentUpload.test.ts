// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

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
    // Per-key mock: default ALLOW_NON_ADMIN_UPLOAD=true so existing tests
    // that don't flip the toggle are not blocked by the new D-02 gate.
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
  // 261205-jg3 (D-06): the direct chat upload's image branch OCRs to text.
  extractTextFromImage: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

// Phase 184 (SAAS-03): provider mock surface lives in a shared helper so the
// hoisted jest.mock factory and the per-test handles reference the same fns.
jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

// ADV-06 (D-01/D-02): controllable costQuotaService surface — hoisted handles
// prefixed `mock` for the module factory; raw `(...args)` forwarding preserves
// real call arity (a fixed-arity wrapper would pad two-argument calls).
const mockReserveIngestHold = jest.fn();
const mockAttachHoldToDocument = jest.fn();
const mockSettleCostHold = jest.fn();
const mockFindPendingHoldByDocumentId = jest.fn();
const mockSettleIngestHold = jest.fn();

jest.mock("../services/costQuotaService", () => ({
  __esModule: true,
  ...jest.requireActual("../services/costQuotaService"),
  reserveIngestHold: (...args: unknown[]) => mockReserveIngestHold(...args),
  attachHoldToDocument: (...args: unknown[]) => mockAttachHoldToDocument(...args),
  settleCostHold: (...args: unknown[]) => mockSettleCostHold(...args),
  findPendingHoldByDocumentId: (...args: unknown[]) => mockFindPendingHoldByDocumentId(...args),
  settleIngestHold: (...args: unknown[]) => mockSettleIngestHold(...args),
}));

// Defaults: unlimited/no-hold reserve answer + no-op settles so the existing
// arms keep their behavior.
mockReserveIngestHold.mockResolvedValue({ costHoldId: "", tokenHoldId: "", estimateCents: 0 });
mockAttachHoldToDocument.mockResolvedValue(undefined);
mockSettleCostHold.mockResolvedValue(undefined);
mockFindPendingHoldByDocumentId.mockResolvedValue(null);
mockSettleIngestHold.mockResolvedValue(undefined);

import fs from "fs";
import path from "path";
import request from "supertest";
import { createApp } from "../index";
import {
  generateTestToken,
  regularUser,
  noDocWriteUser,
  adminUser,
  adminWithWorkspaceAccess,
  adminWithoutWorkspaceAccess,
  regularUserWithWorkspaceAccess,
} from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { setQuotaEnforcer } from "../middleware/license";
import { extractTextFromImage } from "../services/ragOcrService";
import { logEvent } from "../services/eventLogService";
// Mock-surface handles (jest.mock factories hoist above the imports — the
// live handles live here and are mutated per-test).
import { mockProviderPut, mockGetStorageProvider, mockProviderDelete } from "./helpers/mockStorageProvider";

const app = createApp();

// IN-03 (plan 61): the upload route validates workspaceId as a UUID at the
// API boundary (z.string().uuid()) BEFORE the D-04 access/allowMemberUploads
// gate. Use a real UUID so requests reach the 403 gates the tests assert on,
// rather than being rejected with 400 "Invalid workspaceId".
const WS_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "proj-1";

// Phase 271.1 (CLEAN-03/04): attached-file cleanup assertions — multer's disk
// storage writes into the cwd-relative UPLOADS_DIR, so tests inspect that
// directory for the unique per-test filename token.
const UPLOADS_DIR = path.resolve("storage/uploads");

function filesMatching(token: string): string[] {
  if (!fs.existsSync(UPLOADS_DIR)) return [];
  return fs.readdirSync(UPLOADS_DIR).filter((name) => name.includes(token));
}

function cleanupMatching(token: string): void {
  for (const name of filesMatching(token)) {
    try {
      fs.unlinkSync(path.join(UPLOADS_DIR, name));
    } catch {
      /* best-effort test cleanup */
    }
  }
}

async function flushResponseLifecycle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function uniqueToken(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function unlinkCallsFor(spy: jest.SpyInstance, fragment: string): unknown[][] {
  return spy.mock.calls.filter(
    (call) => typeof call[0] === "string" && call[0].includes(fragment),
  );
}

/** Standard workspace fixture: project createdBy "other-user". */
const workspaceFixture = (allowMemberUploads: boolean) => ({
  id: WS_ID,
  projectId: PROJECT_ID,
  name: "Test Workspace",
  allowMemberUploads,
  project: { id: PROJECT_ID, createdBy: "other-user" },
});

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    const id = args?.where?.id;
    if (id === regularUser.id) return Promise.resolve(regularUser);
    if (id === noDocWriteUser.id) return Promise.resolve(noDocWriteUser);
    if (id === adminUser.id) return Promise.resolve(adminUser);
    if (id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
    if (id === adminWithoutWorkspaceAccess.id) return Promise.resolve(adminWithoutWorkspaceAccess);
    if (id === regularUserWithWorkspaceAccess.id) return Promise.resolve(regularUserWithWorkspaceAccess);
    return Promise.resolve(null);
  });
  // Default: workspace exists with allowMemberUploads=true
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(true));
  // Default: no workspace access, no project access
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.document.create as jest.Mock).mockResolvedValue({ id: "doc-new", workspaceId: WS_ID });
});

describe("Document upload RBAC", () => {
  it("allows user with document:write to POST /upload", async () => {
    const token = generateTestToken(regularUser.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .field("workspaceId", "ws-1");

    // Not 403 — the permission check passed (may be 400 for no file)
    expect(res.status).not.toBe(403);
  });

  it("blocks user without document:write from POST /upload (403)", async () => {
    const token = generateTestToken(noDocWriteUser.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .field("workspaceId", "ws-1");

    expect(res.status).toBe(403);
  });

  it("allows admin to POST /upload", async () => {
    const token = generateTestToken(adminUser.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).not.toBe(403);
  });
});

describe("Document upload D-04 gate (admin requires workspace access, bypasses only allowMemberUploads)", () => {
  it("allows non-admin with access (workspaceAccess + allowMemberUploads=true) — not 403", async () => {
    // regularUserWithWorkspaceAccess has workspaceAccess to ws-1
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.userId === regularUserWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
        return Promise.resolve({ userId: regularUserWithWorkspaceAccess.id, workspaceId: WS_ID });
      }
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(true));

    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).not.toBe(403);
  });

  it("blocks non-admin without allowMemberUploads (workspaceAccess=true, allowMemberUploads=false) — 403", async () => {
    // Phase 70 D-04: the gate is now `globalAllowed || workspace.allowMemberUploads`.
    // Default mock has ALLOW_NON_ADMIN_UPLOAD=true, so flip it to false here to
    // exercise the 403 path (both toggles false).
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "false" };
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.userId === regularUserWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
        return Promise.resolve({ userId: regularUserWithWorkspaceAccess.id, workspaceId: WS_ID });
      }
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(false));

    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/restricted to admins/i);
  });

  it("admin bypasses allowMemberUploads (admin + workspaceAccess + allowMemberUploads=false) — not 403", async () => {
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.userId === adminWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
        return Promise.resolve({ userId: adminWithWorkspaceAccess.id, workspaceId: WS_ID });
      }
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(false));

    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).not.toBe(403);
  });

  it("admin without workspace access blocked (admin + no workspaceAccess) — 404 'Workspace not found' (Phase 215 D-05: the id-scoped no-access denial is non-enumerating; the D-04 admin access DECISION is unchanged)", async () => {
    // adminWithoutWorkspaceAccess has no workspaceAccess
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(true));

    const token = generateTestToken(adminWithoutWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Workspace not found");
  });
});

// =========================================================================
// Phase 70 — SC-1b toggle OR on POST /api/documents/upload (D-04)
// D-02: assertNonAdminUploadAllowed replaces the inline :306 gate.
// D-03: fail-closed parse (value === "true").
// =========================================================================
describe("POST /api/documents/upload — SC-1b toggle OR (Phase 70 D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.id === regularUserWithWorkspaceAccess.id) return Promise.resolve(regularUserWithWorkspaceAccess);
      if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(false));
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.userId === regularUserWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
        return Promise.resolve({ userId: regularUserWithWorkspaceAccess.id, workspaceId: WS_ID });
      }
      if (args?.where?.userId === adminWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
        return Promise.resolve({ userId: adminWithWorkspaceAccess.id, workspaceId: WS_ID });
      }
      return Promise.resolve(null);
    });
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.document.create as jest.Mock).mockResolvedValue({ id: "doc-new", workspaceId: WS_ID });
  });

  it("non-admin with both toggles false → 403 (body: 'Uploads are restricted to admins in this workspace')", async () => {
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "false" };
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(false));

    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe("Uploads are restricted to admins in this workspace");
  });

  it("non-admin with ALLOW_NON_ADMIN_UPLOAD=true + allowMemberUploads=false → not 403 (OR-inclusive)", async () => {
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "true" };
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(false));

    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).not.toBe(403);
  });

  it("non-admin with ALLOW_NON_ADMIN_UPLOAD=false + allowMemberUploads=true → not 403 (OR-inclusive)", async () => {
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "false" };
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(true));

    const token = generateTestToken(regularUserWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).not.toBe(403);
  });

  it("admin with both toggles false → bypasses toggle (not 403)", async () => {
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "false" };
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(false));

    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "test.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    // admin bypasses the toggle but NOT workspace access (which admin has here)
    expect(res.status).not.toBe(403);
  });
});

// =========================================================================
// quick 260808-vzm — filename sanitization on POST /api/documents/upload
// =========================================================================
describe("POST /api/documents/upload — filename sanitization (quick 260808-vzm)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(workspaceFixture(true));
    (prisma.workspaceAccess.findFirst as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.userId === adminWithWorkspaceAccess.id && args?.where?.workspaceId === WS_ID) {
        return Promise.resolve({ userId: adminWithWorkspaceAccess.id, workspaceId: WS_ID });
      }
      return Promise.resolve(null);
    });
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.document.create as jest.Mock).mockResolvedValue({ id: "doc-new", workspaceId: WS_ID });
  });

  it("stores the EXACT source name in Document.name — Phase 211 (DOCS-01, D-01): dash-mangling left only on path surfaces", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "My Report (final).txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    // Phase 211 (DOCS-01, D-01): the DISPLAY name is the exact source file
    // name — the quick-260808-vzm sanitization moved to path-only surfaces
    // (storageKey/cacheKey); display parity now rides the 211 seam.
    expect(createArgs.data.name).toBe("My Report (final).txt");
  });
});

// =========================================================================
// Phase 184 (SAAS-03) — seam 1: upload writes storageKey (row's-org rule,
// T-184-01), provider.put AFTER the row lands, tmp unlinked post-put
// (T-184-06 ingress contract), forwardToCollector receives the provider
// options { storageKey, organizationId }.
// =========================================================================
describe("POST /api/documents/upload — provider seam (Phase 184)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProviderPut.mockReset().mockResolvedValue({ key: "k", size: 5 });
    mockProviderDelete.mockReset().mockResolvedValue(undefined);
    mockGetStorageProvider.mockReset().mockResolvedValue({
      put: mockProviderPut,
      get: jest.fn(),
      getReadStream: jest.fn(),
      delete: mockProviderDelete,
      exists: jest.fn(),
    });
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
      return Promise.resolve(null);
    });
    // Workspace fixture carries organizationId (Phase 182 column) — the
    // row's-org rule derives the key prefix from IT, never client input.
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      ...workspaceFixture(true),
      organizationId: "22222222-2222-4222-8222-222222222222",
    });
    // Admin with workspace access — the D-04 gate passes without the
    // ALLOW_NON_ADMIN_UPLOAD toggle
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
  });

  it("writes storageKey with the workspace-org prefix and uuid-safeName shape (row's-org rule, T-184-01)", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "report.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    const createArgs = (prisma.document.create as jest.Mock).mock.calls[0][0];
    // Phase 210 (FILEORG-01): the key rides the central builder —
    // {org}/users/{slug}-{code6}/uploads/{uuid}-{safeName}. The org prefix
    // still comes from the WORKSPACE ROW (row's-org rule, T-184-01) and the
    // leaf is still uuid-safeName; the folder segment is pinned loosely here
    // (the admin-ws-001 actor yields a non-hex code6) — the hex-{code6}
    // folder shape is pinned in uploads.test.ts (Phase 210 v2 pin).
    expect(createArgs.data.storageKey).toMatch(
      new RegExp(`^22222222-2222-4222-8222-222222222222/users/[a-z0-9._-]+/uploads/[0-9a-f-]{36}-report\\.txt$`),
    );
    // filePath stays (additive policy, D-05)
    expect(createArgs.data.filePath).toBeDefined();
  });

  it("calls provider.put with (req.file.path, storageKey) AFTER the document.create row", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "report.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(mockProviderPut).toHaveBeenCalledTimes(1);
    expect(mockProviderPut.mock.calls[0][1]).toBe(
      (prisma.document.create as jest.Mock).mock.calls[0][0].data.storageKey,
    );
    // Resolution went through the cascade with the row's org (D-01)
    expect(mockGetStorageProvider).toHaveBeenCalledWith("22222222-2222-4222-8222-222222222222");
  });

  it("provider.put is awaited AFTER the row create (put-after-row ordering)", async () => {
    // The put mock must see its call AFTER the create call — probe via mock
    // invocation order.
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "order.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    const createInvoked = (prisma.document.create as jest.Mock).mock.invocationCallOrder[0]!;
    const putInvoked = mockProviderPut.mock.invocationCallOrder[0]!;
    expect(createInvoked).toBeLessThan(putInvoked);
  });

  it("mid-abort probe: put throws AFTER the row create → 500, row stays pre-forward (recoverable), tmp unlink attempted (T-184-06)", async () => {
    mockProviderPut.mockRejectedValueOnce(new Error("provider put interrupted"));
    const unlinkSpy = jest.spyOn(require("fs"), "unlinkSync").mockImplementation(() => {});

    try {
      const token = generateTestToken(adminWithWorkspaceAccess.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("hello"), { filename: "abort.txt", contentType: "text/plain" })
        .field("workspaceId", WS_ID);

      expect(res.status).toBe(500);
      // Row create happened exactly once (the recoverable pending row)
      expect(prisma.document.create).toHaveBeenCalledTimes(1);
      // forwardToCollector was NOT invoked — the row remains pre-forward
      // (its status stays "pending", never corrupt/partially-written).
      // forwardToCollector's first prisma touch is document.update(status=processing);
      // the abort happened before forward, so no processing update is recorded.
      const updateCalls = (prisma.document.update as jest.Mock).mock.calls;
      expect(
        updateCalls.some((call: unknown[]) => JSON.stringify(call).includes('"processing"')),
      ).toBe(false);
      // Ingress cleanup ran for the aborted tmp (best-effort unlink in the
      // put-catch arm) — no dangling tmp beyond WR-01/WR-02.
      expect(unlinkSpy).toHaveBeenCalled();
    } finally {
      unlinkSpy.mockRestore();
    }
  });

  it("unlinks the multer tmp AFTER a successful put (ingress buffer, not storage)", async () => {
    const unlinkSpy = jest.spyOn(require("fs"), "unlinkSync").mockImplementation(() => {});
    try {
      const token = generateTestToken(adminWithWorkspaceAccess.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("hello"), { filename: "tmpunlink.txt", contentType: "text/plain" })
        .field("workspaceId", WS_ID);

      expect(res.status).toBe(201);
      // The tmp unlink targeted req.file.path AFTER put
      const putInvoked = mockProviderPut.mock.invocationCallOrder[0]!;
      const unlinkInvoked = unlinkSpy.mock.invocationCallOrder[0]!;
      expect(putInvoked).toBeLessThan(unlinkInvoked);
    } finally {
      unlinkSpy.mockRestore();
    }
  });
});
// =========================================================================
// 261205-jg3 (D-01/D-05/D-06) — a chat image upload is accepted as
// OCR-to-text: the route creates the Document and forwardToCollector (fire-
// and-forget) calls extractTextFromImage with the provider bytes.
// =========================================================================
describe("POST /api/documents/upload — image OCR-to-text (261205-jg3)", () => {
  const mockedExtractImage = extractTextFromImage as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockProviderPut.mockReset().mockResolvedValue({ key: "k", size: 9 });
    mockGetStorageProvider.mockReset().mockResolvedValue({
      put: mockProviderPut,
      get: jest.fn().mockResolvedValue(Buffer.from("png-bytes")),
      getReadStream: jest.fn(),
      delete: jest.fn(),
      exists: jest.fn(),
    });
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      ...workspaceFixture(true),
      organizationId: "22222222-2222-4222-8222-222222222222",
    });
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
    // The guarded processing claim in forwardToCollector must win.
    (prisma.document.updateMany as jest.Mock).mockReset().mockResolvedValue({ count: 1 });
    mockedExtractImage
      .mockReset()
      .mockResolvedValue({ textFilePath: "/tmp/ocr-image-abc.txt", pageCount: 1 });
  });

  it("uploads receipt.png → 201 and forwardToCollector OCRs the bytes to text", async () => {
    const previousGetSetting = (getSetting as jest.Mock).getMockImplementation();
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      if (key === "OCR_ENABLED") return { value: "true" };
      return { value: "" };
    });

    try {
      const token = generateTestToken(adminWithWorkspaceAccess.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("png-bytes"), { filename: "receipt.png", contentType: "image/png" })
        .field("workspaceId", WS_ID);

      expect(res.status).toBe(201);

      // forwardToCollector is fire-and-forget — flush a few event-loop turns.
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));

      expect(mockedExtractImage).toHaveBeenCalledTimes(1);
      expect(mockedExtractImage.mock.calls[0][0]).toBeInstanceOf(Buffer);
    } finally {
      if (previousGetSetting) (getSetting as jest.Mock).mockImplementation(previousGetSetting);
      else (getSetting as jest.Mock).mockReset();
    }
  });

  // Security review: gate/dispatch predicate parity — an image labeled
  // application/octet-stream must reach the fail-closed gate via its extension.
  it("rejects an octet-stream .png when OCR is disabled", async () => {
    const previousGetSetting = (getSetting as jest.Mock).getMockImplementation();
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_ENABLED") return { value: "false" };
      return { value: "" };
    });

    try {
      const token = generateTestToken(adminWithWorkspaceAccess.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("png-bytes"), {
          filename: "scan.png",
          contentType: "application/octet-stream",
        })
        .field("workspaceId", WS_ID);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("image_ocr_disabled");
      expect(res.body.error.message).toContain("Image OCR is disabled");
    } finally {
      if (previousGetSetting) (getSetting as jest.Mock).mockImplementation(previousGetSetting);
      else (getSetting as jest.Mock).mockReset();
    }
  });

  // Security review: a config-read failure is a generic 503 — the driver
  // message (host/port) must never reach the client.
  it("maps an OCR config-read failure to a generic 503", async () => {
    const previousGetSetting = (getSetting as jest.Mock).getMockImplementation();
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_ENABLED") throw new Error("connect ECONNREFUSED 10.0.0.5:5432");
      return { value: "" };
    });

    try {
      const token = generateTestToken(adminWithWorkspaceAccess.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("png-bytes"), {
          filename: "receipt.png",
          contentType: "image/png",
        })
        .field("workspaceId", WS_ID);

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("image_ocr_unavailable");
      expect(JSON.stringify(res.body)).not.toContain("ECONNREFUSED");
    } finally {
      if (previousGetSetting) (getSetting as jest.Mock).mockImplementation(previousGetSetting);
      else (getSetting as jest.Mock).mockReset();
    }
  });
});

// =========================================================================
// ADV-06 (D-01/D-02) — hold release on the upload route's pre-dispatch
// failures (row transaction / provider.put) with the dispatched handoff.
// =========================================================================
describe("POST /api/documents/upload — hold release on pre-dispatch failures (ADV-06)", () => {
  beforeEach(() => {
    mockReserveIngestHold.mockReset().mockResolvedValue({
      costHoldId: "cost-1",
      tokenHoldId: "token-1",
      estimateCents: 12,
      dispatchId: "d-1",
    });
    mockAttachHoldToDocument.mockReset().mockResolvedValue(undefined);
    mockSettleCostHold.mockReset().mockResolvedValue(undefined);
    mockFindPendingHoldByDocumentId.mockReset().mockResolvedValue(null);
    mockSettleIngestHold.mockReset().mockResolvedValue(undefined);
    mockProviderPut.mockReset().mockResolvedValue({ key: "k", size: 5 });
    mockProviderDelete.mockReset().mockResolvedValue(undefined);
    mockGetStorageProvider.mockReset().mockResolvedValue({
      put: mockProviderPut,
      get: jest.fn(),
      getReadStream: jest.fn(),
      delete: mockProviderDelete,
      exists: jest.fn(),
    });
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      ...workspaceFixture(true),
      organizationId: "22222222-2222-4222-8222-222222222222",
    });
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
    (prisma.document.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  });

  it("row-transaction failure after reserve returns 500 and releases both holds at 0", async () => {
    (prisma.document.create as jest.Mock).mockRejectedValueOnce(new Error("row tx failed"));
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "fail.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(500);
    expect(mockSettleCostHold).toHaveBeenCalledTimes(2);
    expect(mockSettleCostHold).toHaveBeenNthCalledWith(1, "cost-1", 0, { holdKind: "cost" });
    expect(mockSettleCostHold).toHaveBeenNthCalledWith(2, "token-1", 0, { holdKind: "tokens" });
  });

  it("provider.put failure after reserve returns 500 and releases both holds at 0", async () => {
    mockProviderPut.mockRejectedValueOnce(new Error("provider put interrupted"));
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "fail.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(500);
    expect(mockSettleCostHold).toHaveBeenCalledTimes(2);
    expect(mockSettleCostHold).toHaveBeenNthCalledWith(1, "cost-1", 0, { holdKind: "cost" });
    expect(mockSettleCostHold).toHaveBeenNthCalledWith(2, "token-1", 0, { holdKind: "tokens" });
  });

  it("201 happy path issues zero settleCostHold calls", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "ok.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    expect(mockSettleCostHold).not.toHaveBeenCalled();
  });

  it("empty hold ids issue zero settleCostHold calls", async () => {
    mockReserveIngestHold.mockResolvedValue({ costHoldId: "", tokenHoldId: "", estimateCents: 0 });
    (prisma.document.create as jest.Mock).mockRejectedValueOnce(new Error("row tx failed"));
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "fail.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(500);
    expect(mockSettleCostHold).not.toHaveBeenCalled();
  });
});

// =========================================================================
// ADV-07 (D-04) — attach call sites forward the dispatch identity as the
// third argument unconditionally; the facade owns the legacy two-argument
// provider call when no dispatch was minted.
// =========================================================================
describe("POST /api/documents/upload — attach call arity (ADV-07)", () => {
  let fetchSpy: jest.SpyInstance;

  const waitForFetch = async (timeoutMs = 2000, stepMs = 10): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (fetchSpy.mock.calls.length === 0) {
      if (Date.now() > deadline) {
        throw new Error("waitForFetch: collector fetch was not invoked before timeout");
      }
      await new Promise((r) => setTimeout(r, stepMs));
    }
  };

  beforeEach(() => {
    mockReserveIngestHold.mockReset().mockResolvedValue({
      costHoldId: "cost-1",
      tokenHoldId: "token-1",
      estimateCents: 12,
      dispatchId: "d-1",
    });
    mockAttachHoldToDocument.mockReset().mockResolvedValue(undefined);
    mockSettleCostHold.mockReset().mockResolvedValue(undefined);
    mockFindPendingHoldByDocumentId.mockReset().mockResolvedValue(null);
    mockSettleIngestHold.mockReset().mockResolvedValue(undefined);
    mockProviderPut.mockReset().mockResolvedValue({ key: "k", size: 5 });
    mockProviderDelete.mockReset().mockResolvedValue(undefined);
    mockGetStorageProvider.mockReset().mockResolvedValue({
      put: mockProviderPut,
      get: jest.fn().mockResolvedValue(Buffer.from("hello")),
      getReadStream: jest.fn(),
      delete: mockProviderDelete,
      exists: jest.fn(),
    });
    fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ chunkCount: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }) as unknown as Response,
    );
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
      if (args?.where?.id === adminWithWorkspaceAccess.id) return Promise.resolve(adminWithWorkspaceAccess);
      return Promise.resolve(null);
    });
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      ...workspaceFixture(true),
      organizationId: "22222222-2222-4222-8222-222222222222",
    });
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
    (prisma.document.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.document.update as jest.Mock).mockResolvedValue({});
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("minted dispatchId: both walls attach with three arguments and the dispatch identity", async () => {
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "ok.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    expect(mockAttachHoldToDocument).toHaveBeenCalledTimes(2);
    expect(mockAttachHoldToDocument.mock.calls[0]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[0]).toEqual(["cost-1", "doc-new", "d-1"]);
    expect(mockAttachHoldToDocument.mock.calls[1]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[1]).toEqual(["token-1", "doc-new", "d-1"]);
    await waitForFetch();
    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(formData.get("dispatchId")).toBe("d-1");
  });

  it("no dispatchId minted: both walls attach with three arguments and undefined third; multipart dispatchId absent", async () => {
    mockReserveIngestHold.mockResolvedValue({
      costHoldId: "cost-1",
      tokenHoldId: "token-1",
      estimateCents: 1,
    });
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "ok.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(201);
    expect(mockAttachHoldToDocument).toHaveBeenCalledTimes(2);
    expect(mockAttachHoldToDocument.mock.calls[0]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[0]).toEqual(["cost-1", "doc-new", undefined]);
    expect(mockAttachHoldToDocument.mock.calls[1]).toHaveLength(3);
    expect(mockAttachHoldToDocument.mock.calls[1]).toEqual(["token-1", "doc-new", undefined]);
    await waitForFetch();
    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(formData.get("dispatchId")).toBeNull();
  });

  it("post-dispatch logEvent rejection returns 500 with the collector fetch invoked and zero settleCostHold calls", async () => {
    (logEvent as jest.Mock).mockRejectedValueOnce(new Error("log write failed"));
    const token = generateTestToken(adminWithWorkspaceAccess.id);
    const res = await request(app)
      .post("/api/documents/upload")
      .set("Authorization", `Bearer ${token}`)
      .attach("file", Buffer.from("hello"), { filename: "ok.txt", contentType: "text/plain" })
      .field("workspaceId", WS_ID);

    expect(res.status).toBe(500);
    await waitForFetch();
    expect(fetchSpy).toHaveBeenCalled();
    expect(mockSettleCostHold).not.toHaveBeenCalled();
    const dispatchInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const formData = dispatchInit.body as FormData;
    expect(formData.get("dispatchId")).toBe("d-1");
  });
});

// =========================================================================
// Phase 271.1 (CLEAN-03) — response-lifecycle temp cleanup for post-multer
// rejections. Multer writes the file to UPLOADS_DIR before the permission /
// quota / workspace gates run; the finish/close cleanup must unlink it on
// 403/402/404, and a pre-multer 401 must never create a file in the first
// place.
// =========================================================================
describe("POST /api/documents/upload — multer temp cleanup (CLEAN-03)", () => {
  afterEach(() => {
    setQuotaEnforcer(null);
    delete (prisma as unknown as { usageSnapshot?: unknown }).usageSnapshot;
  });

  it("403 permission rejection unlinks the attached multer temp file", async () => {
    const token = uniqueToken("leak-403");
    const unlinkSpy = jest.spyOn(fs, "unlinkSync");
    try {
      const jwt = generateTestToken(noDocWriteUser.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${jwt}`)
        .attach("file", Buffer.from("hello"), { filename: `${token}.txt`, contentType: "text/plain" })
        .field("workspaceId", WS_ID);
      await flushResponseLifecycle();

      expect(res.status).toBe(403);
      expect(unlinkCallsFor(unlinkSpy, token).length).toBeGreaterThan(0);
      expect(filesMatching(token)).toEqual([]);
    } finally {
      unlinkSpy.mockRestore();
      cleanupMatching(token);
    }
  });

  it("402 storage-quota rejection unlinks the attached multer temp file", async () => {
    const token = uniqueToken("leak-402");
    (prisma as unknown as { usageSnapshot: unknown }).usageSnapshot = {
      findUnique: jest.fn().mockResolvedValue(null),
    };
    setQuotaEnforcer(() => ({ allowed: false, limit: 1, current: 2 }));
    const unlinkSpy = jest.spyOn(fs, "unlinkSync");
    try {
      const jwt = generateTestToken(regularUser.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${jwt}`)
        .attach("file", Buffer.from("hello"), { filename: `${token}.txt`, contentType: "text/plain" })
        .field("workspaceId", WS_ID);
      await flushResponseLifecycle();

      expect(res.status).toBe(402);
      expect(res.body.feature).toBe("storageGb");
      expect(unlinkCallsFor(unlinkSpy, token).length).toBeGreaterThan(0);
      expect(filesMatching(token)).toEqual([]);
    } finally {
      unlinkSpy.mockRestore();
      cleanupMatching(token);
    }
  });

  it("404 enforced workspace-role gate rejection unlinks the attached multer temp file", async () => {
    const token = uniqueToken("leak-404");
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue(null);
    const previousGetSetting = (getSetting as jest.Mock).getMockImplementation();
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "true" };
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "true" };
      if (key === "EMBEDDING_MODEL") return { value: "Xenova/all-MiniLM-L6-v2" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    const unlinkSpy = jest.spyOn(fs, "unlinkSync");
    try {
      const jwt = generateTestToken(regularUser.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${jwt}`)
        .attach("file", Buffer.from("hello"), { filename: `${token}.txt`, contentType: "text/plain" })
        .field("workspaceId", WS_ID);
      await flushResponseLifecycle();

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Workspace not found");
      expect(unlinkCallsFor(unlinkSpy, token).length).toBeGreaterThan(0);
      expect(filesMatching(token)).toEqual([]);
    } finally {
      unlinkSpy.mockRestore();
      cleanupMatching(token);
      if (previousGetSetting) (getSetting as jest.Mock).mockImplementation(previousGetSetting);
      else (getSetting as jest.Mock).mockReset();
    }
  });

  it("401 authentication rejection runs before multer and creates no temp file", async () => {
    const token = uniqueToken("leak-401");
    try {
      const res = await request(app)
        .post("/api/documents/upload")
        .attach("file", Buffer.from("hello"), { filename: `${token}.txt`, contentType: "text/plain" })
        .field("workspaceId", WS_ID);
      await flushResponseLifecycle();

      expect(res.status).toBe(401);
      expect(filesMatching(token)).toEqual([]);
    } finally {
      cleanupMatching(token);
    }
  });
});

// =========================================================================
// Phase 271.1 (CLEAN-04) — explicit temp cleanup on the two handler early
// returns: workspace_required and embedding_not_configured (WR-02).
// =========================================================================
describe("POST /api/documents/upload — handler early-return temp cleanup (CLEAN-04)", () => {
  it("workspace_required early return unlinks the attached temp file", async () => {
    const token = uniqueToken("leak-no-ws");
    const unlinkSpy = jest.spyOn(fs, "unlinkSync");
    try {
      const jwt = generateTestToken(regularUser.id);
      // The graded workspace gate resolves workspaceId from params/body/query;
      // passing it only as a query param lets that middleware proceed while
      // the handler's req.body.workspaceId stays undefined, exercising the
      // workspace_required early return with a multipart body and no field.
      const res = await request(app)
        .post("/api/documents/upload")
        .query({ workspaceId: WS_ID })
        .set("Authorization", `Bearer ${jwt}`)
        .attach("file", Buffer.from("hello"), { filename: `${token}.txt`, contentType: "text/plain" });
      await flushResponseLifecycle();

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("workspace_required");
      expect(unlinkCallsFor(unlinkSpy, token).length).toBeGreaterThan(0);
      expect(filesMatching(token)).toEqual([]);
    } finally {
      unlinkSpy.mockRestore();
      cleanupMatching(token);
    }
  });

  it("embedding_not_configured early return unlinks the attached temp file", async () => {
    const token = uniqueToken("leak-embed");
    const previousGetSetting = (getSetting as jest.Mock).getMockImplementation();
    (getSetting as jest.Mock).mockImplementation((key: string) => {
      if (key === "EMBEDDING_MODEL") return { value: "" };
      if (key === "ALLOW_NON_ADMIN_UPLOAD") return { value: "true" };
      if (key === "WORKSPACE_ROLE_ENFORCEMENT") return { value: "" };
      if (key === "OCR_DEFAULT_MODEL") return { value: "glm-ocr:latest" };
      return { value: "" };
    });
    const unlinkSpy = jest.spyOn(fs, "unlinkSync");
    try {
      const jwt = generateTestToken(regularUser.id);
      const res = await request(app)
        .post("/api/documents/upload")
        .set("Authorization", `Bearer ${jwt}`)
        .attach("file", Buffer.from("hello"), { filename: `${token}.txt`, contentType: "text/plain" })
        .field("workspaceId", WS_ID);
      await flushResponseLifecycle();

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("embedding_not_configured");
      expect(unlinkCallsFor(unlinkSpy, token).length).toBeGreaterThan(0);
      expect(filesMatching(token)).toEqual([]);
    } finally {
      unlinkSpy.mockRestore();
      cleanupMatching(token);
      if (previousGetSetting) (getSetting as jest.Mock).mockImplementation(previousGetSetting);
      else (getSetting as jest.Mock).mockReset();
    }
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck

/**
 * api-design sweep (2026-09-24) — cursor pagination + canonical error
 * envelope + If-Match optimistic concurrency.
 *
 *   - GET /api/documents legacy mode byte-identical (bare array, no take).
 *   - Cursor mode ({items, nextCursor}) on limit/cursor presence; keyset
 *     predicate AND-composed under the access OR-filter; hard limit 100;
 *     invalid cursor → 400 envelope.
 *   - GET /api/workspaces/:workspaceId/chats — the same contract.
 *   - If-Match on PUT /api/documents/:documentId/text — absent skips,
 *     stale → 409 stale_version with the current validator.
 *
 * Mock scaffold mirrors documentsListDlpCount.test.ts (mockPrisma + supertest
 * against createApp()). Cursor codec + envelope shape unit-pinned directly.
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
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // Phase 274 (D-07): ADMIN_PRIVACY_MODE explicit for the shared access layer;
  // every other key stays "false".
  getSetting: jest.fn((key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/ragOcrService", () => ({
  extractTextFromPdf: jest.fn(),
  cleanupOcrTextFile: jest.fn(),
}));

import request from "supertest";
import { createApp } from "../index";
import { generateTestToken, adminUser } from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import {
  checkIfMatch,
  encodeCursor,
  decodeCursor,
  keysetWhere,
  requestIdMiddleware,
} from "../utils/httpError";

const app = createApp();

const WS_ID = "ws-cursor-1";

function docScalarFixture(id: string, createdAtIso: string) {
  return {
    id,
    workspaceId: WS_ID,
    organizationId: "00000000-0000-0000-0000-000000000000",
    name: `${id}.md`,
    type: "md",
    status: "completed",
    statusMessage: null,
    progress: 0,
    fileSize: 10,
    chunkCount: 1,
    embeddingModel: "Xenova/all-MiniLM-L6-v2",
    createdAt: new Date(createdAtIso),
    updatedAt: new Date(createdAtIso),
    deletedAt: null,
    _count: { dlpEntities: 0 },
  };
}

function chatFixture(id: string, updatedAtIso: string) {
  return {
    id,
    workspaceId: WS_ID,
    name: `chat-${id}`,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: new Date(updatedAtIso),
    deletedAt: null,
    _count: { messages: 2 },
    pins: [],
    connectorSessions: [],
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) => {
    if (args?.where?.id === adminUser.id) return Promise.resolve(adminUser);
    return Promise.resolve(null);
  });
  (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: "00000000-0000-0000-0000-000000000000",
  });
});

// ───────────────────────── httpError helpers ─────────────────────────

describe("httpError helpers (unit)", () => {
  it("checkIfMatch: absent header → 'absent'; '*' → 'match'; quotes stripped", () => {
    const current = new Date("2026-09-24T10:00:00Z");
    expect(checkIfMatch(undefined, current)).toBe("absent");
    expect(checkIfMatch("", current)).toBe("absent");
    expect(checkIfMatch("*", current)).toBe("match");
    expect(checkIfMatch('"2026-09-24T10:00:00.000Z"', current)).toBe("match");
    expect(checkIfMatch("2026-09-24T10:00:00.000Z", current)).toBe("match");
    expect(checkIfMatch('"2026-09-24T09:00:00.000Z"', current)).toBe("stale");
  });

  it("checkIfMatch accepts ISO strings and Date inputs symmetrically", () => {
    expect(checkIfMatch('"2026-09-24T10:00:00.000Z"', "2026-09-24T10:00:00.000Z")).toBe("match");
    expect(checkIfMatch('"2026-09-24T10:00:00.000Z"', new Date("2026-09-24T10:00:00Z"))).toBe("match");
  });

  it("cursor encode/decode roundtrip + malformed rejection", () => {
    const encoded = encodeCursor(new Date("2026-09-24T10:00:00Z"), "doc-42");
    expect(decodeCursor(encoded)).toEqual({ timestamp: "2026-09-24T10:00:00.000Z", id: "doc-42" });
    expect(decodeCursor("garbage!")).toBeNull();
    expect(decodeCursor(Buffer.from("v2|2026-09-24T10:00:00Z|doc-42").toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from("v1|not-a-date|doc-42").toString("base64url"))).toBeNull();
  });

  it("keysetWhere builds the strictly-after predicate for (timestamp DESC, id DESC)", () => {
    const w = keysetWhere("createdAt", { timestamp: "2026-09-24T10:00:00.000Z", id: "doc-42" }) as any;
    const ts = new Date("2026-09-24T10:00:00.000Z");
    expect(w.OR).toEqual([
      { createdAt: { lt: ts } },
      { AND: [{ createdAt: ts }, { id: { lt: "doc-42" } }] },
    ]);
  });

  it("requestIdMiddleware mints a UUID and echoes it; honors an inbound id", () => {
    const req: any = { header: jest.fn(() => undefined) };
    const setHeader = jest.fn();
    const res: any = { setHeader };
    let nextCalled = false;
    requestIdMiddleware(req as never, res as never, () => {
      nextCalled = true;
    });
    expect(nextCalled).toBe(true);
    expect(req.requestId).toMatch(/[0-9a-f-]{36}/);
    expect(setHeader).toHaveBeenCalledWith("X-Request-Id", req.requestId);

    const req2: any = { header: jest.fn(() => "proxy-abc-123") };
    requestIdMiddleware(req2 as any, { setHeader } as any, () => {});
    expect(req2.requestId).toBe("proxy-abc-123");

    // Oversized inbound ids are replaced (header-injection cap).
    const req3: any = { header: jest.fn(() => "x".repeat(129)) };
    requestIdMiddleware(req3 as any, { setHeader } as any, () => {});
    expect(req3.requestId).toMatch(/[0-9a-f-]{36}/);
  });
});

// ───────────────────── GET /api/documents pagination ─────────────────────

describe("GET /api/documents — cursor pagination (opt-in)", () => {
  const token = () => `Bearer ${generateTestToken(adminUser.id)}`;

  it("legacy mode: no query params → bare array response, findMany WITHOUT take", async () => {
    (prisma.document.findMany as jest.Mock).mockResolvedValue([docScalarFixture("d1", "2026-09-20T00:00:00Z")]);

    const res = await request(app)
      .get("/api/documents")
      .set("Authorization", `Bearer ${tokenAdmin()}`)
      .expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body[0].id).toBe("d1");
    // updatedAt rides rows (additive — the If-Match validator for PUT /text).
    expect(res.body[0].updatedAt).toBeDefined();
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as { take?: number };
    expect(arg.take).toBeUndefined();
  });

  it("cursor mode: ?limit=2 switches to {items, nextCursor} envelope with take", async () => {
    (prisma.document.findMany as jest.Mock).mockResolvedValue([
      docScalarFixture("d1", "2026-09-20T00:00:00Z"),
      docScalarFixture("d2", "2026-09-19T00:00:00Z"),
    ]);

    const res = await request(app)
      .get("/api/documents?limit=2")
      .set("Authorization", `Bearer ${tokenAdmin()}`)
      .expect(200);

    expect(Array.isArray(res.body)).toBe(false);
    expect(res.body.items).toHaveLength(2);
    expect(typeof res.body.nextCursor).toBe("string");
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    expect(arg.take).toBe(2);
    // Total order: the id tiebreaker rides orderBy.
    expect(arg.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("cursor mode: last page (fetched < limit) → nextCursor null", async () => {
    (prisma.document.findMany as jest.Mock).mockResolvedValue([docScalarFixture("d1", "2026-09-20T00:00:00Z")]);

    const res = await request(app)
      .get("/api/documents?limit=10")
      .set("Authorization", `Bearer ${tokenAdmin()}`)
      .expect(200);

    expect(res.body.items).toHaveLength(1);
    expect(res.body.nextCursor).toBeNull();
  });

  it("cursor mode: ?cursor=<opaque> AND-composes the keyset predicate under the access OR-filter", async () => {
    (prisma.document.findMany as jest.Mock).mockResolvedValue([]);
    const cursor = encodeCursor(new Date("2026-09-20T00:00:00Z"), "d-earlier");

    await request(app)
      .get(`/api/documents?cursor=${encodeURIComponent(cursor)}`)
      .set("Authorization", `Bearer ${tokenAdmin()}`)
      .expect(200);

    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0] as any;
    const ts = new Date("2026-09-20T00:00:00.000Z");
    // AND-composed: cursor arms + the base where (deletedAt + access OR).
    expect(arg.where.AND).toHaveLength(2);
    expect(arg.where.AND[0].OR).toEqual([
      { createdAt: { lt: ts } },
      { AND: [{ createdAt: ts }, { id: { lt: "d-earlier" } }] },
    ]);
    expect(arg.where.AND[1].OR).toHaveLength(3); // the access OR-filter
  });

  it("malformed cursor → 400 invalid_cursor envelope (never a silent ignore)", async () => {
    const res = await request(app)
      .get("/api/documents?cursor=not-a-cursor")
      .set("Authorization", `Bearer ${tokenAdmin()}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_cursor");
    expect(res.body.error.requestId).toBeDefined();
  });

  it("?limit=0 → 400 envelope (min 1); ?limit=101 → 400 (cap 100)", async () => {
    const res0 = await request(app)
      .get("/api/documents?limit=0")
      .set("Authorization", `Bearer ${tokenAdmin()}`);
    expect(res0.status).toBe(400);
    expect(res0.body.error.code).toBe("invalid_query");

    const res101 = await request(app)
      .get("/api/documents?limit=101")
      .set("Authorization", `Bearer ${tokenAdmin()}`);
    expect(res101.status).toBe(400);
    expect(res101.body.error.code).toBe("invalid_query");
  });

  function tokenAdmin(): string {
    return generateTestToken(adminUser.id);
  }
});

// ───────────────── GET /api/workspaces/:ws/chats pagination ─────────────────

describe("GET /api/workspaces/:workspaceId/chats — cursor pagination (opt-in)", () => {
  beforeEach(() => {
    (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
      id: WS_ID,
      organizationId: "00000000-0000-0000-0000-000000000000",
    });
    // Phase 274 (D-04/D-07): the chat list resolves workspace access through
    // the shared access layer — the admin fixture owns the workspace via
    // project.createdBy so the explicit-mode grant check passes.
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
      id: WS_ID,
      deletedAt: null,
      projectId: "proj-cursor-1",
      project: { id: "proj-cursor-1", createdBy: adminUser.id },
    });
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      organizationId: "00000000-0000-0000-0000-000000000000",
    });
  });

  it("legacy mode: no query params → bare array, safety-capped take", async () => {
    (prisma.chat.findMany as jest.Mock).mockResolvedValue([chatFixture("c1", "2026-09-21T00:00:00Z")]);

    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/chats`)
      .set("Authorization", `Bearer ${generateTestToken(adminUser.id)}`)
      .expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    const arg = (prisma.chat.findMany as jest.Mock).mock.calls[0][0] as any;
    // Unbounded-query safety net (2026-11-16): legacy mode is capped, not
    // paginated — the response shape is still the bare array.
    expect(arg.take).toBe(1000);
    expect(arg.orderBy).toEqual([{ updatedAt: "desc" }, { id: "desc" }]);
  });

  it("cursor mode: ?limit=1 → {items, nextCursor}; nextCursor encodes the LAST row's (updatedAt, id)", async () => {
    (prisma.chat.findMany as jest.Mock).mockResolvedValue([chatFixture("c1", "2026-09-21T00:00:00Z")]);

    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/chats?limit=1`)
      .set("Authorization", `Bearer ${generateTestToken(adminUser.id)}`)
      .expect(200);

    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].isPinned).toBe(false); // the D-10 mapping rides the envelope
    const decoded = decodeCursor(res.body.nextCursor);
    expect(decoded).toEqual({ timestamp: "2026-09-21T00:00:00.000Z", id: "c1" });
  });

  it("malformed cursor → 400 invalid_cursor envelope", async () => {
    const res = await request(app)
      .get(`/api/workspaces/${WS_ID}/chats?cursor=zzz`)
      .set("Authorization", `Bearer ${generateTestToken(adminUser.id)}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_cursor");
  });
});
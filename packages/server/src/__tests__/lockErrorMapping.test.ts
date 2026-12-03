// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * lockErrorMapping.test.ts — Phase 249 Plan 04 (LOCK-03, D-04/D-05).
 *
 * Two levels of proof that proven lock contention and lock unavailability
 * reach the client as correct HTTP answers instead of the generic 500:
 *
 *  1. Mapping (Task 1): a minimal Express app with three throwing routes and
 *     `mountCatchAlls(app)`. The catch-all arm maps `DistributedLockBusyError`
 *     → 409 `lock_busy` and `LockUnavailableError` → 503 `lock_unavailable`,
 *     each with a bounded integer `Retry-After`, through the canonical
 *     `sendError` envelope (+ requestId). A generic error stays 500
 *     `internal_error`.
 *  2. Route boundary (Task 3): the real wiki write routers, with the page
 *     service rejecting with a lock error, prove the two-line rethrow reaches
 *     the same centralized mapping (409/503, never 500).
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({
  initPostgreSQLFTS: jest.fn(),
  MULTI_CONFIG_TSVECTOR:
    "to_tsvector('english', t) || to_tsvector('italian', t) || to_tsvector('german', t) || to_tsvector('french', t) || to_tsvector('spanish', t) || to_tsvector('russian', t) || to_tsvector('simple', t)",
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

jest.mock("../services/archiveIndexService", () => ({
  generateIndexFile: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

// Task 3: the page service is where the page lock lives. Rejecting from it
// simulates a lock-coordination failure at the exact boundary the routes must
// not swallow. Spread the real module so every other export keeps working
// (the wiki graph/import paths load it too).
jest.mock("../services/archivePageService", () => ({
  ...jest.requireActual("../services/archivePageService"),
  createPage: jest.fn(),
  getPage: jest.fn(),
  updatePage: jest.fn(),
  deletePage: jest.fn(),
}));

// Plan 07 (WR-01 / CR-01) and Plan 11 (CR-01 v2): the wiki approve/reject/undo
// handlers call into the write service. Partial mock — keep the real exports
// (the routes import `WikiEditStateError` for their status arms) and replace
// only the transitions so a lock-coordination rejection originates at the exact
// boundary the route must not swallow.
jest.mock("../services/wikiWriteService", () => ({
  ...jest.requireActual("../services/wikiWriteService"),
  applyWikiEdit: jest.fn(),
  rejectWikiEdit: jest.fn(),
  revertWikiEdit: jest.fn(),
}));

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    req.user = {
      id: "admin-001",
      roles: [
        {
          role: {
            name: "admin",
            permissions: [
              { permissionName: "archive:read" },
              { permissionName: "archive:write" },
              { permissionName: "archive:delete" },
            ],
          },
        },
      ],
    };
    next();
  },
  apiKeyMiddleware: (req: any, _res: any, next: any) => next(),
}));

import express, { type Express } from "express";
import request from "supertest";
import { createApp, mountCatchAlls } from "../index";
import { requestIdMiddleware } from "../utils/httpError";
import { DistributedLockBusyError, LockUnavailableError } from "../services/distributedLock";
import { createPage, getPage, updatePage, deletePage } from "../services/archivePageService";
import { rejectWikiEdit, revertWikiEdit, WikiEditStateError } from "../services/wikiWriteService";
import prisma from "../utils/prisma";

/**
 * A minimal app that reproduces both lock-coordination classes plus one generic
 * error, then mounts the REAL catch-all layer. `createApp()` does not mount the
 * catch-alls (they run after the plugin loaders), so tests must call
 * `mountCatchAlls` explicitly.
 */
function buildMappingApp(): Express {
  const app = express();
  app.use(requestIdMiddleware);
  app.get("/busy", () => {
    throw new DistributedLockBusyError("wiki:repo", 2_000);
  });
  app.get("/busy-short", () => {
    throw new DistributedLockBusyError("wiki:repo", 200);
  });
  app.get("/unavailable", () => {
    throw new LockUnavailableError("mcp:refresh", 60_000);
  });
  app.get("/unavailable-short", () => {
    throw new LockUnavailableError("mcp:refresh", 200);
  });
  app.get("/boom", () => {
    throw new Error("boom");
  });
  mountCatchAlls(app);
  return app;
}

describe("catch-all lock-coordination mapping (Phase 249, LOCK-03)", () => {
  const app = buildMappingApp();

  it("maps DistributedLockBusyError to 409 lock_busy with Retry-After: 2", async () => {
    const res = await request(app).get("/busy").expect(409);

    expect(res.headers["retry-after"]).toBe("2");
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.body.error.code).not.toBe("internal_error");
    expect(res.body.error.message).toContain("Another instance");
    // Canonical envelope + correlation: header echoed and mirrored in the body.
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.body.error.requestId).toBe(res.headers["x-request-id"]);
  });

  it("maps LockUnavailableError to 503 lock_unavailable with Retry-After: 30", async () => {
    const res = await request(app).get("/unavailable").expect(503);

    expect(res.headers["retry-after"]).toBe("30");
    expect(res.body.error.code).toBe("lock_unavailable");
    expect(res.body.error.code).not.toBe("internal_error");
    expect(res.body.error.message).toContain("unavailable");
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.body.error.requestId).toBe(res.headers["x-request-id"]);
  });

  it("bounds Retry-After at the integer floor of 1 for a 200 ms wait (both classes)", async () => {
    const busy = await request(app).get("/busy-short").expect(409);
    const unavailable = await request(app).get("/unavailable-short").expect(503);

    expect(busy.headers["retry-after"]).toBe("1");
    expect(unavailable.headers["retry-after"]).toBe("1");
  });

  it("keeps the generic 500 internal_error arm unchanged (no internal text leaked)", async () => {
    const res = await request(app).get("/boom").expect(500);

    expect(res.body.error.code).toBe("internal_error");
    expect(res.body.error.message).toBe("Internal server error");
    expect(JSON.stringify(res.body)).not.toContain("boom");
    expect(res.headers["retry-after"]).toBeUndefined();
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.body.error.requestId).toBe(res.headers["x-request-id"]);
  });
});

// ---------------------------------------------------------------------------
// Task 3 — route-boundary proof: the wiki write handlers rethrow instead of
// answering 500. createApp() does NOT mount the catch-alls, so the test mounts
// them explicitly (mirrors the boot sequence after the plugin loaders).
// ---------------------------------------------------------------------------

const routeApp = createApp();
mountCatchAlls(routeApp);

const AUTH = { Authorization: "Bearer test-token" };
const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440100";
const PAGE_SLUG = "acme-corporation";
const ARCHIVE_ROW = { id: ARCHIVE_ID, createdBy: "admin-001", deletedAt: null };
const PAGE_ROW = {
  id: "660e8400-e29b-41d4-a716-446655440200",
  archiveId: ARCHIVE_ID,
  slug: PAGE_SLUG,
  title: "ACME Corporation",
  bodyText: "ACME Corporation is a leading enterprise software company.",
  bodyHtml: "<p>ACME Corporation is a leading enterprise software company.</p>",
  frontmatter: {},
  category: "entities",
  createdBy: "admin-001",
  deletedAt: null,
};

const mockCreatePage = createPage as jest.Mock;
const mockGetPage = getPage as jest.Mock;
const mockUpdatePage = updatePage as jest.Mock;
const mockDeletePage = deletePage as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  // Re-seed after every clear so each case starts from "the request reaches
  // the service": the scoped archive resolves and the target page exists.
  (prisma.archive.findFirst as jest.Mock).mockResolvedValue(ARCHIVE_ROW);
  mockGetPage.mockResolvedValue(PAGE_ROW);
});

describe("wiki write routes rethrow lock errors to the catch-all (Phase 249, LOCK-03)", () => {
  const validCreateBody = {
    title: "ACME Corporation",
    slug: PAGE_SLUG,
    content: "# ACME Corp\n\nLeading enterprise software company.",
    category: "entities",
  };

  it("POST /api/archives/:archiveId/pages answers 409 lock_busy, never 500", async () => {
    mockCreatePage.mockRejectedValueOnce(new DistributedLockBusyError("wiki:repo", 10_000));

    const res = await request(routeApp)
      .post(`/api/archives/${ARCHIVE_ID}/pages`)
      .set(AUTH)
      .send(validCreateBody);

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.headers["retry-after"]).toBe("10");
    expect(mockCreatePage).toHaveBeenCalledTimes(1);
  });

  it("PUT /api/archives/:archiveId/pages/:slug answers 409 lock_busy, never 500", async () => {
    mockUpdatePage.mockRejectedValueOnce(new DistributedLockBusyError("wiki:repo", 3_000));

    const res = await request(routeApp)
      .put(`/api/archives/${ARCHIVE_ID}/pages/${PAGE_SLUG}`)
      .set(AUTH)
      .send({ title: "ACME Corp Updated" });

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.headers["retry-after"]).toBe("3");
    expect(mockUpdatePage).toHaveBeenCalledTimes(1);
  });

  it("DELETE /api/archives/:archiveId/pages/:slug answers 409 lock_busy, never 500", async () => {
    mockDeletePage.mockRejectedValueOnce(new DistributedLockBusyError("wiki:repo", 1_000));

    const res = await request(routeApp)
      .delete(`/api/archives/${ARCHIVE_ID}/pages/${PAGE_SLUG}`)
      .set(AUTH);

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.headers["retry-after"]).toBe("1");
    expect(mockDeletePage).toHaveBeenCalledTimes(1);
  });

  it("a LockUnavailableError at the create boundary answers 503 lock_unavailable", async () => {
    mockCreatePage.mockRejectedValueOnce(new LockUnavailableError("wiki:repo", 60_000));

    const res = await request(routeApp)
      .post(`/api/archives/${ARCHIVE_ID}/pages`)
      .set(AUTH)
      .send(validCreateBody);

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("lock_unavailable");
    expect(res.headers["retry-after"]).toBe("30");
  });

  it("POST /api/wikilinks/maintenance/:archiveId/merge answers 409 lock_busy, never 500", async () => {
    mockCreatePage.mockRejectedValueOnce(new DistributedLockBusyError("wiki:repo", 2_000));

    const res = await request(routeApp)
      .post(`/api/wikilinks/maintenance/${ARCHIVE_ID}/merge`)
      .set(AUTH)
      .send({ pageA: "alpha-page", pageB: "beta-page", title: "Merged Page", slug: "merged-page" });

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.headers["retry-after"]).toBe("2");
    expect(mockCreatePage).toHaveBeenCalledTimes(1);
  });

  it("the merge boundary maps LockUnavailableError to 503 lock_unavailable", async () => {
    mockCreatePage.mockRejectedValueOnce(new LockUnavailableError("wiki:repo", 5_000));

    const res = await request(routeApp)
      .post(`/api/wikilinks/maintenance/${ARCHIVE_ID}/merge`)
      .set(AUTH)
      .send({ pageA: "alpha-page", pageB: "beta-page", title: "Merged Page", slug: "merged-page" });

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("lock_unavailable");
    expect(res.headers["retry-after"]).toBe("5");
  });
});

// ---------------------------------------------------------------------------
// Plan 07 (WR-01) — the SEVENTH lock-bearing route: the undo handler joined
// the other six. A lock-coordination error from `revertWikiEdit` must reach
// the centralized map (409/503 + Retry-After), never the handler's 500.
// ---------------------------------------------------------------------------

describe("wiki undo route rethrows lock errors to the catch-all (Phase 249, WR-01)", () => {
  const RUN_ID = "9c7e8400-e29b-41d4-a716-446655440777";
  const APPLIED_RUN = {
    id: RUN_ID,
    archiveId: ARCHIVE_ID,
    pageSlug: PAGE_SLUG,
    action: "create",
    status: "APPLIED",
    createdBy: "admin-001",
    previewJson: { commitHash: "abc1234" },
  };
  const mockRevertWikiEdit = revertWikiEdit as jest.Mock;

  beforeEach(() => {
    // The run resolves APPLIED with a commit hash, so the request reaches the
    // service boundary instead of answering 404/400 first.
    (prisma.wikiEditRun.findFirst as jest.Mock).mockResolvedValue(APPLIED_RUN);
  });

  it("POST /api/wiki-write/:runId/undo answers 409 lock_busy, never 500", async () => {
    mockRevertWikiEdit.mockRejectedValueOnce(new DistributedLockBusyError("wiki:repo", 2_000));

    const res = await request(routeApp)
      .post(`/api/wiki-write/${RUN_ID}/undo`)
      .set(AUTH);

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.headers["retry-after"]).toBe("2");
    expect(mockRevertWikiEdit).toHaveBeenCalledTimes(1);
  });

  it("POST /api/wiki-write/:runId/undo answers 503 lock_unavailable with Retry-After: 5", async () => {
    mockRevertWikiEdit.mockRejectedValueOnce(new LockUnavailableError("wiki:repo", 5_000));

    const res = await request(routeApp)
      .post(`/api/wiki-write/${RUN_ID}/undo`)
      .set(AUTH);

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("lock_unavailable");
    expect(res.headers["retry-after"]).toBe("5");
    expect(mockRevertWikiEdit).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Plan 11 (CR-01 v2) — the EIGHTH lock-bearing route: reject now shares the
// per-page lock with approve and arbitrates the transition through the
// service. A lost transition is a client-visible 409; a lock-coordination
// error reaches the centralized map, never the handler's 500.
// ---------------------------------------------------------------------------

describe("wiki reject route answers state conflicts and lock errors (Phase 249, CR-01 v2)", () => {
  const RUN_ID = "9c7e8400-e29b-41d4-a716-446655440777";
  const PENDING_RUN = {
    id: RUN_ID,
    archiveId: ARCHIVE_ID,
    pageSlug: PAGE_SLUG,
    action: "create",
    status: "PENDING",
    createdBy: "admin-001",
    previewJson: { newContent: "# ACME" },
  };
  const mockRejectWikiEdit = rejectWikiEdit as jest.Mock;

  beforeEach(() => {
    // The run resolves PENDING, so the request reaches the service boundary
    // instead of answering 404 first.
    (prisma.wikiEditRun.findFirst as jest.Mock).mockResolvedValue(PENDING_RUN);
  });

  it("POST /api/wiki-write/:runId/reject answers 409 when the run moved on (never 200/500)", async () => {
    mockRejectWikiEdit.mockRejectedValueOnce(
      new WikiEditStateError("APPLIED", "PENDING"),
    );

    const res = await request(routeApp)
      .post(`/api/wiki-write/${RUN_ID}/reject`)
      .set(AUTH)
      .send({ runId: RUN_ID });

    expect(res.status).not.toBe(500);
    expect(res.status).not.toBe(200);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("APPLIED");
    expect(mockRejectWikiEdit).toHaveBeenCalledTimes(1);
  });

  it("POST /api/wiki-write/:runId/reject answers 409 lock_busy with Retry-After: 2", async () => {
    mockRejectWikiEdit.mockRejectedValueOnce(
      new DistributedLockBusyError("wiki:repo", 2_000),
    );

    const res = await request(routeApp)
      .post(`/api/wiki-write/${RUN_ID}/reject`)
      .set(AUTH)
      .send({ runId: RUN_ID });

    expect(res.status).not.toBe(500);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("lock_busy");
    expect(res.headers["retry-after"]).toBe("2");
    expect(mockRejectWikiEdit).toHaveBeenCalledTimes(1);
  });
});

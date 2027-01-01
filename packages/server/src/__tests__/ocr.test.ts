// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * OCR Route integration tests — supertest against Express app.
 * TDD tests covering multer PDF upload, job polling, and approve/reject endpoints.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  const mock = createMockPrisma();
  return { __esModule: true, default: mock.prisma };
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
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/archiveIndexService", () => ({
  rebuildAllIndexFiles: jest.fn().mockResolvedValue({ reindexed: 0, errors: [] }),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

// TEC-03b: redisService mock with a DEFAULT null return — every pre-existing
// test stays on the degraded (Redis absent) path. The mock instance is created
// INSIDE the factory (this file eagerly imports ../index → rateLimit → calls
// getRedis() at module scope, so an outer `const` would hit a TDZ); the test
// body reaches it via jest.requireMock, which returns the same cached module.
jest.mock("../services/redisService", () => {
  const mockGetRedis = jest.fn();
  return {
    getRedis: mockGetRedis,
    isRedisAvailable: jest.fn(() => mockGetRedis() !== null),
  };
});

// Mock ESM-only packages that Jest CommonJS mode cannot parse
jest.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: jest.fn(),
}));
jest.mock("puppeteer", () => ({
  launch: jest.fn(),
}));
jest.mock("sharp", () => jest.fn());

// Mock internalWidget routes to avoid apiKeyMiddleware loading issues in CI
jest.mock("../routes/internalWidget", () => {
  const { Router } = require("express");
  const router = Router();
  return { __esModule: true, default: router };
});

// Mock ocrJobService functions used by ocr.ts route
jest.mock("../services/ocrJobService", () => ({
  createOcrJob: jest.fn(),
  startOcrJob: jest.fn(),
  getOcrJob: jest.fn(),
  getOcrJobsByArchive: jest.fn(),
  completeOcrJob: jest.fn(),
  failOcrJob: jest.fn(),
  parseOcrJobResult: jest.fn((result: any) => (result && typeof result === "object" ? result : {})),
}));

jest.mock("../middleware/auth", () => ({
  // The route imports the real rotation-refusal helper (shared with
  // authMiddleware so the envelope cannot drift); a wholesale mock would leave
  // it undefined and turn the refusal into a 401 from the catch.
  sendPasswordRotationRequired: jest.requireActual("../middleware/auth")
    .sendPasswordRotationRequired,
  sendAccountDisabled: jest.requireActual("../middleware/auth").sendAccountDisabled,
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    // Audit fix: non-admin principal toggle for the archive visibility tests.
    const nonAdmin = req.headers["x-test-role"] === "user";
    req.userId = nonAdmin ? "user-002" : "admin-001";
    req.user = {
      id: req.userId,
      roles: [{
        role: {
          name: nonAdmin ? "user" : "admin",
          permissions: [
            // isAdmin() resolves through admin:settings — the admin principal
            // must carry it (archive visibility bypass via assertArchiveAccess).
            ...(nonAdmin ? [] : [{ permissionName: "admin:settings" }]),
            { permissionName: "archive:read" },
            { permissionName: "archive:write" },
            { permissionName: "archive:delete" },
          ],
        },
      }],
    };
    next();
  },
}));

import fs from "fs";
import path from "path";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createApp } from "../index";
import * as prismaModule from "../utils/prisma";
import * as ocrJobService from "../services/ocrJobService";

const prisma = prismaModule.default as any;
const mockOcrJobService = ocrJobService as jest.Mocked<typeof ocrJobService>;

// Audit fix: the OCR job routes assert archive visibility (assertArchiveAccess).
// Default fixture: an active archive visible to the image-route test principal
// ("orga-user", non-admin) — admin callers pass via the admin bypass instead.
(prisma.archive.findUnique as jest.Mock).mockResolvedValue({
  id: "11111111-1111-4111-8111-111111111111",
  createdBy: "orga-user",
  deletedAt: null,
  organizationId: "org-default",
});

// Handle to the factory-created redisService mock (see jest.mock above).
const { getRedis: mockGetRedis } = jest.requireMock("../services/redisService") as {
  getRedis: jest.Mock;
};

describe("OCR Routes", () => {
  let app: ReturnType<typeof createApp>;

  const validArchiveId = "11111111-1111-4111-8111-111111111111";
  const validJobId = "22222222-2222-4222-2222-222222222222";

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("GET /api/ocr/models", () => {
    beforeEach(() => {
      // The catalog route reads OCR-flagged models from the DB since Phase 47
      (prisma.providerModel.findMany as jest.Mock).mockResolvedValue([
        { name: "deepseek-ocr", isOcr: true },
        { name: "llava:13b", isOcr: true },
      ]);
    });

    it("returns 200 with an array of model configs containing name, promptTemplate, supportedModes", async () => {
      const res = await request(app)
        .get("/api/ocr/models")
        .set("Authorization", "Bearer test-token")
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);
      res.body.forEach((model: any) => {
        expect(model).toHaveProperty("name");
        expect(model).toHaveProperty("promptTemplate");
        expect(model).toHaveProperty("supportedModes");
      });
    });

    it("does not return the catalog on /api/archives/models", async () => {
      const res = await request(app)
        .get("/api/archives/models")
        .set("Authorization", "Bearer test-token")
        .expect(400);

      // Confirm it is NOT the model catalog (archives router intercepts with UUID validation)
      expect(Array.isArray(res.body)).toBe(false);
    });

    it("returns consistent data on rapid successive calls (cache hit)", async () => {
      const res1 = await request(app)
        .get("/api/ocr/models")
        .set("Authorization", "Bearer test-token")
        .expect(200);

      const res2 = await request(app)
        .get("/api/ocr/models")
        .set("Authorization", "Bearer test-token")
        .expect(200);

      expect(res2.body).toEqual(res1.body);
    });
  });

  describe("GET /api/archives/:id/jobs/:jobId", () => {
    it("returns 401 when not authenticated", async () => {
      await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}`)
        .expect(401);
    });

    it("returns job with progress/status/result on valid request", async () => {
      const fakeJob = {
        id: validJobId,
        archiveId: validArchiveId,
        type: "OCR",
        status: "PROCESSING",
        progress: 42,
        totalPages: 10,
        processedPages: 4,
        result: { qualityScore: 4 },
        error: null,
        createdBy: "admin-001",
        sourceFileName: "test.pdf",
      };
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(fakeJob);

      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}`)
        .set("Authorization", "Bearer test-token")
        .expect(200);

      expect(res.body).toMatchObject({
        id: validJobId,
        archiveId: validArchiveId,
        status: "PROCESSING",
        progress: 42,
      });
    });

    it("returns 404 when job not found", async () => {
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(null);

      await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}`)
        .set("Authorization", "Bearer test-token")
        .expect(404);
    });

    it("returns 404 when job belongs to different archive", async () => {
      const fakeJob = {
        id: validJobId,
        archiveId: "different-archive-id",
      };
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(fakeJob);

      await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}`)
        .set("Authorization", "Bearer test-token")
        .expect(404);
    });
  });

  describe("GET /api/archives/:id/jobs", () => {
    it("returns 401 when not authenticated", async () => {
      await request(app)
        .get(`/api/archives/${validArchiveId}/jobs`)
        .expect(401);
    });

    it("returns list of jobs for archive", async () => {
      const fakeJobs = [
        { id: "job-1", archiveId: validArchiveId, status: "COMPLETED" },
        { id: "job-2", archiveId: validArchiveId, status: "PENDING" },
      ];
      (mockOcrJobService.getOcrJobsByArchive as jest.Mock).mockResolvedValue(fakeJobs);

      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs`)
        .set("Authorization", "Bearer test-token")
        .expect(200);

      expect(res.body).toHaveLength(2);
    });
  });

  describe("POST /api/archives/:id/jobs/:jobId/approve", () => {
    it("returns 401 when not authenticated", async () => {
      await request(app)
        .post(`/api/archives/${validArchiveId}/jobs/${validJobId}/approve`)
        .expect(401);
    });

    it("returns 200 when approving a completed job", async () => {
      const fakeJob = {
        id: validJobId,
        archiveId: validArchiveId,
        status: "COMPLETED",
        result: { qualityScore: 4 },
      };
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(fakeJob);
      // prisma.ocrJob.update mock for updating result metadata
      prisma.ocrJob = { update: jest.fn().mockResolvedValue({}) };

      await request(app)
        .post(`/api/archives/${validArchiveId}/jobs/${validJobId}/approve`)
        .set("Authorization", "Bearer test-token")
        .set("Content-Type", "application/json")
        .send({})
        .expect(200);
    });

    it("returns 400 when job is not completed", async () => {
      const fakeJob = {
        id: validJobId,
        archiveId: validArchiveId,
        status: "PENDING",
      };
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(fakeJob);

      await request(app)
        .post(`/api/archives/${validArchiveId}/jobs/${validJobId}/approve`)
        .set("Authorization", "Bearer test-token")
        .expect(400);
    });
  });

  describe("POST /api/archives/:id/jobs/:jobId/reject", () => {
    it("returns 401 when not authenticated", async () => {
      await request(app)
        .post(`/api/archives/${validArchiveId}/jobs/${validJobId}/reject`)
        .expect(401);
    });

    it("returns 200 when rejecting a completed job with reason", async () => {
      const fakeJob = {
        id: validJobId,
        archiveId: validArchiveId,
        status: "COMPLETED",
        result: { qualityScore: 4 },
      };
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(fakeJob);
      prisma.ocrJob = { update: jest.fn().mockResolvedValue({}) };

      await request(app)
        .post(`/api/archives/${validArchiveId}/jobs/${validJobId}/reject`)
        .set("Authorization", "Bearer test-token")
        .send({ reason: "Poor OCR quality" })
        .expect(200);
    });

    it("returns 400 when job is not completed", async () => {
      const fakeJob = {
        id: validJobId,
        archiveId: validArchiveId,
        status: "PROCESSING",
      };
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(fakeJob);

      await request(app)
        .post(`/api/archives/${validArchiveId}/jobs/${validJobId}/reject`)
        .set("Authorization", "Bearer test-token")
        .send({ reason: "bad data" })
        .expect(400);
    });
  });

  // ─── TEC-03b: queryTokenAuth revocation on the image route (OQ2, Task 3) ───

  describe("GET /api/archives/:id/jobs/:jobId/pages/:pageNumber/image — revoked jti (TEC-03b)", () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockGetRedis.mockReturnValue(null);
    });

    it("returns 401 'Token revoked' when the query token's jti is blacklisted", async () => {
      mockGetRedis.mockReturnValue({ get: jest.fn().mockResolvedValue("1"), set: jest.fn() });
      const token = jwt.sign(
        { userId: "admin-001", jti: "revoked-ocr-jti" },
        "test-jwt-secret-for-unit-tests-32ch"
      );

      const res = await request(app)
        .get(
          `/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`
        )
        .set("Authorization", "Bearer test-token")
        .expect(401);

      expect(res.body.error).toBe("Token revoked");
    });

    it("lets a no-jti token pass the revocation gate (downstream 404 'Job not found')", async () => {
      mockGetRedis.mockReturnValue(null);
      // queryTokenAuth loads the user via getUserWithRoles → prisma.user.findUnique
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: "admin-001",
        username: "admin",
        roles: [],
      });
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(null);
      const token = jwt.sign(
        { userId: "admin-001" },
        "test-jwt-secret-for-unit-tests-32ch"
      );

      const res = await request(app)
        .get(
          `/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`
        )
        .set("Authorization", "Bearer test-token")
        .expect(404);

      expect(res.body.error).toBe("Job not found");
    });
  });

  // ─── CR-06 (185-05): the OCR image route asserts job org vs requester org ───
  // The ?token= auth tier resolves WHO the requester is; the handler must
  // additionally assert WHICH org the job belongs to (pre-fix IDOR: any valid
  // JWT could enumerate any org's OCR page images — potential PHI).
  describe("CR-06 — OCR image route org assertion (job.organizationId vs requester membership)", () => {
    const ORG_A = "aaaaaaaa-0000-4000-8000-00000000000a";
    const ORG_B = "bbbbbbbb-0000-4000-8000-00000000000b";

    // Materialize a REAL page image so the serve arm resolves through
    // sendFile (process.cwd() in jest = packages/server).
    const probeDir = path.resolve(process.cwd(), "storage/archives", validArchiveId);
    const probeFile = path.join(probeDir, "p1.png");

    beforeAll(() => {
      fs.mkdirSync(probeDir, { recursive: true });
      fs.writeFileSync(probeFile, "probe-image-bytes");
    });
    afterAll(() => {
      try { fs.unlinkSync(probeFile); } catch { /* best-effort */ }
      try { fs.rmdirSync(probeDir); } catch { /* best-effort */ }
      try { fs.rmdirSync(path.resolve(process.cwd(), "storage/archives")); } catch { /* best-effort */ }
      try { fs.rmdirSync(path.resolve(process.cwd(), "storage")); } catch { /* best-effort */ }
    });

    beforeEach(() => {
      mockGetRedis.mockReturnValue(null);
    });

    function seedUser(id: string, roles: unknown[] = []) {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id,
        username: id,
        roles,
      });
    }

    it("cross-org member → 404 'Job not found' (existence hidden, never the image)", async () => {
      seedUser("orgb-user");
      // D-01 membership shape: the requester's org resolves via
      // organizationMember.findFirst (joinedAt asc).
      (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
        organizationId: ORG_B,
      });
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue({
        id: validJobId,
        archiveId: validArchiveId,
        organizationId: ORG_A, // job belongs to org-a
        result: { pageResults: [{ pageNumber: 1, imagePath: "p1.png" }] },
      });

      const token = jwt.sign({ userId: "orgb-user" }, "test-jwt-secret-for-unit-tests-32ch");
      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .expect(404);

      expect(res.body.error).toBe("Job not found");
    });

    it("same-org member passes the org gate (200 — image bytes served)", async () => {
      seedUser("orga-user");
      (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
        organizationId: ORG_A,
      });
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue({
        id: validJobId,
        archiveId: validArchiveId,
        organizationId: ORG_A,
        result: { pageResults: [{ pageNumber: 1, imagePath: "p1.png" }] },
      });

      const token = jwt.sign({ userId: "orga-user" }, "test-jwt-secret-for-unit-tests-32ch");
      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .responseType("blob")
        .expect(200);
      // The org gate passed → the REAL image bytes reached the wire
      // (binary body — res.text is undefined for image/png; assert the buffer).
      expect((res.body as Buffer).toString("utf8")).toContain("probe-image-bytes");
    });

    it("platform admin keeps global visibility (any org served — isAdmin bypass)", async () => {
      seedUser("admin-001", [
        { role: { name: "admin", permissions: [{ permissionName: "admin:settings" }] } },
      ]);
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue({
        id: validJobId,
        archiveId: validArchiveId,
        organizationId: ORG_B, // admin is NOT a member of ORG_B — still served
        result: { pageResults: [{ pageNumber: 1, imagePath: "p1.png" }] },
      });

      const token = jwt.sign({ userId: "admin-001" }, "test-jwt-secret-for-unit-tests-32ch");
      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .responseType("blob")
        .expect(200);
      // Admin bypasses the org gate → the image bytes are served cross-org.
      expect((res.body as Buffer).toString("utf8")).toContain("probe-image-bytes");
      // The membership read never ran for the admin arm.
      expect(prisma.organizationMember.findFirst).not.toHaveBeenCalled();
    });

    it("job-scoped raw layout: the page image resolves under raw_sources/<jobId>/ — the preview side-by-side image|text contract", async () => {
      seedUser("orga-user");
      (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
        organizationId: ORG_A,
      });
      // The job-scoped raw layout (the cross-job overwrite fix): the
      // pipeline stores the page file's ARCHIVE-RELATIVE path per
      // pageResult — nested under the job's own dir. The image endpoint
      // (the LEFT pane) must resolve the nested dir the same way the text
      // side binds to the SAME pageResult's markdown — image and extracted
      // text ride one page record, across jobs immune to name reuse.
      const nestedRel = `raw_sources/${validJobId}/page-0001.png`;
      const nestedAbs = path.join(probeDir, nestedRel);
      fs.mkdirSync(path.dirname(nestedAbs), { recursive: true });
      fs.writeFileSync(nestedAbs, "job-scoped-image-bytes");
      try {
        (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue({
          id: validJobId,
          archiveId: validArchiveId,
          organizationId: ORG_A,
          result: {
            pageResults: [{
              pageNumber: 1,
              markdown: "page 1 extracted text",
              imagePath: nestedRel,
            }],
          },
        });

        const token = jwt.sign({ userId: "orga-user" }, "test-jwt-secret-for-unit-tests-32ch");
        const res = await request(app)
          .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
          .responseType("blob")
          .expect(200);
        // The REAL job-scoped bytes reached the wire — the LEFT pane serves
        // THIS job's page file, never a foreign job's overwrite.
        expect((res.body as Buffer).toString("utf8")).toContain("job-scoped-image-bytes");
      } finally {
        try { fs.rmSync(path.join(probeDir, "raw_sources"), { recursive: true, force: true }); } catch { /* best-effort */ }
      }
    });

    it("membershipless non-admin requester → 404 (fail-closed, D-02)", async () => {
      seedUser("lonely-user");
      (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue(null);
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue({
        id: validJobId,
        archiveId: validArchiveId,
        organizationId: ORG_A,
        result: { pageResults: [{ pageNumber: 1, imagePath: "p1.png" }] },
      });

      const token = jwt.sign({ userId: "orga-user" }, "test-jwt-secret-for-unit-tests-32ch");
      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .expect(404);

      expect(res.body.error).toBe("Job not found");
    });
  });

  // ─── quick 261117-jwt-epoch: credential epoch on the ?token= auth tier ───
  // queryTokenAuth authenticates a user JWT outside authMiddleware. Before the
  // residual-bypass fix it checked only the per-jti blacklist, so a token
  // minted under a rotated password could still fetch OCR page images.
  describe("GET /api/archives/:id/jobs/:jobId/pages/:pageNumber/image — credential epoch", () => {
    const epoch = new Date("2026-11-16T12:00:00.000Z");
    const epochSeconds = Math.floor(epoch.getTime() / 1000);
    const JWT_SECRET = "test-jwt-secret-for-unit-tests-32ch";

    beforeEach(() => {
      jest.clearAllMocks();
      mockGetRedis.mockReturnValue(null);
    });

    function seedUserWithEpoch() {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: "admin-001",
        username: "admin",
        roles: [],
        tokensValidAfter: epoch,
      });
    }

    it("rejects a ?token= minted before the password rotation (401)", async () => {
      seedUserWithEpoch();
      const token = jwt.sign({ userId: "admin-001", iat: epochSeconds - 1 }, JWT_SECRET);

      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .expect(401);

      expect(res.body.error).toBe("Token issued before credential rotation");
    });

    it("accepts a ?token= minted in the SAME second as the rotation (downstream 404)", async () => {
      seedUserWithEpoch();
      (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(null);
      const token = jwt.sign({ userId: "admin-001", iat: epochSeconds }, JWT_SECRET);

      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .expect(404);

      expect(res.body.error).toBe("Job not found");
    });

    it("rejects a ?token= whose account still needs a password rotation (403)", async () => {
      seedUserWithEpoch();
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: "admin-001",
        username: "admin",
        roles: [],
        tokensValidAfter: null,
        mustChangePassword: true,
      });
      const token = jwt.sign({ userId: "admin-001", iat: epochSeconds }, JWT_SECRET);

      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .expect(403);

      expect(res.body.error).toMatchObject({ code: "password_rotation_required" });
    });

    it("rejects a ?token= for a DISABLED account (401, fail closed)", async () => {
      (prisma.user.findUnique as jest.Mock).mockResolvedValue({
        id: "admin-001",
        username: "admin",
        roles: [],
        tokensValidAfter: null,
        disabledAt: new Date("2026-01-01T00:00:00Z"),
      });
      const token = jwt.sign({ userId: "admin-001", iat: epochSeconds }, JWT_SECRET);

      const res = await request(app)
        .get(`/api/archives/${validArchiveId}/jobs/${validJobId}/pages/1/image?token=${token}`)
        .expect(401);

      expect(res.body.error).toBe("Account is disabled");
    });
  });
});

// ─── Audit fix: archive visibility scope on OCR job routes ───────────────────
describe("OCR job routes — archive visibility scope (audit fix)", () => {
  const archiveId = "33333333-3333-4333-8333-333333333333";
  const jobId = "44444444-4444-4444-8444-444444444444";
  const scopedApp = createApp();
  const asUser = (role: "user" | "admin") => ({
    Authorization: "Bearer test-token",
    ...(role === "user" ? { "x-test-role": "user" } : {}),
  });
  const jobFixture = () => ({ id: jobId, archiveId, status: "COMPLETED", result: {} });

  beforeEach(() => {
    jest.clearAllMocks();
    // Tenant slot resolves the caller's org via the D-01 membership lookup.
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      organizationId: "org-default",
    });
    // Visibility scope: no sponsored sub-users (self scope).
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  });

  it("non-admin cannot read a job of another user's archive (404 Job not found)", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValueOnce({
      id: archiveId,
      createdBy: "owner-999",
      deletedAt: null,
      organizationId: "org-default",
    });
    (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(jobFixture());

    const res = await request(scopedApp)
      .get(`/api/archives/${archiveId}/jobs/${jobId}`)
      .set(asUser("user"));
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Job not found");
  });

  it("non-admin cannot list jobs of another user's archive (404 Archive not found)", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValueOnce({
      id: archiveId,
      createdBy: "owner-999",
      deletedAt: null,
      organizationId: "org-default",
    });

    const res = await request(scopedApp)
      .get(`/api/archives/${archiveId}/jobs`)
      .set(asUser("user"));
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Archive not found");
    expect(mockOcrJobService.getOcrJobsByArchive).not.toHaveBeenCalled();
  });

  it("non-admin cannot approve another user's job (404 Job not found)", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValueOnce({
      id: archiveId,
      createdBy: "owner-999",
      deletedAt: null,
      organizationId: "org-default",
    });
    (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(jobFixture());

    const res = await request(scopedApp)
      .post(`/api/archives/${archiveId}/jobs/${jobId}/approve`)
      .set(asUser("user"))
      .send({});
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Job not found");
  });

  it("the archive creator keeps access (200)", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValueOnce({
      id: archiveId,
      createdBy: "user-002",
      deletedAt: null,
      organizationId: "org-default",
    });
    (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(jobFixture());

    const res = await request(scopedApp)
      .get(`/api/archives/${archiveId}/jobs/${jobId}`)
      .set(asUser("user"));
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(jobId);
  });

  it("admin keeps access to any archive (200)", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValueOnce({
      id: archiveId,
      createdBy: "owner-999",
      deletedAt: null,
      organizationId: "org-default",
    });
    (mockOcrJobService.getOcrJob as jest.Mock).mockResolvedValue(jobFixture());

    const res = await request(scopedApp)
      .get(`/api/archives/${archiveId}/jobs/${jobId}`)
      .set(asUser("admin"));
    expect(res.status).toBe(200);
  });
});

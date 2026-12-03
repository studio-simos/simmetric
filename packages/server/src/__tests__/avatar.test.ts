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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- passthrough type mirrors the mock factory's any-accepting signature (documented pre-existing pattern across route suites)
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
  getSetting: jest.fn(() => ({ value: "localfs" })),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));

// Phase 184 (SAAS-03): provider mock surface lives in a shared helper so the
// hoisted jest.mock factory and the per-test handles reference the same fns.
jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

jest.mock("fs", () => ({
  // fs is used by index.ts (legacy arms) AND many transitive modules — keep
  // the real impl for everything except the read-existence/copy pair the
  // handlers touch; those are controlled per-test via these handles.
  ...jest.requireActual("fs"),
  existsSync: jest.fn(jest.requireActual("fs").existsSync),
  readFileSync: jest.fn(jest.requireActual("fs").readFileSync),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import fs from "fs";
import { mockProviderGet, mockProviderExists, mockGetStorageProvider } from "./helpers/mockStorageProvider";

const app = createApp();
const mockFsExistsSync = fs.existsSync as unknown as jest.Mock;
const mockFsReadFileSync = fs.readFileSync as unknown as jest.Mock;

const USER_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479"; // UUID (dash-bearing)
const TIMESTAMP = "1700000000000";
const FILENAME = `${USER_ID}-${TIMESTAMP}.webp`;
const ORG_ID = "org-00000000-0000-0000-0000-000000000001";
const AVATAR_KEY = `${ORG_ID}/avatars/128/${FILENAME}`;
// Phase 210 (FILEORG-01): the v2 per-user serving key — the SAME chain the
// writer used (builder → user.findUnique → {slug}-{code6} folder).
const V2_AVATAR_KEY = `${ORG_ID}/users/alice-f47ac1/uploads/avatars/128/${FILENAME}`;

beforeEach(() => {
  jest.clearAllMocks();
  mockProviderExists.mockResolvedValue(false);
  mockProviderGet.mockResolvedValue(Buffer.from("x"));
  // Default: the user's live membership resolves the org (row's-org rule)
  (prisma.organizationMember.findFirst as jest.Mock).mockImplementation((args: {
    where?: { userId?: string };
  }) => {
    if (args?.where?.userId === USER_ID) {
      return Promise.resolve({ organizationId: ORG_ID });
    }
    return Promise.resolve(null);
  });
  // Phase 210: the builder folder lookup — deterministic username for the
  // v2 per-user probe (folder = alice-f47ac1).
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({ username: "alice" });
  // Default: legacy fs arm misses (provider-first path is the one under test)
  mockFsExistsSync.mockReturnValue(false);
});

describe("GET /avatars/:size/:file — provider-first download endpoint (D-03)", () => {
  test("serves provider bytes byte-equal with image/webp content type (Phase 210: the v2 per-user key hits FIRST)", async () => {
    mockProviderExists.mockResolvedValue(true);
    mockProviderGet.mockResolvedValue(Buffer.from("provider-bytes-123"));

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("provider-bytes-123");
    expect(res.headers["content-type"]).toMatch(/image\/webp/);
    // Phase 210 (FILEORG-01): the writer's chain wins — the v2 per-user key
    // is probed first and its hit SHORT-CIRCUITS (the 184 probe never fires).
    expect(mockProviderExists).toHaveBeenCalledWith(V2_AVATAR_KEY);
    expect(mockProviderGet).toHaveBeenCalledWith(V2_AVATAR_KEY);
    expect(mockProviderExists).not.toHaveBeenCalledWith(AVATAR_KEY);
    // row's-org rule: the key prefix comes from the LOOKED-UP membership row
    expect(mockGetStorageProvider).toHaveBeenCalledWith(ORG_ID);
  });

  test("Phase 210 serving parity: a v2 per-user key hit serves from the provider on any node (S3 multi-node)", async () => {
    // Only the v2 key exists (post-210 bytes) — the handler must find and
    // serve them through the v2 arm without touching the fs arm.
    mockProviderExists.mockImplementation((key: string) =>
      Promise.resolve(key === V2_AVATAR_KEY),
    );
    mockProviderGet.mockResolvedValue(Buffer.from("v2-bytes"));
    mockFsExistsSync.mockReturnValue(false);

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("v2-bytes");
    expect(res.headers["content-type"]).toMatch(/image\/webp/);
    expect(mockProviderGet).toHaveBeenCalledWith(V2_AVATAR_KEY);
    // fs arm never ran — the provider probe satisfied the request
    expect(mockFsExistsSync).not.toHaveBeenCalled();
  });

  test("184-era key fallback: pre-210 avatar bytes keep serving through the second probe", async () => {
    // v2 probe misses, 184 probe hits — replaced-never avatars still serve.
    mockProviderExists.mockImplementation((key: string) =>
      Promise.resolve(key === AVATAR_KEY),
    );
    mockProviderGet.mockResolvedValue(Buffer.from("184-bytes"));

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("184-bytes");
    expect(mockProviderExists).toHaveBeenCalledWith(V2_AVATAR_KEY);
    expect(mockProviderExists).toHaveBeenCalledWith(AVATAR_KEY);
    expect(mockProviderGet).toHaveBeenCalledWith(AVATAR_KEY);
    expect(mockProviderGet).not.toHaveBeenCalledWith(V2_AVATAR_KEY);
  });

  test("legacy file serves via the fs arm when the provider misses (coexistence)", async () => {
    mockProviderExists.mockResolvedValue(false);
    mockFsExistsSync.mockImplementation((p: string) => p.includes("storage/uploads/avatars"));
    mockFsReadFileSync.mockImplementation(((p: string) => {
      if (p.includes("storage/uploads/avatars")) return Buffer.from("legacy-bytes");
      throw new Error("unexpected read");
    }) as typeof fs.readFileSync);

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("legacy-bytes");
    expect(res.headers["content-type"]).toMatch(/image\/webp/);
  });

  test("both arms miss → 404 (static 404 shape, no JSON body contract)", async () => {
    mockProviderExists.mockResolvedValue(false);

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).toBe(404);
  });

  test("traversal payload → rejected (never a read)", async () => {
    // path.basename strips the ".."-segments, but the ".." remnant or the
    // size allowlist must reject before any provider/fs resolution.
    const res = await request(app).get(`/avatars/128/..%2F..%2Fsecrets`);
    expect([400, 404]).toContain(res.status);
    expect(mockProviderGet).not.toHaveBeenCalled();
    expect(mockGetStorageProvider).not.toHaveBeenCalled();

    // Dot-dot INSIDE the sanitized name is rejected outright
    const res2 = await request(app).get(`/avatars/128/x..y-${TIMESTAMP}.webp`);
    expect([400, 404]).toContain(res2.status);
    expect(mockProviderGet).not.toHaveBeenCalled();
  });

  test("non-listed size → 400 allowlist rejection", async () => {
    const res = await request(app).get(`/avatars/512/${FILENAME}`);
    expect(res.status).toBe(400);
    expect(mockProviderGet).not.toHaveBeenCalled();
  });

  test("failure probe: provider throws → fs fallback serves or 404s — never a 500", async () => {
    mockProviderExists.mockRejectedValue(new Error("MinIO down"));

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).not.toBe(500);
    expect([200, 404]).toContain(res.status);
  });

  test("failure probe: provider RESOLUTION throws (s3 misconfigured) → fs fallback, never a 500", async () => {
    mockGetStorageProvider.mockRejectedValueOnce(new Error("s3 provider requires S3_BUCKET via system config"));

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).not.toBe(500);
  });

  test("membership lookup miss → default-org key attempt, then fs fallback", async () => {
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue(null);
    mockProviderExists.mockResolvedValue(false);
    mockFsExistsSync.mockReturnValue(false);

    const res = await request(app).get(`/avatars/128/${FILENAME}`);

    expect(res.status).toBe(404);
    // Key attempted with the default-org fallback prefix
    expect(mockProviderExists).toHaveBeenCalledWith(
      `00000000-0000-0000-0000-000000000000/avatars/128/${FILENAME}`,
    );
  });
});

describe("GET /branding/:file — provider-first download endpoint (D-04)", () => {
  test("serves provider bytes with a global (default-org) key when unauthenticated", async () => {
    mockProviderExists.mockResolvedValue(true);
    mockProviderGet.mockResolvedValue(Buffer.from("branding-bytes"));

    const res = await request(app).get("/branding/app-icon.png");

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("branding-bytes");
    expect(mockProviderExists).toHaveBeenCalledWith(
      "00000000-0000-0000-0000-000000000000/branding/app-icon.png",
    );
  });

  test("content type is extension-mapped (the enterprise upload route writes app-icon.{png,svg,ico,webp} and the frontend renders via <img>)", async () => {
    mockProviderExists.mockResolvedValue(true);
    mockProviderGet.mockResolvedValue(Buffer.from("svg-bytes"));

    const png = await request(app).get("/branding/app-icon.png");
    expect(png.headers["content-type"]).toMatch(/image\/png/);
    const svg = await request(app).get("/branding/app-icon.svg");
    expect(svg.headers["content-type"]).toMatch(/image\/svg\+xml/);
    const ico = await request(app).get("/branding/app-icon.ico");
    expect(ico.headers["content-type"]).toMatch(/image\/x-icon/);
    const webp = await request(app).get("/branding/app-icon.webp");
    expect(webp.headers["content-type"]).toMatch(/image\/webp/);
  });

  test("missing branding file (both arms) → 404", async () => {
    mockProviderExists.mockResolvedValue(false);

    const res = await request(app).get("/branding/app-icon.png");

    expect(res.status).toBe(404);
  });

  // quick 261116-qyj: the icon filename is stable across re-uploads, so a
  // key-based ETag made every revalidation answer 304 and the browser kept the
  // OLD bytes ("uploaded, no error, icon unchanged"). The validator is now the
  // content hash and the response is revalidated every time.
  test("ETag is content-addressed: a replaced icon is never served as a 304", async () => {
    mockProviderExists.mockResolvedValue(true);
    mockProviderGet.mockResolvedValue(Buffer.from("first-icon-bytes"));

    const first = await request(app).get("/branding/app-icon.png");
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-cache");
    expect(first.headers["x-content-type-options"]).toBe("nosniff");

    mockProviderGet.mockResolvedValue(Buffer.from("second-icon-bytes"));
    const second = await request(app).get("/branding/app-icon.png");
    expect(second.headers["etag"]).not.toBe(first.headers["etag"]);

    // A client still holding the OLD validator must get the NEW bytes (200),
    // never a 304 that leaves the stale image on screen.
    const revalidated = await request(app)
      .get("/branding/app-icon.png")
      .set("If-None-Match", String(first.headers["etag"]));
    expect(revalidated.status).toBe(200);
    expect(revalidated.body.toString()).toBe("second-icon-bytes");
  });

  test("the legacy fs arm uses the same content-addressed validator", async () => {
    mockProviderExists.mockResolvedValue(false);
    mockFsExistsSync.mockReturnValue(true);
    mockFsReadFileSync.mockReturnValue(Buffer.from("legacy-icon-bytes"));

    const res = await request(app).get("/branding/app-icon.png");

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-cache");
    expect(res.headers["etag"]).toMatch(/^"[0-9a-f]{64}"$/);
  });

  test("branding traversal payload → rejected (never a read)", async () => {
    const res = await request(app).get("/branding/..%2F..%2Fsecrets");
    expect([400, 404]).toContain(res.status);
    expect(mockProviderGet).not.toHaveBeenCalled();
  });

  test("provider throw → fs fallback or 404, never a 500", async () => {
    mockProviderExists.mockRejectedValue(new Error("MinIO down"));

    const res = await request(app).get("/branding/app-icon.png");

    expect(res.status).not.toBe(500);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 259 (PROF-01) — per-request avatar cap enforcement on
 * POST /api/users/:id/avatar.
 *
 * Pins:
 *  1. an upload larger than the effective cap → 413 with the canonical
 *     envelope `{ error: { code: "file_too_large", details: { maxBytes } } }`,
 *     carrying the SAME cap multer enforced (resolved ONCE per request);
 *  2. a file of exactly the cap passes (multer hands busboy cap + 1);
 *  3. a file below the cap succeeds exactly as before (200);
 *  4. a non-image MIME keeps the legacy 400 `{ error: message }` shape —
 *     only LIMIT_FILE_SIZE is a 413.
 *
 * The real `createAvatarUpload`/`avatarFileFilter` are kept (they are the
 * enforcement under test); only the sharp-backed resize is stubbed so the
 * handler can complete on the passing arms.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: Record<string, unknown>) => where,
  };
});

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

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

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: unknown, _res: unknown, next: () => void) => {
    const r = req as { userId: string; user: unknown };
    r.userId = "user-1";
    r.user = {
      id: "user-1",
      roles: [
        { role: { id: "role-admin", name: "admin", permissions: [{ permissionName: "admin:settings" }] } },
      ],
    };
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/rbac", () => ({
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireWorkspaceAccess: (req: unknown, _res: unknown, next: () => void) => next(),
  requireWorkspaceWriteAccess: () => (req: unknown, _res: unknown, next: () => void) => next(),
  requireWorkspaceRead: (req: unknown, _res: unknown, next: () => void) => next(),
  requireProjectAccess: (req: unknown, _res: unknown, next: () => void) => next(),
  resolveWorkspaceRole: jest.fn(async () => null),
}));

jest.mock("../utils/auth", () => ({
  isAdmin: jest.fn(() => true),
  getEffectivePermissions: jest.fn(() => []),
}));

jest.mock("../services/authService", () => ({
  invalidateAuthCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));

jest.mock("../services/personalWorkspaceService", () => ({
  createPersonalWorkspace: jest.fn(),
  PersonalWorkspaceConflictError: class extends Error {},
}));

jest.mock("../services/visibilityScopeService", () => ({
  getVisibilityScope: jest.fn(async () => ({ visibleUserIds: null })),
}));

// The cap seam: per-arm control of the numeric value the route resolves.
jest.mock("../services/avatarPolicyService", () => ({
  safeGetAvatarMaxBytes: jest.fn(async () => 512 * 1024),
}));

jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);

// Keep the REAL factory + filter; stub only the sharp/provider resize the
// handler would otherwise run on the passing arms. The stubbed resize also
// reclaims the multer tmp file (mirrors the real ingress cleanup).
jest.mock("../services/avatarService", () => {
  const actual = jest.requireActual("../services/avatarService") as Record<string, unknown>;
  const realFs = jest.requireActual("fs") as typeof import("fs");
  return {
    ...actual,
    resizeAvatar: jest.fn(async (inputPath: string) => {
      try {
        realFs.unlinkSync(inputPath);
      } catch {
        // best-effort tmp cleanup (same shape as the real service)
      }
      return "/avatars/128/user-1-1700000000000.webp";
    }),
    deleteOldAvatars: jest.fn(async () => undefined),
  };
});

import express from "express";
import request from "supertest";
import fs from "node:fs";
import prisma from "../utils/prisma";
import userRoutes from "../routes/users";
import { safeGetAvatarMaxBytes } from "../services/avatarPolicyService";
import { isAdmin } from "../utils/auth";
import * as avatarService from "../services/avatarService";

const app = express();
app.use(express.json());
app.use("/api/users", userRoutes);

const TARGET = "user-1";
const CAP = 4096;
const mockSafeGetAvatarMaxBytes = safeGetAvatarMaxBytes as unknown as jest.Mock;

function uploadAsAdmin(buffer: Buffer, filename: string, contentType: string) {
  return uploadTo(TARGET, buffer, filename, contentType);
}

function uploadTo(target: string, buffer: Buffer, filename: string, contentType: string) {
  return request(app)
    .post(`/api/users/${target}/avatar`)
    .attach("avatar", buffer, { filename, contentType });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSafeGetAvatarMaxBytes.mockResolvedValue(CAP);
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.user.update as jest.Mock).mockResolvedValue({ id: TARGET, avatar: "/avatars/128/x.webp" });
});

describe("POST /api/users/:id/avatar — effective cap enforcement (PROF-01)", () => {
  it("rejects a file larger than the effective cap with 413 file_too_large + details.maxBytes", async () => {
    const res = await uploadAsAdmin(Buffer.alloc(CAP + 1, 0x41), "too-big.png", "image/png");

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("file_too_large");
    expect(res.body.error.message).toBe("File too large");
    expect(res.body.error.details.maxBytes).toBe(CAP);
    // The oversized body never reached the handler (rejected during the stream).
    expect(prisma.user.update).not.toHaveBeenCalled();
    // Resolved exactly ONCE for the request (T-259-06) — the same value the
    // parser enforced is the one echoed back.
    expect(mockSafeGetAvatarMaxBytes).toHaveBeenCalledTimes(1);
  });

  it("passes a file of exactly the cap (limits are strictly greater-than)", async () => {
    const res = await uploadAsAdmin(Buffer.alloc(CAP, 0x41), "exact.png", "image/png");

    expect(res.status).not.toBe(413);
    expect(res.status).toBe(200);
    expect(res.body.avatar).toBe("/avatars/128/user-1-1700000000000.webp");
    // resize ran with the multer tmp path (handler proceeded normally).
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: TARGET },
      data: { avatar: "/avatars/128/user-1-1700000000000.webp" },
    });
  });

  it("accepts a file below the cap and completes the upload as before", async () => {
    const res = await uploadAsAdmin(Buffer.alloc(Math.floor(CAP / 2), 0x41), "small.png", "image/png");

    expect(res.status).toBe(200);
    expect(res.body.avatar).toBe("/avatars/128/user-1-1700000000000.webp");
  });

  it("applies the cap resolved for THIS request (a different value changes the boundary)", async () => {
    const perRequestCap = 1024;
    mockSafeGetAvatarMaxBytes.mockResolvedValue(perRequestCap);

    const rejected = await uploadAsAdmin(Buffer.alloc(perRequestCap + 1, 0x41), "over.png", "image/png");
    expect(rejected.status).toBe(413);
    expect(rejected.body.error.details.maxBytes).toBe(perRequestCap);

    const accepted = await uploadAsAdmin(Buffer.alloc(perRequestCap, 0x41), "at.png", "image/png");
    expect(accepted.status).toBe(200);
  });

  it("keeps the legacy 400 { error } shape for non-size multer errors (MIME filter)", async () => {
    const res = await uploadAsAdmin(Buffer.from("not an image"), "note.txt", "text/plain");

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Unsupported file type: text/plain");
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("reclaims the multer temp file when the resize fails (CR-259-01)", async () => {
    const mockResize = avatarService.resizeAvatar as unknown as jest.Mock;
    mockResize.mockRejectedValueOnce(new Error("sharp boom"));

    const res = await uploadAsAdmin(Buffer.alloc(64, 0x41), "ok.png", "image/png");

    expect(res.status).toBe(500);
    const inputPath = mockResize.mock.calls.at(-1)?.[0] as string;
    expect(typeof inputPath).toBe("string");
    // resizeAvatar keeps its input on failure (retry aid); the route owns the
    // ingress lifecycle and must reclaim it — otherwise the temp dir leaks.
    expect(fs.existsSync(inputPath)).toBe(false);
  });

  it("rejects a foreign target BEFORE multer, so no bytes are streamed (CR-259-01)", async () => {
    (isAdmin as unknown as jest.Mock).mockReturnValueOnce(false);

    const res = await uploadTo("user-2", Buffer.alloc(64, 0x41), "ok.png", "image/png");

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Access denied");
    expect(avatarService.resizeAvatar).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

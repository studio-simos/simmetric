// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 221 (PRIVLOG-03) — the admin ledger route: 200 with the permission,
 * fail-closed 403 without (non-oracle); filter whitelist arms.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma, withSoftDelete: (w: unknown) => w };
});

jest.mock("../middleware/auth", () => {
  const state = { deny: false };
  return {
    __mockState: state,
    authMiddleware: (req: { headers?: Record<string, unknown>; userId?: string; organizationId?: string }, res: { status(n: number): { json(o: unknown): void }; json(o: unknown): void }, next: () => void) => {
      req.userId = "admin-001";
      req.organizationId = "org-default";
      next();
    },
    apiKeyMiddleware: (req: { userId?: string }, _res: unknown, next: () => void) => {
      req.userId = "service-account";
      next();
    },
  };
});

jest.mock("../middleware/rbac", () => {
  const { __mockState } = require("../middleware/auth") as { __mockState: { deny: boolean } };
  return {
    __esModule: true,
    requireAdmin: (_r: unknown, _res: unknown, next: () => void) => next(),
    requirePermission: (perm: unknown) => (_req: unknown, res: { status(n: number): { json(o: unknown): void }; json(o: unknown): void }, next: () => void) => {
      if (__mockState.deny) {
        res.status(403).json({ error: "Insufficient permissions" });
        return;
      }
      void perm;
      next();
    },
    requireProjectAccess: (...args: unknown[]) => ({ args }),
    requireWorkspaceRead: () => (_r: unknown, _res: unknown, next: () => void) => next(),
    requireWorkspaceWriteAccess: () => (_r: unknown, _res: unknown, next: () => void) => next(),
    requireWorkspaceAccess: (...args: unknown[]) => ({ args }),
    resolveWorkspaceRole: jest.fn(),
  } as never;
});

import { Router } from "express";
import request from "supertest";
import express from "express";
import prisma from "../utils/prisma";

const { __mockState } = require("../middleware/auth") as { __mockState: { deny: boolean } };

// Import AFTER the mocks — the router's real middleware stack is mocked.
import privacyLedgerRoutes from "../routes/privacyLedger";

function buildApp(): express.Express {
  const app = express();
  app.use("/api/privacy-ledger", privacyLedgerRoutes);
  return app;
}

describe("GET /api/privacy-ledger (PRIVLOG-03)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __mockState.deny = false;
    (prisma.privacyLedger.findMany as jest.Mock).mockResolvedValue([
      { id: "pl-1", kind: "online", origin: "server", pipeline: "chat", payload: "[REDACTED]", createdAt: new Date("2026-10-01T00:00:00Z") },
    ]);
    (prisma.privacyLedger.count as jest.Mock).mockResolvedValue(1);
  });

  afterEach(() => {
    __mockState.deny = false;
  });

  it("200 with the permission → {logs, total} shape + whitelist filters", async () => {
    const res = await request(buildApp()).get("/api/privacy-ledger?kind=online&pipeline=chat&limit=20&offset=0");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.logs[0].kind).toBe("online");
    const where = (prisma.privacyLedger.findMany as jest.Mock).mock.calls[0]![0].where;
    expect(where).toMatchObject({ kind: "online", pipeline: "chat" });
  });

  it("403 WITHOUT the permission — non-oracle body (no rows leak, same error shape as other 403s)", async () => {
    __mockState.deny = true;
    const res = await request(buildApp()).get("/api/privacy-ledger");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(prisma.privacyLedger.findMany).not.toHaveBeenCalled();
  });

  it("whitelist guard: unknown pipeline query never reaches the where-clause as a value", async () => {
    await request(buildApp()).get("/api/privacy-ledger?pipeline=DROP%20TABLE");
    const where = (prisma.privacyLedger.findMany as jest.Mock).mock.calls[0]![0].where;
    expect(where.pipeline).toBeUndefined();
  });

  it("malformed date → 400 (never a silent ignore)", async () => {
    const res = await request(buildApp()).get("/api/privacy-ledger?from=not-a-date");
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("from");
  });
});
void Router;
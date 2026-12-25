// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-02, D-07/D-08) — POST /api/system/restart battery.
 *
 * Minimal Express app + mocked middleware/shutdown/audit (the
 * pluginRoutes.test.ts idiom): the admin gate, the content-free audit awaited
 * before the 202, the single gracefulShutdown("restart") call, the fail-loud
 * exit(1) path and the desktop direct-invocation authority are pinned here.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/shutdownSequence", () => ({
  gracefulShutdown: jest.fn(),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

// The restart route must NOT consult deployment mode — the server is the
// authority if invoked directly even on desktop.
jest.mock("../services/deploymentDetectionService", () => {
  const mockState = { detectCalls: 0 };
  return {
    detectDeployment: jest.fn(() => {
      mockState.detectCalls += 1;
      throw new Error("POST /restart must not consult deployment mode");
    }),
    createNodeFsProbe: jest.fn(() => ({})),
    __mockState: mockState,
  };
});

type AuthMode = "ok" | "no-auth" | "no-permission";

jest.mock("../middleware/auth", () => {
  const mockState: { authMode: AuthMode; userId: string | null; authCalls: number } = {
    authMode: "ok",
    userId: "admin-user-id",
    authCalls: 0,
  };
  return {
    authMiddleware: (req: any, res: any, next: any) => {
      mockState.authCalls += 1;
      if (mockState.authMode === "no-auth") {
        res.status(401).json({ error: "Authentication required" });
        return;
      }
      req.userId = mockState.userId ?? undefined;
      req.user = { id: mockState.userId };
      next();
    },
    __mockState: mockState,
  };
});

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (req: any, _res: any, next: any) => {
    req.organizationId = "org-default";
    next();
  },
}));

jest.mock("../middleware/rbac", () => {
  const mockState = require("../middleware/auth").__mockState;
  return {
    requireAdmin: (_req: any, res: any, next: any) => {
      if (mockState.authMode === "no-permission") {
        res.status(403).json({ error: "Admin access required" });
        return;
      }
      next();
    },
  };
});

import express from "express";
import request from "supertest";

import systemEnvRoutes, { __resetRestartInFlightForTest } from "../routes/systemEnv";
import { gracefulShutdown } from "../services/shutdownSequence";
import { logEvent } from "../services/eventLogService";
import { logger } from "../utils/logger";
import { BOOT_ID, PROCESS_STARTED_AT } from "../utils/processIdentity";

const mockAuthState = require("../middleware/auth").__mockState as {
  authMode: AuthMode;
  userId: string | null;
  authCalls: number;
};
const mockDetectionState = require("../services/deploymentDetectionService").__mockState as {
  detectCalls: number;
};

const app = express();
app.use(express.json());
app.use("/api/system", systemEnvRoutes);

function expectAcceptedRestartBody(body: Record<string, unknown>): void {
  expect(body).toEqual({
    restarting: true,
    bootId: BOOT_ID,
    startedAt: PROCESS_STARTED_AT,
    requestedAt: expect.any(Number),
  });
  expect(typeof body["bootId"]).toBe("string");
  expect((body["bootId"] as string).length).toBeGreaterThan(0);
  expect(Number.isFinite(body["startedAt"])).toBe(true);
  expect(Number.isFinite(body["requestedAt"])).toBe(true);
  expect(body["requestedAt"] as number).toBeGreaterThanOrEqual(PROCESS_STARTED_AT);
}

beforeEach(() => {
  __resetRestartInFlightForTest();
  mockAuthState.authMode = "ok";
  mockAuthState.userId = "admin-user-id";
  mockAuthState.authCalls = 0;
  mockDetectionState.detectCalls = 0;
  (gracefulShutdown as jest.Mock).mockReset();
  (gracefulShutdown as jest.Mock).mockResolvedValue(undefined);
  (logEvent as jest.Mock).mockReset();
  (logEvent as jest.Mock).mockResolvedValue(undefined);
  (logger.error as jest.Mock).mockReset();
});

describe("POST /api/system/restart", () => {
  it("401 without authentication — no audit, no shutdown", async () => {
    mockAuthState.authMode = "no-auth";
    const res = await request(app).post("/api/system/restart");
    expect(res.status).toBe(401);
    expect(logEvent).not.toHaveBeenCalled();
    expect(gracefulShutdown).not.toHaveBeenCalled();
  });

  it("403 for a non-admin — no audit, no shutdown", async () => {
    mockAuthState.authMode = "no-permission";
    const res = await request(app).post("/api/system/restart");
    expect(res.status).toBe(403);
    expect(logEvent).not.toHaveBeenCalled();
    expect(gracefulShutdown).not.toHaveBeenCalled();
  });

  it("202 {restarting:true}, content-free audit, gracefulShutdown('restart') exactly once", async () => {
    const res = await request(app).post("/api/system/restart");

    expect(res.status).toBe(202);
    expectAcceptedRestartBody(res.body);
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "restart",
      "config.restart_requested",
      "admin-user-id",
    );
    // No metadata object is passed (content-free audit).
    expect((logEvent as jest.Mock).mock.calls[0]).toHaveLength(4);
    expect(gracefulShutdown).toHaveBeenCalledTimes(1);
    expect(gracefulShutdown).toHaveBeenCalledWith("restart");
  });

  it("awaits logEvent before responding and before starting teardown", async () => {
    let releaseAudit: (() => void) | null = null;
    (logEvent as jest.Mock).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseAudit = resolve;
        }),
    );

    const pending = request(app)
      .post("/api/system/restart")
      .then((response) => response);

    // Let the handler reach the awaited audit write.
    for (let attempt = 0; attempt < 100 && (logEvent as jest.Mock).mock.calls.length === 0; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(gracefulShutdown).not.toHaveBeenCalled();

    releaseAudit?.();
    const res = await pending;
    expect(res.status).toBe(202);
    expectAcceptedRestartBody(res.body);
    expect(gracefulShutdown).toHaveBeenCalledTimes(1);
  });

  it("a concurrent second POST is rejected with 409 — one audit, one teardown (CR-01)", async () => {
    let releaseAudit: (() => void) | null = null;
    (logEvent as jest.Mock).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseAudit = resolve;
        }),
    );

    const first = request(app)
      .post("/api/system/restart")
      .then((response) => response);

    for (let attempt = 0; attempt < 100 && (logEvent as jest.Mock).mock.calls.length === 0; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(logEvent).toHaveBeenCalledTimes(1);

    const second = await request(app).post("/api/system/restart");
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("restart_in_progress");
    expect(logEvent).toHaveBeenCalledTimes(1);

    releaseAudit?.();
    const firstRes = await first;
    expect(firstRes.status).toBe(202);
    expectAcceptedRestartBody(firstRes.body);
    expect(gracefulShutdown).toHaveBeenCalledTimes(1);
    expect(gracefulShutdown).toHaveBeenCalledWith("restart");
  });

  it("a failed audit releases the single-flight latch so the request can be retried", async () => {
    (logEvent as jest.Mock).mockRejectedValueOnce(new Error("audit down"));
    const failed = await request(app).post("/api/system/restart");
    expect(failed.status).toBe(500);
    expect(gracefulShutdown).not.toHaveBeenCalled();

    const retried = await request(app).post("/api/system/restart");
    expect(retried.status).toBe(202);
    expectAcceptedRestartBody(retried.body);
    expect(gracefulShutdown).toHaveBeenCalledTimes(1);
  });

  it("gracefulShutdown rejection logs through logger.error and exits(1)", async () => {
    (gracefulShutdown as jest.Mock).mockRejectedValue(new Error("shutdown boom"));
    const exitSpy = jest.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    try {
      const res = await request(app).post("/api/system/restart");
      expect(res.status).toBe(202);
      // The 202 is sent before teardown fires — the void-catch runs async.
      await new Promise((resolve) => setImmediate(resolve));
      expect(logger.error).toHaveBeenCalledWith("[restart] shutdown failed", {
        error: "shutdown boom",
      });
      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it("direct desktop invocation still returns 202 and calls gracefulShutdown once", async () => {
    process.env["SIM_DESKTOP"] = "1";
    try {
      const res = await request(app).post("/api/system/restart");
      expect(res.status).toBe(202);
      expectAcceptedRestartBody(res.body);
      expect(gracefulShutdown).toHaveBeenCalledTimes(1);
      expect(gracefulShutdown).toHaveBeenCalledWith("restart");
      expect(mockDetectionState.detectCalls).toBe(0);
    } finally {
      delete process.env["SIM_DESKTOP"];
    }
  });
});

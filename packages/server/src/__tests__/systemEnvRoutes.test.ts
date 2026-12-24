// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-05/D-08) — GET /api/system/env battery and the
 * no-auth passthrough proof that mounting systemEnvRoutes under /api/system
 * never shadows /api/system/is-initialized.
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

jest.mock("../services/deploymentDetectionService", () => {
  const mockState = {
    state: {
      mode: "host-native",
      editor: { writable: true, fileName: ".env" },
      supervision: { supervised: true, restart: "available" },
    },
    detectCalls: 0,
    lastInput: null as null | { env: Record<string, string | undefined>; fromDir: string },
  };
  return {
    detectDeployment: jest.fn((input: { env: Record<string, string | undefined>; fromDir: string }) => {
      mockState.detectCalls += 1;
      mockState.lastInput = input;
      return mockState.state;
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

import systemEnvRoutes from "../routes/systemEnv";

const mockAuthState = require("../middleware/auth").__mockState as {
  authMode: AuthMode;
  userId: string | null;
  authCalls: number;
};
const mockDetectionState = require("../services/deploymentDetectionService").__mockState as {
  state: {
    mode: string;
    editor: { writable: boolean; reason?: string; fileName?: string };
    supervision: { supervised: boolean | null; restart: "available" | "disabled" };
  };
  detectCalls: number;
  lastInput: null | { env: Record<string, string | undefined>; fromDir: string };
};

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/system", systemEnvRoutes);
  return app;
}

const app = makeApp();

const HOST_NATIVE_STATE = {
  mode: "host-native",
  editor: { writable: true, fileName: ".env" },
  supervision: { supervised: true, restart: "available" },
};

beforeEach(() => {
  mockAuthState.authMode = "ok";
  mockAuthState.userId = "admin-user-id";
  mockAuthState.authCalls = 0;
  mockDetectionState.state = HOST_NATIVE_STATE;
  mockDetectionState.detectCalls = 0;
  mockDetectionState.lastInput = null;
});

describe("GET /api/system/env", () => {
  it("401 without authentication — detection is not consulted", async () => {
    mockAuthState.authMode = "no-auth";
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(401);
    expect(mockDetectionState.detectCalls).toBe(0);
  });

  it("403 for a non-admin — detection is not consulted", async () => {
    mockAuthState.authMode = "no-permission";
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(403);
    expect(mockDetectionState.detectCalls).toBe(0);
  });

  it("200 for an admin: deployment.mode/supervision, editor and entries []", async () => {
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      deployment: { mode: "host-native", supervision: { supervised: true, restart: "available" } },
      editor: { writable: true, fileName: ".env" },
      entries: [],
    });
    expect(mockDetectionState.detectCalls).toBe(1);
    expect(mockAuthState.authCalls).toBe(1);
  });

  it("recomputes deployment on every request and surfaces the editor reason", async () => {
    mockDetectionState.state = {
      mode: "docker",
      editor: { writable: false, reason: "container_deployment" },
      supervision: { supervised: null, restart: "available" },
    };
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      deployment: { mode: "docker", supervision: { supervised: null, restart: "available" } },
      editor: { writable: false, reason: "container_deployment" },
      entries: [],
    });
  });

  it("never returns a planted env value (negative pin)", async () => {
    const marker = "planted-secret-marker-value-9f8e7d";
    process.env["SIM_TEST_ENV_MARKER"] = marker;
    try {
      const res = await request(app).get("/api/system/env");
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(marker);
      expect(mockDetectionState.lastInput?.env["SIM_TEST_ENV_MARKER"]).toBe(marker);
      expect(mockDetectionState.lastInput?.env).toBe(process.env);
    } finally {
      delete process.env["SIM_TEST_ENV_MARKER"];
    }
  });
});

describe("public /api/system/is-initialized stays reachable without auth", () => {
  function makePublicRouter() {
    const publicRouter = express.Router();
    publicRouter.get("/is-initialized", (_req, res) => {
      res.status(200).json({ initialized: true, setupWizardMode: "completed" });
    });
    return publicRouter;
  }

  it("systemEnvRoutes mounted first (worst case for shadowing) → 200, auth never called", async () => {
    mockAuthState.authCalls = 0;
    const shadowingApp = express();
    shadowingApp.use("/api/system", systemEnvRoutes);
    shadowingApp.use("/api/system", makePublicRouter());

    const res = await request(shadowingApp).get("/api/system/is-initialized");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ initialized: true, setupWizardMode: "completed" });
    expect(mockAuthState.authCalls).toBe(0);
    expect(mockDetectionState.detectCalls).toBe(0);
  });

  it("public router mounted first → 200, auth never called", async () => {
    mockAuthState.authCalls = 0;
    const publicFirstApp = express();
    publicFirstApp.use("/api/system", makePublicRouter());
    publicFirstApp.use("/api/system", systemEnvRoutes);

    const res = await request(publicFirstApp).get("/api/system/is-initialized");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ initialized: true, setupWizardMode: "completed" });
    expect(mockAuthState.authCalls).toBe(0);
    expect(mockDetectionState.detectCalls).toBe(0);
  });
});

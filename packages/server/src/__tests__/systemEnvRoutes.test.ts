// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-05/D-06) — /api/system/env route battery plus the
 * no-auth passthrough proof that mounting systemEnvRoutes under /api/system
 * never shadows /api/system/is-initialized.
 *
 * Minimal Express app + mocked middleware/deployment/envEditor/audit (the
 * pluginRoutes.test.ts idiom). The mocked envEditorService keeps the REAL
 * EnvEditorError class via requireActual so error mapping is pinned too.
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

jest.mock("../services/envEditorService", () => {
  const actual = jest.requireActual("../services/envEditorService");
  const mockState = {
    rootFile: { rootDir: "/fake/root", envPath: "/fake/root/.env" } as {
      rootDir: string;
      envPath: string;
    } | null,
    entries: [] as unknown[],
    readError: null as unknown,
    writeError: null as unknown,
    backupCreated: true,
    readCalls: 0,
    lastReadRoot: null as string | null,
    writeCalls: 0,
    writeArgs: [] as Array<{ rootDir: string; updates: Record<string, string> }>,
    rootResolveCalls: 0,
  };
  return {
    ...actual,
    resolveRootEnvFile: jest.fn(() => {
      mockState.rootResolveCalls += 1;
      return mockState.rootFile;
    }),
    readMaskedEnvForRoot: jest.fn(async (rootDir: string) => {
      mockState.readCalls += 1;
      mockState.lastReadRoot = rootDir;
      if (mockState.readError !== null) throw mockState.readError;
      return mockState.entries;
    }),
    writeEnvUpdatesForRoot: jest.fn(
      async (rootDir: string, updates: Record<string, string>) => {
        mockState.writeCalls += 1;
        mockState.writeArgs.push({ rootDir, updates });
        if (mockState.writeError !== null) throw mockState.writeError;
        return {
          updated: Object.keys(updates).sort(),
          backupCreated: mockState.backupCreated,
        };
      },
    ),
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
import { logEvent } from "../services/eventLogService";
import { EnvEditorError } from "../services/envEditorService";
import { logger } from "../utils/logger";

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
const mockEnvState = require("../services/envEditorService").__mockState as {
  rootFile: { rootDir: string; envPath: string } | null;
  entries: unknown[];
  readError: unknown;
  writeError: unknown;
  backupCreated: boolean;
  readCalls: number;
  lastReadRoot: string | null;
  writeCalls: number;
  writeArgs: Array<{ rootDir: string; updates: Record<string, string> }>;
  rootResolveCalls: number;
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

function resetState() {
  mockAuthState.authMode = "ok";
  mockAuthState.userId = "admin-user-id";
  mockAuthState.authCalls = 0;
  mockDetectionState.state = HOST_NATIVE_STATE;
  mockDetectionState.detectCalls = 0;
  mockDetectionState.lastInput = null;
  mockEnvState.rootFile = { rootDir: "/fake/root", envPath: "/fake/root/.env" };
  mockEnvState.entries = [];
  mockEnvState.readError = null;
  mockEnvState.writeError = null;
  mockEnvState.backupCreated = true;
  mockEnvState.readCalls = 0;
  mockEnvState.lastReadRoot = null;
  mockEnvState.writeCalls = 0;
  mockEnvState.writeArgs = [];
  mockEnvState.rootResolveCalls = 0;
  (logEvent as jest.Mock).mockReset();
  (logEvent as jest.Mock).mockResolvedValue(undefined);
  (logger.error as jest.Mock).mockReset();
}

beforeEach(() => {
  resetState();
});

const SAMPLE_ENTRIES = [
  { key: "JWT_SECRET", class: "readonly", configured: true, masked: "********" },
  { key: "LOG_LEVEL", class: "editable", configured: true, masked: "********" },
];

describe("GET /api/system/env", () => {
  it("401 without authentication — detection and read are not consulted", async () => {
    mockAuthState.authMode = "no-auth";
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(401);
    expect(mockDetectionState.detectCalls).toBe(0);
    expect(mockEnvState.readCalls).toBe(0);
  });

  it("403 for a non-admin — detection and read are not consulted", async () => {
    mockAuthState.authMode = "no-permission";
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(403);
    expect(mockDetectionState.detectCalls).toBe(0);
    expect(mockEnvState.readCalls).toBe(0);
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
    expect(mockEnvState.readCalls).toBe(1);
    expect(mockEnvState.lastReadRoot).toBe("/fake/root");
  });

  it("200 host-native returns entries from readMaskedEnvForRoot and no planted env value", async () => {
    const marker = "planted-secret-marker-4d3c2b1a";
    mockEnvState.entries = SAMPLE_ENTRIES;
    process.env["SIM_TEST_ENV_MARKER"] = marker;
    try {
      const res = await request(app).get("/api/system/env");
      expect(res.status).toBe(200);
      expect(res.body.entries).toEqual(SAMPLE_ENTRIES);
      expect(JSON.stringify(res.body)).not.toContain(marker);
      expect(mockEnvState.readCalls).toBe(1);
    } finally {
      delete process.env["SIM_TEST_ENV_MARKER"];
    }
  });

  it("docker returns entries [] and reason container_deployment and never calls read", async () => {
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
    expect(mockEnvState.readCalls).toBe(0);
  });

  it("host-native env_symlink returns entries [] and reason env_symlink and never calls read", async () => {
    mockDetectionState.state = {
      mode: "host-native",
      editor: { writable: false, reason: "env_symlink" },
      supervision: { supervised: false, restart: "available" },
    };
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      deployment: { mode: "host-native", supervision: { supervised: false, restart: "available" } },
      editor: { writable: false, reason: "env_symlink" },
      entries: [],
    });
    expect(mockEnvState.readCalls).toBe(0);
  });

  it("host-native unreadable .env yields entries []", async () => {
    mockEnvState.readError = new EnvEditorError("env_editor_unavailable", []);
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([]);
    expect(mockEnvState.readCalls).toBe(1);
  });

  it("host-native read-only still returns masked entries (read allowed when not writable)", async () => {
    mockDetectionState.state = {
      mode: "host-native",
      editor: { writable: false, reason: "not_writable" },
      supervision: { supervised: false, restart: "available" },
    };
    mockEnvState.entries = SAMPLE_ENTRIES;
    const res = await request(app).get("/api/system/env");
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual(SAMPLE_ENTRIES);
    expect(mockEnvState.readCalls).toBe(1);
  });

  it("never returns a planted env value (negative pin)", async () => {
    const marker = "planted-secret-marker-9f8e7d";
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

describe("PUT /api/system/env", () => {
  it("401 without authentication — no write, no audit", async () => {
    mockAuthState.authMode = "no-auth";
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "debug" } });
    expect(res.status).toBe(401);
    expect(mockEnvState.writeCalls).toBe(0);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("403 for a non-admin — no write, no audit", async () => {
    mockAuthState.authMode = "no-permission";
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "debug" } });
    expect(res.status).toBe(403);
    expect(mockEnvState.writeCalls).toBe(0);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("403 env_editor_unavailable when the editor is not writable — write is not called", async () => {
    mockDetectionState.state = {
      mode: "docker",
      editor: { writable: false, reason: "container_deployment" },
      supervision: { supervised: null, restart: "available" },
    };
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "debug" } });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("env_editor_unavailable");
    expect(res.body.error.details).toEqual({ reason: "container_deployment" });
    expect(mockEnvState.writeCalls).toBe(0);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("400 invalid_body for empty updates", async () => {
    const res = await request(app).put("/api/system/env").send({ updates: {} });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("invalid_body");
    expect(mockEnvState.writeCalls).toBe(0);
  });

  it("400 invalid_body for a missing body shape or unknown top-level field", async () => {
    const missing = await request(app).put("/api/system/env").send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("invalid_body");

    const unknown = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "info" }, organizationId: "org-x" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("invalid_body");
    expect(mockEnvState.writeCalls).toBe(0);
  });

  it("400 env_key_not_editable with key-only details when a non-editable key is sent", async () => {
    const planted = "planted-secret-value-8e7d6c";
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "info", JWT_SECRET: planted } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("env_key_not_editable");
    expect(res.body.error.details).toEqual({ keys: ["JWT_SECRET"] });
    expect(JSON.stringify(res.body)).not.toContain(planted);
    expect(mockEnvState.writeCalls).toBe(0);
  });

  it("400 env_value_invalid with key-only details and no value in the response", async () => {
    const planted = "planted-invalid-marker-7b6a5c";
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: planted } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("env_value_invalid");
    expect(res.body.error.details).toEqual({ keys: ["LOG_LEVEL"] });
    expect(JSON.stringify(res.body)).not.toContain(planted);
    expect(mockEnvState.writeCalls).toBe(0);
  });

  it("400 env_duplicate_key mapped from EnvEditorError and emits no audit", async () => {
    mockEnvState.writeError = new EnvEditorError("env_duplicate_key", [
      "OLLAMA_KEEP_ALIVE",
    ]);
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { OLLAMA_KEEP_ALIVE: "5m" } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("env_duplicate_key");
    expect(res.body.error.details).toEqual({ keys: ["OLLAMA_KEEP_ALIVE"] });
    expect(mockEnvState.writeCalls).toBe(1);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("403 env_editor_unavailable mapped from a service EnvEditorError", async () => {
    mockEnvState.writeError = new EnvEditorError("env_editor_unavailable", []);
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "debug" } });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("env_editor_unavailable");
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("403 env_editor_unavailable when root resolution returns null", async () => {
    mockEnvState.rootFile = null;
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { LOG_LEVEL: "debug" } });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("env_editor_unavailable");
    expect(mockEnvState.writeCalls).toBe(0);
  });

  it("500 env_write_failed logs code/keys only, emits no audit and never carries a value", async () => {
    const planted = "https://planted-marker.example.com";
    mockEnvState.writeError = new EnvEditorError("env_write_failed", [
      "SLACK_API_URL",
    ]);
    const res = await request(app)
      .put("/api/system/env")
      .send({ updates: { SLACK_API_URL: planted } });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(JSON.stringify(res.body)).not.toContain(planted);
    expect(logEvent).not.toHaveBeenCalled();
    const logged = JSON.stringify((logger.error as jest.Mock).mock.calls);
    expect(logged).not.toContain(planted);
    expect(logged).toContain("env_write_failed");
  });

  it("200 echoes sorted keys without values and audits config.env_updated after success", async () => {
    const planted = "https://planted-marker.example.com";
    const res = await request(app)
      .put("/api/system/env")
      .send({
        updates: {
          SLACK_API_URL: planted,
          LOG_LEVEL: "debug",
        },
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      updated: ["LOG_LEVEL", "SLACK_API_URL"],
      backupCreated: true,
      restartRequired: true,
    });
    expect(JSON.stringify(res.body)).not.toContain(planted);
    expect(mockEnvState.writeCalls).toBe(1);
    expect(mockEnvState.writeArgs[0]).toEqual({
      rootDir: "/fake/root",
      updates: { SLACK_API_URL: planted, LOG_LEVEL: "debug" },
    });
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      "system_config",
      "env",
      "config.env_updated",
      "admin-user-id",
      { keys: ["LOG_LEVEL", "SLACK_API_URL"] },
    );
    expect(JSON.stringify((logEvent as jest.Mock).mock.calls)).not.toContain(
      planted,
    );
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

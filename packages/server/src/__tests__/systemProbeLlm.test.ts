// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 258 (PROV-05, D-04; T-258-02) — the setup-wizard LLM probe URL.
 *
 * The route is unauthenticated and issues a server-side outbound request to a
 * wizard-supplied baseUrl, so `assertSafeProbeUrl` is the only SSRF defence.
 * The order is contract: COMPOSE the full URL with `buildProviderUrl` first,
 * then let the guard validate and pin the hostname (it never touches the
 * path), then call axios with the pinned href. Composing after the guard, or
 * rebuilding the path as an absolute URL against the base, would drop every
 * non-version prefix (`/api/paas/v4` → `/v1/models`).
 *
 * Air-gap safe (RESEARCH Pitfall 8): the guard and axios are mocked — no DNS
 * resolution, no outbound request.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    role: { findFirst: jest.fn() },
    userRole: { count: jest.fn(async () => 0) },
  },
}));

jest.mock("../config/env", () => ({
  __esModule: true,
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/systemConfigService", () => ({
  __esModule: true,
  seedConfigDefaults: jest.fn(),
  upsertSystemConfigRow: jest.fn(),
  getSetting: jest.fn(async () => ({ value: "active" })),
}));

jest.mock("../services/organizationService", () => ({
  __esModule: true,
  ensureDefaultOrgMembership: jest.fn(),
}));

jest.mock("../services/redisService", () => ({
  __esModule: true,
  getRedis: jest.fn(),
}));

jest.mock("../ocr/prewarm", () => ({
  __esModule: true,
  prewarmModel: jest.fn(),
}));

jest.mock("../services/dlpEvalService", () => ({
  __esModule: true,
  DLP_EVAL_LAST_RUN_KEY: "dlp:eval:last-run",
}));

jest.mock("../services/dlpBackfillService", () => ({
  __esModule: true,
  assertEvalGatePassed: jest.fn(),
  countEligibleDocuments: jest.fn(),
  enqueueDlpBackfillBatch: jest.fn(),
}));

jest.mock("../services/ftsService", () => ({
  __esModule: true,
  initPostgreSQLFTS: jest.fn(),
  MULTI_CONFIG_TSVECTOR: "",
}));

jest.mock("../utils/ssrfGuard", () => {
  const assertSafeProbeUrl = jest.fn(async (raw: string) => new URL(raw));
  return { __esModule: true, assertSafeProbeUrl };
});

jest.mock("../services/ollamaClient", () => ({
  __esModule: true,
  getOllamaClient: jest.fn(() => ({
    list: jest.fn(async () => ({ models: [{ name: "llama3" }] })),
  })),
}));

jest.mock("axios", () => {
  const get = jest.fn();
  return {
    __esModule: true,
    default: { get },
    AxiosError: jest.requireActual("axios").AxiosError,
  };
});

jest.mock("../middleware/auth", () => ({
  __esModule: true,
  authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
  apiKeyMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/tenantContext", () => ({
  __esModule: true,
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/rbac", () => ({
  __esModule: true,
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/rateLimit", () => ({
  __esModule: true,
  probeRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import express from "express";
import request from "supertest";
import axios from "axios";
import systemRoutes from "../routes/system";
import { getSetting } from "../services/systemConfigService";
import { assertSafeProbeUrl } from "../utils/ssrfGuard";
import { getEnv } from "../config/env";

const mockGetSetting = getSetting as jest.Mock;
const mockGetEnv = getEnv as jest.Mock;
const mockAssertSafeProbeUrl = assertSafeProbeUrl as jest.Mock;
const mockAxiosGet = (axios as unknown as { get: jest.Mock }).get;

const app = express();
app.use(express.json());
app.use("/api/system", systemRoutes);

describe("POST /api/system/probe-llm — URL composition (PROV-05, D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSetting.mockResolvedValue({ value: "active" });
    mockAssertSafeProbeUrl.mockImplementation(async (raw: string) => new URL(raw));
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "glm-4" }] } });
  });

  it("preserves a non-version prefix: /api/paas/v4 → /api/paas/v4/models", async () => {
    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4", apiKey: "key" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, models: ["glm-4"] });

    expect(mockAssertSafeProbeUrl).toHaveBeenCalledTimes(1);
    expect(mockAssertSafeProbeUrl.mock.calls[0]![0]).toBe(
      "https://open.bigmodel.cn/api/paas/v4/models",
    );
    expect(mockAssertSafeProbeUrl.mock.calls[0]![1]).toEqual({ allowLoopback: false });
    // The guard pins the hostname and does not touch the path, so the href it
    // returns is the URL axios must call — never a recomposed one.
    expect(mockAxiosGet.mock.calls[0]![0]).toBe(
      "https://open.bigmodel.cn/api/paas/v4/models",
    );
  });

  it("adds the default version for a bare host: api.openai.com → /v1/models", async () => {
    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "openai", baseUrl: "https://api.openai.com" });

    expect(res.status).toBe(200);
    expect(mockAssertSafeProbeUrl.mock.calls[0]![0]).toBe("https://api.openai.com/v1/models");
    expect(mockAxiosGet.mock.calls[0]![0]).toBe("https://api.openai.com/v1/models");
  });

  it("when the wizard is not active: 404 and no outbound path is touched", async () => {
    mockGetSetting.mockResolvedValue({ value: "complete" });

    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "openai", baseUrl: "https://api.openai.com" });

    expect(res.status).toBe(404);
    expect(mockAssertSafeProbeUrl).not.toHaveBeenCalled();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

// quick 261203-llm — self-hosted compose topology (Ollama on the Docker
// bridge = RFC1918): the Ollama arm only accepts private targets when the
// operator sets LLM_PROBE_ALLOW_PRIVATE. Default stays strict.
describe("POST /api/system/probe-llm — Ollama private-target opt-in", () => {
  const envWith = (allowPrivate: boolean) => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    OLLAMA_BASE_URL: "http://ollama:11434",
    LLM_PROBE_ALLOW_PRIVATE: allowPrivate,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSetting.mockResolvedValue({ value: "active" });
    mockAssertSafeProbeUrl.mockImplementation(async (raw: string) => new URL(raw));
  });

  it("default: passes allowPrivate=false, so RFC1918 stays blocked", async () => {
    mockGetEnv.mockReturnValue(envWith(false));

    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "ollama", baseUrl: "http://ollama:11434" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, models: ["llama3"] });
    expect(mockAssertSafeProbeUrl.mock.calls[0]![1]).toEqual({
      allowLoopback: true,
      allowPrivate: false,
    });
  });

  it("LLM_PROBE_ALLOW_PRIVATE=true: passes allowPrivate=true", async () => {
    mockGetEnv.mockReturnValue(envWith(true));

    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "ollama", baseUrl: "http://ollama:11434" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, models: ["llama3"] });
    expect(mockAssertSafeProbeUrl.mock.calls[0]![1]).toEqual({
      allowLoopback: true,
      allowPrivate: true,
    });
  });

  it("flag on but a DIFFERENT private host: scoped off (arbitrary RFC1918 stays blocked)", async () => {
    mockGetEnv.mockReturnValue(envWith(true));

    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "ollama", baseUrl: "http://10.0.0.5:11434" });

    expect(res.status).toBe(200);
    expect(mockAssertSafeProbeUrl.mock.calls[0]![1]).toEqual({
      allowLoopback: false,
      allowPrivate: false,
    });
  });

  it("arbitrary loopback target: rejected (no port scan of the server's loopback)", async () => {
    mockGetEnv.mockReturnValue(envWith(true));

    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "ollama", baseUrl: "http://127.0.0.1:6379" });

    expect(res.status).toBe(200);
    expect(mockAssertSafeProbeUrl.mock.calls[0]![1]).toEqual({
      allowLoopback: false,
      allowPrivate: false,
    });
  });

  it("localhost:11434 default: loopback stays open without the flag", async () => {
    mockGetEnv.mockReturnValue(envWith(false));

    const res = await request(app)
      .post("/api/system/probe-llm")
      .send({ provider: "ollama", baseUrl: "http://localhost:11434" });

    expect(res.status).toBe(200);
    expect(mockAssertSafeProbeUrl.mock.calls[0]![1]).toEqual({
      allowLoopback: true,
      allowPrivate: false,
    });
  });
});

// Phase 282 (CR-01/WR-01): the restart poll needs a per-process identity so a
// 200 from the old process still draining its shutdown (or an untouched older
// replica) cannot be mistaken for "back".
describe("GET /api/system/is-initialized — per-boot marker (CR-01/WR-01)", () => {
  it("carries a stable non-empty bootId and startedAt alongside the wizard state", async () => {
    const prismaMock = (await import("../utils/prisma")).default as unknown as {
      role: { findFirst: jest.Mock };
      userRole: { count: jest.Mock };
    };
    prismaMock.role.findFirst.mockResolvedValue({ id: "admin-role" });
    prismaMock.userRole.count.mockResolvedValue(1);
    mockGetSetting.mockResolvedValue({ value: "completed" });

    const first = await request(app).get("/api/system/is-initialized");
    const second = await request(app).get("/api/system/is-initialized");

    expect(first.status).toBe(200);
    expect(first.body.initialized).toBe(true);
    expect(first.body.setupWizardMode).toBe("completed");
    expect(typeof first.body.bootId).toBe("string");
    expect(first.body.bootId.length).toBeGreaterThan(0);
    expect(second.body.bootId).toBe(first.body.bootId);
    expect(typeof first.body.startedAt).toBe("number");
    expect(Number.isFinite(first.body.startedAt)).toBe(true);
    expect(first.body.startedAt).toBeGreaterThan(0);
    expect(second.body.startedAt).toBe(first.body.startedAt);
  });
});

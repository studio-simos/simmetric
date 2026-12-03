// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 223 (VDB-01 / SC-2) — the vector DB connection-test arms:
 * 1. `probeMilvusConnection` (vectorDbProbeService) — SSRF-guarded SDK
 *    checkHealth with a REAL sanitized error (mai fail-silent, mai token).
 * 2. `POST /api/system/settings/vector-db-test` (settings route, mail-test
 *    idiom) — requireAdmin + test-before-save; other providers get the
 *    structured 400 (never a fake-green; no provider-name echo — IN-01).
 * 3. `GET /api/system/settings/vector-db-config` milvus arm — the URL
 *    resolution order (settings value > env VECTOR_DB_URL > MILVUS_URL,
 *    pgvector-D-02 byte-parallel).
 */

const probeHarness = {
  connectReject: null as Error | null,
  healthy: true,
  healthReasons: [] as string[],
  configs: [] as Array<Record<string, unknown>>,
};

jest.doMock("@zilliz/milvus2-sdk-node", () => ({
  MilvusClient: jest.fn().mockImplementation((config: Record<string, unknown>) => {
    probeHarness.configs.push(config);
    return {
      connectPromise: probeHarness.connectReject
        ? Promise.reject(probeHarness.connectReject)
        : Promise.resolve(),
      checkHealth: jest.fn().mockImplementation(() => ({
        isHealthy: probeHarness.healthy,
        reasons: probeHarness.healthReasons,
      })),
      closeConnection: jest.fn().mockResolvedValue(undefined),
    };
  }),
  ErrorCode: { SUCCESS: "Success" },
  LoadState: { LoadStateLoaded: "LoadStateLoaded" },
}));

const guardOptsSeen: Array<{ allowLoopback: boolean; allowPrivate?: boolean }> = [];

jest.doMock("../utils/ssrfGuard", () => ({
  __esModule: true,
  // Faithful-ish stand-in: parse + protocol allowlist (the REAL guard's
  // semantics are pinned by ssrfGuard's own suite; the probe pins CONTRACT:
  // the helper calls it and refuses on its failures). The opts are RECORDED —
  // the strict-default vs settings-loose postures are contract (F6-A).
  assertSafeProbeUrl: (raw: string, opts: { allowLoopback: boolean; allowPrivate?: boolean }) => {
    guardOptsSeen.push({ ...opts });
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("Invalid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Only http/https protocols are allowed");
    }
    return Promise.resolve(parsed);
  },
}));

jest.doMock("../utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

/** Isolated import helper (resetModules + fresh doMocks per block). */
async function importFresh() {
  jest.resetModules();
  probeHarness.connectReject = null;
  probeHarness.healthy = true;
  probeHarness.healthReasons = [];
  probeHarness.configs = [];
  guardOptsSeen.length = 0;
  const { probeMilvusConnection } = await import("../services/vectorDbProbeService");
  return { probeMilvusConnection };
}

describe("probeMilvusConnection (VDB-01/SC-2 — explicit checkHealth)", () => {
  it("url missing → {ok:false} with the fixed arm message (non-blocking)", async () => {
    const { probeMilvusConnection } = await importFresh();
    expect(await probeMilvusConnection(undefined)).toEqual({
      ok: false,
      error: "url is required for milvus probe",
    });
  });

  it("SSRF guard refusal surfaces with the guard's fixed message (no input echo)", async () => {
    const { probeMilvusConnection } = await importFresh();
    const res = await probeMilvusConnection("gopher://evil:19530", "token-secret-1");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("protocol");
    expect(res.error).not.toContain("token-secret-1");
  });

  it("reachable instance → {ok:true}; client constructed on the candidate url WITHOUT trace", async () => {
    const { probeMilvusConnection } = await importFresh();
    const res = await probeMilvusConnection("http://milvus:19530", "user:milvus");
    expect(res).toEqual({ ok: true });
    const config = probeHarness.configs[0]!;
    expect(config.address).toBe("http://milvus:19530");
    expect(config.token).toBe("user:milvus");
    expect("trace" in config).toBe(false);
    expect("telemetry" in config).toBe(false);
    expect(config.timeout).toBe(5000);
  });

  it("unreachable → {ok:false} with the REAL cause; the token never appears in the message", async () => {
    const { probeMilvusConnection } = await importFresh();
    probeHarness.connectReject = new Error("14 UNAVAILABLE: connect ECONNREFUSED");
    const res = await probeMilvusConnection("http://milvus:19530", "user:secret-token-value");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("ECONNREFUSED");
    expect(res.error).not.toContain("secret-token-value");
  });

  it("unhealthy → {ok:false} carrying the server's reasons (mai fail-silent)", async () => {
    const { probeMilvusConnection } = await importFresh();
    probeHarness.healthy = false;
    probeHarness.healthReasons = ["proxy unhealthy"];
    const res = await probeMilvusConnection("http://milvus:19530");
    expect(res).toEqual({ ok: false, error: "Milvus reports unhealthy: proxy unhealthy" });
  });

  it("F6-A: the helper's DEFAULT guard posture is STRICT (wizard arm — allowLoopback:false, no allowPrivate)", async () => {
    const { probeMilvusConnection } = await importFresh();
    await probeMilvusConnection("http://milvus:19530");
    expect(guardOptsSeen).toEqual([{ allowLoopback: false }]); // no allowPrivate key — strict by default
  });

  it("F6-A: the SETTING posture opts IN (allowLoopback+allowPrivate) — the admin's own local/LAN topology", async () => {
    const { probeMilvusConnection } = await importFresh();
    const res = await probeMilvusConnection("http://127.0.0.1:19530", "user:pw", {
      allowLoopback: true,
      allowPrivate: true,
    });
    expect(res).toEqual({ ok: true });
    expect(guardOptsSeen).toEqual([{ allowLoopback: true, allowPrivate: true }]);
  });
});

/* ---------------------------------------------------------------------- */
/* Settings route arms (mail-test idioma) — isolated harness               */
/* ---------------------------------------------------------------------- */

const settingsHarness = {
  requireAdminDeny: false,
  settingsRows: {} as Record<string, string>,
};

jest.doMock("../utils/prisma", () => ({
  __esModule: true,
  default: { systemConfig: { findMany: jest.fn() } },
}));

jest.doMock("../middleware/auth", () => ({
  __esModule: true,
  authMiddleware: (req: { userId?: string; organizationId?: string }, _res: unknown, next: () => void) => {
    req.userId = "admin-001";
    req.organizationId = "org-default";
    next();
  },
}));

jest.doMock("../middleware/tenantContext", () => ({
  __esModule: true,
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.doMock("../middleware/rbac", () => ({
  __esModule: true,
  requireAdmin: (req: unknown, res: { status(n: number): { json(o: unknown): void }; json(o: unknown): void }, next: () => void) => {
    if (settingsHarness.requireAdminDeny) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    void req;
    next();
  },
}));

jest.doMock("../services/systemConfigService", () => ({
  __esModule: true,
  getAllSettings: jest.fn().mockResolvedValue([]),
  // getSetting resolves from the seeded rows map (DB > ENV > default is the
  // real chain; the route's milvus arm reads the SETTING tier only).
  getSetting: jest.fn().mockImplementation((key: string) =>
    Promise.resolve({ value: settingsHarness.settingsRows[key] ?? null }),
  ),
  updateSettings: jest.fn().mockResolvedValue({ updated: [], rejected: [] }),
}));

jest.doMock("../services/encryptionService", () => ({
  __esModule: true,
  decrypt: jest.fn((v: unknown) => v),
}));

jest.doMock("../services/mailService", () => ({
  __esModule: true,
  sendTestEmail: jest.fn(),
}));

jest.doMock("../services/providerService", () => ({
  __esModule: true,
  resolveOllamaUrl: jest.fn(),
}));

const milvusProbeMock = jest.fn();
const loadSettingsRouter = async () => {
  jest.resetModules();
  jest.doMock("../services/vectorDbProbeService", () => ({
    __esModule: true,
    probeMilvusConnection: (...args: unknown[]) => milvusProbeMock(...args),
  }));
  jest.doMock("@simmetric-chat/shared", () => {
    const actual = jest.requireActual("@simmetric-chat/shared");
    return actual; // real schemas (the enum widen is real)
  });
  const router = (await import("../routes/settings")).default;
  const express = (await import("express")).default;
  jest.doMock("express", () => jest.requireActual("express"));
  return { router, express };
};

describe("POST /api/system/settings/vector-db-test (D-10 — test-before-save)", () => {
  beforeEach(() => {
    settingsHarness.requireAdminDeny = false;
    settingsHarness.settingsRows = {};
    milvusProbeMock.mockReset();
  });

  it("403 without requireAdmin (mail-test gate parity)", async () => {
    const { router, express } = await loadSettingsRouter();
    const request = (await import("supertest")).default;
    settingsHarness.requireAdminDeny = true;
    const app = express();
    app.use(express.json());
    app.use("/api/system/settings", router);
    const res = await request(app).post("/api/system/settings/vector-db-test").send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
  });

  it("malformed body → 400 structured (mail-test idiom)", async () => {
    const { router, express } = await loadSettingsRouter();
    const request = (await import("supertest")).default;
    const app = express();
    app.use(express.json());
    app.use("/api/system/settings", router);
    const res = await request(app)
      .post("/api/system/settings/vector-db-test")
      .send({ provider: 42 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
  });

  it("non-milvus provider → 400 honest + NO provider-name echo (IN-01)", async () => {
    const { router, express } = await loadSettingsRouter();
    const request = (await import("supertest")).default;
    const app = express();
    app.use(express.json());
    app.use("/api/system/settings", router);
    const res = await request(app)
      .post("/api/system/settings/vector-db-test")
      .send({ provider: "qdrant", url: "http://q:6333" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Connection test not supported for this provider");
    expect(JSON.stringify(res.body)).not.toContain("qdrant");
    expect(milvusProbeMock).not.toHaveBeenCalled(); // never a fake-green
  });

  it("milvus → helper with the PENDING form values (test-before-save); verdict surfaced verbatim", async () => {
    const { router, express } = await loadSettingsRouter();
    const request = (await import("supertest")).default;
    const app = express();
    app.use(express.json());
    app.use("/api/system/settings", router);

    milvusProbeMock.mockResolvedValue({ ok: true });
    const ok = await request(app)
      .post("/api/system/settings/vector-db-test")
      .send({ provider: "milvus", url: "http://candidate:19530", apiKey: "user:pw" });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true });
    // F6-A: the settings arm opts IN for the local/LAN topology (allowLoopback + allowPrivate)
    expect(milvusProbeMock).toHaveBeenCalledWith("http://candidate:19530", "user:pw", {
      allowLoopback: true,
      allowPrivate: true,
    });

    milvusProbeMock.mockResolvedValue({ ok: false, error: "ECONNREFUSED real cause" });
    const failed = await request(app)
      .post("/api/system/settings/vector-db-test")
      .send({ provider: "milvus", url: "http://candidate:19530" });
    expect(failed.body).toEqual({ ok: false, error: "ECONNREFUSED real cause" });
  });
});

describe("GET /api/system/settings/vector-db-config — milvus URL arm (D-02)", () => {
  beforeEach(() => {
    settingsHarness.requireAdminDeny = false;
    settingsHarness.settingsRows = {};
    milvusProbeMock.mockReset();
  });

  it("milvus URL = settings VECTOR_DB_URL > env VECTOR_DB_URL > env MILVUS_URL (pgvector-D-02 byte-parallel)", async () => {
    settingsHarness.settingsRows.VECTOR_DB_PROVIDER = "milvus";
    settingsHarness.settingsRows.VECTOR_DB_API_KEY = "";

    jest.resetModules();
    jest.doMock("../services/vectorDbProbeService", () => ({
      __esModule: true,
      probeMilvusConnection: milvusProbeMock,
    }));
    jest.doMock("../utils/prisma", () => ({
      __esModule: true,
      default: { systemConfig: { findMany: jest.fn() } },
    }));
    jest.doMock("../middleware/auth", () => ({
      __esModule: true,
      authMiddleware: (_r: unknown, _res: unknown, next: () => void) => next(),
    }));
    jest.doMock("../middleware/tenantContext", () => ({
      __esModule: true,
      tenantContextMiddleware: (_r: unknown, _res: unknown, next: () => void) => next(),
    }));
    jest.doMock("../middleware/rbac", () => ({
      __esModule: true,
      requireAdmin: (_r: unknown, _res: unknown, next: () => void) => next(),
    }));
    jest.doMock("../services/systemConfigService", () => ({
      __esModule: true,
      getAllSettings: jest.fn().mockResolvedValue([]),
      getSetting: jest.fn().mockImplementation((key: string) =>
        Promise.resolve({ value: settingsHarness.settingsRows[key] ?? null }),
      ),
      updateSettings: jest.fn(),
    }));
    jest.doMock("../services/encryptionService", () => ({
      __esModule: true,
      decrypt: jest.fn((v: unknown) => v),
    }));
    jest.doMock("../services/mailService", () => ({
      __esModule: true,
      sendTestEmail: jest.fn(),
    }));
    jest.doMock("../services/providerService", () => ({
      __esModule: true,
      resolveOllamaUrl: jest.fn(),
    }));
    jest.doMock("../config/env", () => ({
      __esModule: true,
      getEnv: jest.fn(() => ({
        DATABASE_URL: "postgresql://db-url",
        VECTOR_DB_URL: "http://env-vectordb:19530",
        MILVUS_URL: "http://env-milvus:19530",
        COLLECTOR_SECRET: "test-collector-secret",
      })),
    }));

    const router = (await import("../routes/settings")).default;
    const express = jest.requireActual("express");
    const request = (await import("supertest")).default;
    const app = express();
    app.use(express.json());
    app.use("/api/system/settings", router);

    // Code review CR-01/CR-02: neither config endpoint may answer without the
    // shared collector secret (the vector-db one returns DATABASE_URL and keys,
    // the embedding one a decrypted provider key).
    const unauthorizedConfig = await request(app).get("/api/system/settings/vector-db-config");
    expect(unauthorizedConfig.status).toBe(401);
    const unauthorizedEmbedding = await request(app).get("/api/system/settings/embedding-config");
    expect(unauthorizedEmbedding.status).toBe(401);

    // env chain tier 1: env VECTOR_DB_URL (no settings value)
    const tier1 = await request(app)
      .get("/api/system/settings/vector-db-config")
      .set("X-Collector-Secret", "test-collector-secret");
    expect(tier1.body).toEqual({
      provider: "milvus",
      url: "http://env-vectordb:19530",
      apiKey: undefined,
    });

    // tier 2: settings value wins over BOTH env keys
    settingsHarness.settingsRows.VECTOR_DB_URL = "http://settings-milvus:19530";
    const tier2 = await request(app)
      .get("/api/system/settings/vector-db-config")
      .set("X-Collector-Secret", "test-collector-secret");
    expect(tier2.body.url).toBe("http://settings-milvus:19530");

    // tier 3: neither settings nor env VECTOR_DB_URL → MILVUS_URL alias
    settingsHarness.settingsRows.VECTOR_DB_URL = "";
    jest.resetModules(); // re-import fresh (registrations persist)
    jest.doMock("../config/env", () => ({
      __esModule: true,
      getEnv: jest.fn(() => ({
        DATABASE_URL: "postgresql://db-url",
        VECTOR_DB_URL: "",
        MILVUS_URL: "http://env-milvus:19530",
        COLLECTOR_SECRET: "test-collector-secret",
      })),
    }));
    const router2 = (await import("../routes/settings")).default;
    const app2 = express();
    app2.use(express.json());
    app2.use("/api/system/settings", router2);
    const tier3 = await request(app2)
      .get("/api/system/settings/vector-db-config")
      .set("X-Collector-Secret", "test-collector-secret");
    expect(tier3.body.url).toBe("http://env-milvus:19530");
  });
});
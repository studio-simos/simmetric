// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 265 plan 02 (TAURI-02, Pitfall 2 / Pitfall 12) — the API sidecar's
 * installed-layout seams:
 *
 *   1. SERVER_HOST is an optional env key: when set it reaches
 *      `app.listen(port, host, ...)`; when unset the parsed value is
 *      undefined, which preserves Docker's all-interfaces bind.
 *   2. GET /healthz is a cheap readiness probe that echoes
 *      SIM_INSTANCE_NONCE without any DB/collector/disk work.
 *
 * Source pins (the same style as bootGuards.test.ts) keep a future rewrite
 * from silently dropping either seam. DB-free and network-free.
 */

import fs from "node:fs";
import path from "node:path";
import { envSchema } from "../config/env";

const INDEX_SOURCE = fs.readFileSync(
  path.resolve(__dirname, "../index.ts"),
  "utf8",
);
const BOOT_SERVER_SOURCE = fs.readFileSync(
  path.resolve(__dirname, "../services/bootServer.ts"),
  "utf8",
);
const HEALTH_SOURCE = fs.readFileSync(
  path.resolve(__dirname, "../routes/health.ts"),
  "utf8",
);

/** A copy of process.env with SERVER_HOST removed, keeping required secrets. */
function envWithoutServerHost(): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...process.env };
  delete copy.SERVER_HOST;
  copy.JWT_SECRET =
    copy.JWT_SECRET ?? "test-jwt-secret-for-unit-tests-32ch";
  copy.COLLECTOR_SECRET =
    copy.COLLECTOR_SECRET ?? "test-collector-secret-for-unit-tests";
  return copy;
}

describe("SERVER_HOST — explicit listen host (TAURI-02)", () => {
  it("parses SERVER_HOST when set", () => {
    const parsed = envSchema.parse({
      ...envWithoutServerHost(),
      SERVER_HOST: "127.0.0.1",
    });

    expect(parsed.SERVER_HOST).toBe("127.0.0.1");
  });

  it("leaves SERVER_HOST undefined when unset (today's Docker behaviour)", () => {
    const parsed = envSchema.parse(envWithoutServerHost());

    expect(parsed.SERVER_HOST).toBeUndefined();
  });

  it("forwards the host to Express' listen call", () => {
    // Phase 31 moved the bind into services/bootServer.ts: index.ts passes
    // SERVER_HOST as the `host` dependency, and bootServer performs the only
    // listen call. Both halves of the seam are pinned so a rewrite of either
    // file cannot silently drop the host.
    expect(INDEX_SOURCE).toContain("host: env.SERVER_HOST");
    expect(BOOT_SERVER_SOURCE).toContain("server.listen(port, host, onListening)");
    expect(BOOT_SERVER_SOURCE).toContain("attachUpgradeDispatcher(server");
  });
});

describe("GET /healthz — cheap readiness probe (Pitfall 12)", () => {
  it("echoes SIM_INSTANCE_NONCE only to a loopback caller", () => {
    const start = HEALTH_SOURCE.indexOf('router.get("/healthz"');
    expect(start).toBeGreaterThan(-1);

    const nextRoute = HEALTH_SOURCE.indexOf("router.get(", start + 1);
    const block = HEALTH_SOURCE.slice(
      start,
      nextRoute === -1 ? undefined : nextRoute,
    );

    expect(block).toContain('status: "ok"');
    expect(block).toContain('service: "server"');
    expect(block).toContain("const nonce = process.env.SIM_INSTANCE_NONCE;");
    expect(block).toContain("nonce && isLoopback(req)");
    expect(block).toContain('res.set("Cache-Control", "no-store")');
    // No Prisma, no collector probe, no filesystem check in the liveness arm.
    expect(block).not.toMatch(/prisma/i);
    expect(block).not.toMatch(/checkCollectorHealth/);
    expect(block).not.toMatch(/statfsSync/);
  });

  it("keeps the full /api/health checks intact and separate", () => {
    expect(HEALTH_SOURCE).toContain('router.get("/api/health"');
    expect(HEALTH_SOURCE).toContain("SELECT 1");
    expect(HEALTH_SOURCE).toContain("checkCollectorHealth()");
  });
});

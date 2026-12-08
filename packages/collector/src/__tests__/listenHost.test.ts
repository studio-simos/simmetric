// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 265 plan 02 (TAURI-02, Pitfall 2 / D-04) — the collector sidecar's
 * installed-layout seams:
 *
 *   1. COLLECTOR_HOST is optional: when set it reaches
 *      `app.listen(port, host, ...)`; unset keeps Docker's all-interfaces bind.
 *   2. The desktop shell can stop the sidecar: SIGTERM/SIGINT call
 *      shutdownCollector, which closes the listener (5 s forced-exit cap).
 *   3. /api/health echoes SIM_INSTANCE_NONCE for the readiness handshake.
 *
 * Source pins only — index.ts starts a listener at import, so it is never
 * imported here. DB-free and network-free.
 */

import fs from "node:fs";
import path from "node:path";
import { envSchema } from "../config/env";

const INDEX_SOURCE = fs.readFileSync(
  path.resolve(__dirname, "../index.ts"),
  "utf8",
);

/** A copy of process.env with COLLECTOR_HOST removed, keeping the secret. */
function envWithoutCollectorHost(): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...process.env };
  delete copy.COLLECTOR_HOST;
  // Deterministic: the root .env may carry the compose placeholder, which the
  // schema rejects in production. This test is about COLLECTOR_HOST only.
  copy.NODE_ENV = "test";
  copy.COLLECTOR_SECRET = "test-collector-secret-for-unit-tests";
  return copy;
}

describe("COLLECTOR_HOST — explicit listen host (TAURI-02)", () => {
  it("parses COLLECTOR_HOST when set", () => {
    const parsed = envSchema.parse({
      ...envWithoutCollectorHost(),
      COLLECTOR_HOST: "127.0.0.1",
    });

    expect(parsed.COLLECTOR_HOST).toBe("127.0.0.1");
  });

  it("leaves COLLECTOR_HOST undefined when unset (today's Docker behaviour)", () => {
    const parsed = envSchema.parse(envWithoutCollectorHost());

    expect(parsed.COLLECTOR_HOST).toBeUndefined();
  });

  it("forwards the host to Express' listen call", () => {
    expect(INDEX_SOURCE).toContain("app.listen(PORT, env.COLLECTOR_HOST");
  });
});

describe("collector graceful shutdown (D-04)", () => {
  it("registers SIGTERM and SIGINT handlers", () => {
    expect(INDEX_SOURCE).toContain('process.on("SIGTERM"');
    expect(INDEX_SOURCE).toContain('process.on("SIGINT"');
    expect(INDEX_SOURCE).toContain("shutdownCollector");
  });

  it("closes the listener and bounds the wait at 5000 ms", () => {
    const start = INDEX_SOURCE.indexOf("function shutdownCollector");
    expect(start).toBeGreaterThan(-1);

    const block = INDEX_SOURCE.slice(start, start + 900);
    expect(block).toContain("server.close(");
    expect(block).toContain("5000");
    expect(block).toContain("process.exit(0)");
  });
});

describe("collector /api/health readiness nonce (Pitfall 12)", () => {
  it("echoes SIM_INSTANCE_NONCE only to a loopback caller", () => {
    expect(INDEX_SOURCE).toContain("const nonce = process.env.SIM_INSTANCE_NONCE;");
    expect(INDEX_SOURCE).toContain("if (nonce && isLoopback(req))");
    expect(INDEX_SOURCE).toContain('res.set("Cache-Control", "no-store")');
    // The opaque body on the non-loopback arm carries no token.
    expect(INDEX_SOURCE).toContain("service: \"collector\"");
  });

  it("keeps the security boot invariants verbatim", () => {
    expect(INDEX_SOURCE).toContain("cors({ origin: false })");
    expect(INDEX_SOURCE).toContain("NO application-level body parser");
  });
});

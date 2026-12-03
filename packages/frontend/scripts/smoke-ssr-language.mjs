#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * packages/frontend/scripts/smoke-ssr-language.mjs
 *
 * Phase 256 (LANG-04, D-01/D-03/D-05): prove the BUILT artifact paints the
 * effective language on the FIRST response, not after hydration.
 *
 * Three scenarios against a real production build:
 *
 * (a) stub policy { enabled: [en, fr], default: en }, no cookie →
 *     `<html lang="en"` plus the English resource, and NO Italian string;
 * (b) same stub, `Cookie: simmetric-language=fr` → `<html lang="fr"`;
 * (c) unreachable policy API → fail-open `it` with the Italian resource,
 *     and still HTTP 200 (never a 500/503).
 *
 * Every document request MUST carry `accept: text/html`, otherwise server.ts's
 * document gate does not fire and the policy is never consulted.
 *
 * Usage: node packages/frontend/scripts/smoke-ssr-language.mjs
 * Exit 0 = SMOKE_OK · Exit 1 = the built artifact failed the proof.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import process from "node:process";

const PACKAGE_ROOT = join(import.meta.dirname, "..");
const SERVER_ENTRY = join(PACKAGE_ROOT, ".output", "server", "index.mjs");

const SERVER_START_TIMEOUT_MS = 30_000;
const SERVER_STOP_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 250;
const SPAWN_ATTEMPTS = 3;
const PORT_RETRY_FLUSH_MS = 100;

/** Loopback port 1 refuses immediately: the fail-open arm. */
const UNREACHABLE_API_ORIGIN = "http://127.0.0.1:1";

/** The stub instance policy used for the default-language and override arms. */
const STUB_POLICY = { enabledLanguages: ["en", "fr"], defaultUiLanguage: "en" };

// One exit handler for the process lifetime: whichever child is current is
// killed even when an assertion throws before the `finally` teardown runs.
let currentChild = null;
process.on("exit", () => {
  try {
    currentChild?.kill("SIGKILL");
  } catch {
    // The child may already be gone; nothing left to do.
  }
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reserve an ephemeral loopback port, then release it for the child to bind. */
function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function stopServer(child) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;

  // Register before killing: the exit may land between `kill` and `once`.
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, sleep(SERVER_STOP_TIMEOUT_MS)]);
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * A local HTTP stub for the public `auth-config` endpoint. It answers only the
 * fixed policy path; everything else 404s. No external network is involved.
 */
function startStubApi() {
  return new Promise((resolve, reject) => {
    const server = createHttpServer((request, response) => {
      if ((request.url ?? "").startsWith("/api/auth/auth-config")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(STUB_POLICY));
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

/**
 * Request `/` until it answers 200. Always sends `accept: text/html` — the
 * server's document gate keys off it — and an optional Cookie header.
 */
async function pollForHtml(port, child, { cookie } = {}) {
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("SSR server exited before answering");
    }
    try {
      const headers = { accept: "text/html" };
      if (cookie) headers.cookie = cookie;
      const response = await fetch(`http://127.0.0.1:${port}/`, { headers });
      if (response.status === 200) {
        return {
          body: await response.text(),
          contentType: response.headers.get("content-type") ?? "",
        };
      }
    } catch {
      // Not listening yet — keep polling until the deadline.
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error("SSR server did not answer within 30s");
}

/**
 * Start the built server with extra env on a fresh ephemeral port, run
 * `run(child, port)`, and always stop it. An `EADDRINUSE` from the child
 * retries with a new port (up to three times).
 */
async function withBuiltServer(extraEnv, run) {
  let lastError = null;

  for (let attempt = 1; attempt <= SPAWN_ATTEMPTS; attempt += 1) {
    const port = await freeLoopbackPort();
    if (!port) throw new Error("Could not reserve an ephemeral loopback port");

    const stderrChunks = [];
    const child = spawn(process.execPath, [".output/server/index.mjs"], {
      cwd: PACKAGE_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: String(port),
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    currentChild = child;
    child.stderr.on("data", (chunk) => stderrChunks.push(String(chunk)));

    try {
      await run(child, port);
      return;
    } catch (error) {
      lastError = error;
      await stopServer(child);
      currentChild = null;
      // Let the failed child's stderr flush before the retry decision.
      await sleep(PORT_RETRY_FLUSH_MS);
      const addressInUse = /EADDRINUSE|address already in use/i.test(stderrChunks.join(""));
      if (attempt < SPAWN_ATTEMPTS && addressInUse) {
        console.warn(`↻ port ${port} was in use; retrying (${attempt}/${SPAWN_ATTEMPTS})`);
        continue;
      }
      throw error;
    } finally {
      if (currentChild) {
        await stopServer(currentChild);
        currentChild = null;
      }
    }
  }

  throw lastError ?? new Error("SSR server did not start");
}

function assertContains(body, needle, label) {
  if (!body.includes(needle)) {
    throw new Error(`${label}: SSR HTML lacks ${JSON.stringify(needle)}`);
  }
}

function assertAbsent(body, needle, label) {
  if (body.includes(needle)) {
    throw new Error(`${label}: SSR HTML unexpectedly contains ${JSON.stringify(needle)}`);
  }
}

function assertHtmlContentType({ contentType }, label) {
  if (!contentType.toLowerCase().startsWith("text/html")) {
    throw new Error(`${label}: content-type is not text/html (got "${contentType}")`);
  }
}

async function main() {
  if (!existsSync(SERVER_ENTRY)) {
    throw new Error(
      "Build first: `pnpm --filter @simmetric-chat/frontend build` (missing .output/server/index.mjs)",
    );
  }

  const stub = await startStubApi();
  try {
    await withBuiltServer({ SSR_API_ORIGIN: stub.origin }, async (child, port) => {
      // (a) instance default `en`, no cookie: first paint is English.
      const english = await pollForHtml(port, child);
      assertHtmlContentType(english, "default instance language");
      assertContains(english.body, '<html lang="en"', "default instance language");
      assertContains(english.body, 'aria-label="Loading…"', "default instance language");
      assertAbsent(english.body, "Caricamento…", "default instance language");

      // Metadata (256-02): `head()` is not React, so it must read the request
      // language through the ALS seam, not the singleton `it`. With this stub
      // the English bundle wins; a `head()` evaluated outside the request scope
      // would render the Italian title and fail here.
      assertContains(english.body, "Your AI assistant", "default instance language title");
      assertAbsent(english.body, "Il tuo assistente AI", "default instance language title");

      // (b) a valid enabled override in the cookie wins on the first paint.
      const french = await pollForHtml(port, child, { cookie: "simmetric-language=fr" });
      assertHtmlContentType(french, "cookie override");
      assertContains(french.body, '<html lang="fr"', "cookie override");
    });
  } finally {
    await new Promise((resolve) => stub.server.close(resolve));
  }

  // (c) API unreachable: fail-open to all 8 with `it`, still a painted page.
  await withBuiltServer({ SSR_API_ORIGIN: UNREACHABLE_API_ORIGIN }, async (child, port) => {
    const italian = await pollForHtml(port, child);
    assertHtmlContentType(italian, "fail-open language");
    assertContains(italian.body, '<html lang="it"', "fail-open language");
    assertContains(italian.body, "Caricamento…", "fail-open language");
  });

  console.log("SMOKE_OK");
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`✗ smoke:ssr-language: ${reason}`);
  // Never `process.exit` here: the `finally` teardown must unwind first.
  process.exitCode = 1;
}

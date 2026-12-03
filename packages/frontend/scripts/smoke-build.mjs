#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * packages/frontend/scripts/smoke-build.mjs
 *
 * Phase 240 SHARED-03 / D-05: prove the BUILT artifact, not the configuration.
 *
 * A green build is not evidence: Vite can stub `node:fs` for the browser and
 * still emit a bundle, and an externalized CJS barrel can pass the build and
 * fail the first SSR request. This script closes both gaps:
 *
 * 1. Build once if `.output/server/index.mjs` is absent (CI already ran
 *    `pnpm build`; the script must not build a second time).
 * 2. Scan `.output/public` only — `node:fs`/`loadRootEnv` are legitimate in
 *    `.output/server`, which is where the env loader belongs.
 * 3. Start the built Nitro server on an ephemeral loopback port (never 3000,
 *    which Express owns) and request `/`.
 * 4. Assert HTTP 200 `text/html`, the translated loading string, the absence
 *    of the raw i18n key, and a hashed client asset.
 * 5. Tear the child down in every path (SIGTERM, then SIGKILL).
 *
 * The ONE implementation: the package script and CI both run this file; the
 * workflow carries no shell logic of its own.
 *
 * Usage: node packages/frontend/scripts/smoke-build.mjs
 * Exit 0 = SMOKE_OK · Exit 1 = the built artifact failed the proof.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";

const PACKAGE_ROOT = join(import.meta.dirname, "..");
const CLIENT_DIR = join(PACKAGE_ROOT, ".output", "public");
const SERVER_ENTRY = join(PACKAGE_ROOT, ".output", "server", "index.mjs");

/** Server-only markers that must never appear in the client output. */
const SERVER_MARKERS = [
  "node:fs",
  "node:fs/promises",
  "loadRootEnv",
  "loadEnv",
  "pnpm-workspace.yaml",
];

/** Only emitted client artifacts can carry a bundle. */
const SCANNED_EXTENSION = /\.(js|mjs|html)$/;

const SERVER_START_TIMEOUT_MS = 30_000;
const SERVER_STOP_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 250;
const SPAWN_ATTEMPTS = 3;
const PORT_RETRY_FLUSH_MS = 100;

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

function walkFiles(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, files);
    else if (entry.isFile() && SCANNED_EXTENSION.test(entry.name)) files.push(full);
  }
  return files;
}

/** Every `{file, marker}` server-only marker found in the client output. */
function findServerOnlyMarkers(clientDir = CLIENT_DIR) {
  const offenders = [];
  for (const file of walkFiles(clientDir)) {
    const text = readFileSync(file, "utf8");
    for (const marker of SERVER_MARKERS) {
      if (text.includes(marker)) offenders.push({ file, marker });
    }
  }
  return offenders;
}

/** Reserve an ephemeral loopback port, then release it for the child to bind. */
function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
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

async function pollForHtml(port, child) {
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("SSR server exited before answering");
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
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

function assertBuiltHtml({ body, contentType }) {
  if (!contentType.toLowerCase().startsWith("text/html")) {
    throw new Error(`SSR response content-type is not text/html (got "${contentType}")`);
  }
  if (!body.includes('aria-label="Caricamento…"')) {
    throw new Error("SSR HTML lacks the translated loading string");
  }
  if (body.includes("common.loading")) {
    throw new Error("SSR HTML renders the raw i18n key");
  }
  if (!/\/assets\/[A-Za-z0-9_-]+\.js/.test(body)) {
    throw new Error("SSR HTML lacks a hashed asset reference");
  }
}

/**
 * A1 / MC-9: the emitted manifest must be in Nitro's asset map, not merely on
 * disk. A file present in `.output/public` but absent from the asset map 404s,
 * so this asserts the HTTP response and its declared start URL.
 */
async function assertBuiltManifest(port) {
  const response = await fetch(`http://127.0.0.1:${port}/manifest.webmanifest`);
  if (response.status !== 200) {
    throw new Error(`manifest.webmanifest is not HTTP 200 (got ${response.status})`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/manifest+json")) {
    throw new Error(
      `manifest.webmanifest content-type is not application/manifest+json (got "${contentType}")`,
    );
  }
  const manifest = await response.json();
  if (manifest.start_url !== "/") {
    throw new Error(
      `manifest.webmanifest start_url is not "/" (got "${String(manifest.start_url)}")`,
    );
  }
}

/**
 * UI-04 / D-18: the E2E widget host page must be SERVED from `.output/public`,
 * not merely present on disk. A status-only check is vacuous here — `vite
 * preview` answers every unknown path with 200 and the SSR document — so this
 * asserts the static file's own bytes and the absence of the SSR shell marker.
 * Without the file, the widget-embed suite would lose its only real
 * same-origin host document (a route/setContent fixture is blocked by Chromium
 * Private Network Access), so the failure must be loud.
 */
async function assertBuiltWidgetHost(port) {
  const file = join(CLIENT_DIR, "e2e-widget-host.html");
  if (!existsSync(file)) {
    throw new Error(
      `e2e-widget-host.html is missing from ${CLIENT_DIR} — run \`pnpm --filter @simmetric-chat/frontend build\` so public/** is copied verbatim`,
    );
  }

  const response = await fetch(`http://127.0.0.1:${port}/e2e-widget-host.html`);
  if (response.status !== 200) {
    throw new Error(`e2e-widget-host.html is not HTTP 200 (got ${response.status})`);
  }

  const body = await response.text();
  const markers = [
    "E2E Widget Host",
    'container.id = "simmetric-widget"',
    "localhost:3211/widget/",
    'setAttribute("data-locale", "en")',
    '<html lang="en"',
  ];
  const missing = markers.filter((marker) => !body.includes(marker));
  if (missing.length > 0) {
    throw new Error(
      `e2e-widget-host.html body lacks the host markers (${missing.join(", ")}) — ` +
        "the SSR catch-all answered instead of the static file; " +
        "run `pnpm --filter @simmetric-chat/frontend build`",
    );
  }

  if (body.includes('<html lang="it"')) {
    throw new Error(
      'e2e-widget-host.html served the SSR shell (<html lang="it") instead of the static host page — ' +
        "run `pnpm --filter @simmetric-chat/frontend build`",
    );
  }
}

/**
 * Start the built server on a fresh ephemeral port, run `run(child, port)`,
 * and always stop it. The probe-to-bind window is a TOCTOU race, so an
 * `EADDRINUSE` from the child retries with a new port (up to three times).
 */
async function withBuiltServer(run) {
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
        // Phase 256 (LANG-04, D-05): pin the SSR language-policy origin to an
        // unreachable loopback so this smoke ALWAYS exercises the fail-open
        // path (all 8 languages, `it`) and never depends on a dev API
        // happening to be up. `127.0.0.1:1` is a closed port by construction.
        SSR_API_ORIGIN: "http://127.0.0.1:1",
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

async function main() {
  if (!existsSync(SERVER_ENTRY)) {
    execFileSync("pnpm", ["run", "build"], { cwd: PACKAGE_ROOT, stdio: "inherit" });
  }

  const offenders = findServerOnlyMarkers();
  if (offenders.length > 0) {
    const report = offenders.map(({ file, marker }) => `  ${file}: ${marker}`).join("\n");
    throw new Error(`Client bundle contains server-only markers:\n${report}`);
  }

  await withBuiltServer(async (child, port) => {
    assertBuiltHtml(await pollForHtml(port, child));
    await assertBuiltWidgetHost(port);
    await assertBuiltManifest(port);
  });

  console.log("SMOKE_OK");
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`✗ smoke:build: ${reason}`);
  // Never `process.exit` here: the `finally` teardown must unwind first.
  process.exitCode = 1;
}

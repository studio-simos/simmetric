#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * scripts/smoke-ssr.mjs
 *
 * Phase 242 SSR-07: prove the PRODUCTION artifact the way an operator uses it.
 *
 * A green `docker build` and a green `docker compose config` are not evidence
 * that a browser receives SSR HTML, that the hashed asset carries exactly one
 * immutable cache header, or that a chat POST-SSE stream survives the proxy.
 * This script walks the real deployment through nginx and asserts each arm:
 *
 *   1. `GET /`                      SSR document (not a static shell)
 *   1b. `GET /chats/<deep link>`    Nitro renders an unknown client route
 *   2. `GET /assets/<hashed>.js`    ONE immutable Cache-Control + nosniff
 *   3. `GET /healthz`               liveness JSON, no render (D-13)
 *   4. `GET /manifest.webmanifest`  PWA manifest, start_url on the base
 *   5. `GET /sw.js`                 generated shell service worker (D-07)
 *   6. `POST /api/workspaces/<id>/chat/stream`  opt-in chat SSE (D-14)
 *
 * The chat arm is opt-in: it needs `SMOKE_TOKEN` and `SMOKE_WORKSPACE_ID` in
 * the environment. Both are validated at ARGUMENT-PARSE time, before any arm
 * issues a request, so `--chat` without credentials fails naming the missing
 * variable instead of hitting the network first. The arm accepts either
 * `event: done` or `event: error` as the terminal event: an install with no
 * LLM provider terminates with `error`, and that is a working stream, not a
 * failed one (RESEARCH A5). A read deadline bounds the stream.
 *
 * The script never spawns or tears down a server: it targets `--base-url`.
 * It uses only Node built-ins and the global `fetch`; it never prints,
 * persists or logs the token.
 *
 * Usage: node scripts/smoke-ssr.mjs --base-url <url> [--chat]
 * Exit 0 = SMOKE_SSR_OK · Exit 1 = the production artifact failed the proof.
 */

import process from "node:process";

/** Stream reads may not hang forever (T-242-17 / Pitfall 7). */
const CHAT_READ_DEADLINE_MS = 60_000;

/** Either terminal event ends a working chat stream (RESEARCH A5). */
const CHAT_TERMINAL_EVENTS = ["event: done", "event: error"];

/** The SSR head references a content-hashed client bundle. */
const ASSET_REFERENCE = /\/assets\/[A-Za-z0-9_-]+\.js/;

/** Nitro emits exactly this single header for `/assets/**` (MC-1). */
const EXPECTED_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** The generated shell service worker must never be cached (D-07). */
const EXPECTED_SW_CACHE_CONTROL = "no-cache, no-store, must-revalidate";

/** The translated loading string the SSR shell renders. */
const LOADING_STRING = 'aria-label="Caricamento…"';

/** The raw i18n key that must never leak into rendered HTML. */
const RAW_I18N_KEY = "common.loading";

const USAGE = "Usage: node scripts/smoke-ssr.mjs --base-url <url> [--chat]";

/** Throws a usage error whose text the top-level handler prefixes. */
function usageError(message) {
  throw new Error(message);
}

/** Parses and validates arguments WITHOUT issuing any request. */
function parseArgs(argv) {
  const options = { baseUrl: null, chat: false };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--chat") {
      options.chat = true;
      continue;
    }
    if (arg === "--base-url") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        usageError(`missing value for --base-url. ${USAGE}`);
      }
      options.baseUrl = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--base-url=")) {
      options.baseUrl = arg.slice("--base-url=".length);
      continue;
    }
    usageError(`unknown argument "${arg}". ${USAGE}`);
  }

  if (!options.baseUrl) {
    usageError(`--base-url is required (for example --base-url http://127.0.0.1:18080). ${USAGE}`);
  }

  let parsed;
  try {
    parsed = new URL(options.baseUrl);
  } catch {
    usageError(`--base-url is not a valid URL: "${options.baseUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    usageError(`--base-url must be an http(s) URL: "${options.baseUrl}"`);
  }

  options.baseUrl = options.baseUrl.replace(/\/+$/, "");
  options.origin = parsed.origin;
  options.basePath = parsed.pathname.replace(/\/+$/, "");
  return options;
}

/**
 * Validates the chat credentials during argument parsing, BEFORE any arm
 * issues a request. Keeping this out of arm 6 is load-bearing: the loud
 * failure points `--base-url` at an unreachable host, and if the check lived
 * inside the arm, arm 1 would throw a connection error first and the message
 * would not name `SMOKE_TOKEN`.
 */
function resolveChatCredentials(options) {
  if (!options.chat) return null;

  const token = process.env.SMOKE_TOKEN;
  const workspaceId = process.env.SMOKE_WORKSPACE_ID;
  const missing = [];
  if (!token) missing.push("SMOKE_TOKEN");
  if (!workspaceId) missing.push("SMOKE_WORKSPACE_ID");

  if (missing.length > 0) {
    usageError(`--chat requires ${missing.join(" and ")} to be set in the environment`);
  }
  return { token, workspaceId };
}

/** Joins the base with a root-relative path. */
function urlFor(options, path) {
  return `${options.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * The asset reference extracted from `/` may already carry the deployment
 * base (Vite prefixes it). Resolve it against the origin in that case so the
 * request does not double the base path.
 */
function resolveAssetUrl(options, assetPath) {
  if (options.basePath && assetPath.startsWith(`${options.basePath}/`)) {
    return `${options.origin}${assetPath}`;
  }
  return `${options.baseUrl}${assetPath}`;
}

/** The base-joined start_url the generated manifest must declare. */
function expectedStartUrl(options) {
  return options.basePath === "" ? "/" : `${options.basePath}/`;
}

function assertStatus(response, expected, label) {
  if (response.status !== expected) {
    throw new Error(`${label} expected HTTP ${expected}, got ${response.status}`);
  }
}

function assertContentType(response, prefix, label) {
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith(prefix)) {
    throw new Error(`${label} expected content-type "${prefix}", got "${contentType}"`);
  }
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    from = at + needle.length;
  }
}

/** Arm 1: `GET /` must be SSR HTML, not a static shell. */
async function armSsrDocument(options) {
  const response = await fetch(urlFor(options, "/"));
  const body = await response.text();

  assertStatus(response, 200, "GET /");
  assertContentType(response, "text/html", "GET /");
  if (!body.includes(LOADING_STRING)) {
    throw new Error(`GET / SSR HTML lacks ${LOADING_STRING}`);
  }
  if (body.includes(RAW_I18N_KEY)) {
    throw new Error(`GET / SSR HTML renders the raw i18n key "${RAW_I18N_KEY}"`);
  }

  const match = body.match(ASSET_REFERENCE);
  if (!match) {
    throw new Error("GET / SSR HTML lacks a hashed /assets/<name>-<hash>.js reference");
  }
  return match[0];
}

/**
 * Arm 1b: a reloaded deep link is rendered by Nitro. A 404 or a stale static
 * shell here would mean the SPA fallback was re-introduced.
 */
async function armDeepLink(options) {
  const response = await fetch(urlFor(options, "/chats/smoke-deep-link"));
  const body = await response.text();

  assertStatus(response, 200, "GET /chats/smoke-deep-link");
  assertContentType(response, "text/html", "GET /chats/smoke-deep-link");
  if (!body.includes(LOADING_STRING)) {
    throw new Error(`GET /chats/smoke-deep-link is not SSR HTML (lacks ${LOADING_STRING})`);
  }
}

/**
 * Arm 2: the referenced hashed asset is reachable through nginx and carries
 * exactly ONE immutable Cache-Control (MC-1) plus nosniff.
 */
async function armHashedAsset(options, assetPath) {
  const url = resolveAssetUrl(options, assetPath);
  const response = await fetch(url);
  await response.arrayBuffer();

  assertStatus(response, 200, `GET ${assetPath}`);

  const cacheControl = response.headers.get("cache-control") ?? "";
  if (cacheControl !== EXPECTED_ASSET_CACHE_CONTROL) {
    throw new Error(
      `GET ${assetPath} expected exactly one cache-control "${EXPECTED_ASSET_CACHE_CONTROL}", got "${cacheControl}"`,
    );
  }
  if (countOccurrences(cacheControl, "max-age=31536000") !== 1) {
    throw new Error(`GET ${assetPath} cache-control contains more than one immutable directive: "${cacheControl}"`);
  }

  const nosniff = (response.headers.get("x-content-type-options") ?? "").toLowerCase();
  if (nosniff !== "nosniff") {
    throw new Error(`GET ${assetPath} expected x-content-type-options: nosniff, got "${nosniff}"`);
  }
}

/** Arm 3: `/healthz` is liveness JSON with no render (D-13). */
async function armHealthz(options) {
  const response = await fetch(urlFor(options, "/healthz"));
  const body = await response.text();

  assertStatus(response, 200, "GET /healthz");
  assertContentType(response, "application/json", "GET /healthz");
  if (body !== '{"status":"ok"}') {
    throw new Error(`GET /healthz expected body {"status":"ok"}, got ${JSON.stringify(body)}`);
  }
  const cacheControl = (response.headers.get("cache-control") ?? "").toLowerCase();
  if (cacheControl !== "no-store") {
    throw new Error(`GET /healthz expected cache-control: no-store, got "${cacheControl}"`);
  }
  if (body.includes("<html")) {
    throw new Error("GET /healthz returned an HTML document instead of liveness JSON");
  }
}

/** Arm 4: the generated manifest is served with a base-matching start_url. */
async function armManifest(options) {
  const response = await fetch(urlFor(options, "/manifest.webmanifest"));
  assertStatus(response, 200, "GET /manifest.webmanifest");
  assertContentType(response, "application/manifest+json", "GET /manifest.webmanifest");

  let manifest;
  try {
    manifest = await response.json();
  } catch {
    throw new Error("GET /manifest.webmanifest is not valid JSON");
  }

  const expected = expectedStartUrl(options);
  if (manifest.start_url !== expected) {
    throw new Error(
      `GET /manifest.webmanifest start_url expected "${expected}", got ${JSON.stringify(manifest.start_url)}`,
    );
  }
}

/**
 * Arm 5: the generated shell service worker is JavaScript and never cached
 * (D-07). The build now emits it (packages/frontend/vite/shell-worker.ts), so
 * the same 200 / not-HTML / no-store assertions still hold.
 */
async function armServiceWorker(options) {
  const response = await fetch(urlFor(options, "/sw.js"));
  const body = await response.text();

  assertStatus(response, 200, "GET /sw.js");
  if (body.includes("<html")) {
    throw new Error(
      "GET /sw.js returned an HTML document instead of the generated shell service worker",
    );
  }
  const cacheControl = (response.headers.get("cache-control") ?? "").toLowerCase();
  if (!cacheControl.includes(EXPECTED_SW_CACHE_CONTROL)) {
    throw new Error(
      `GET /sw.js expected cache-control containing "${EXPECTED_SW_CACHE_CONTROL}", got "${cacheControl}"`,
    );
  }
}

/**
 * Arm 6 (opt-in): a real chat POST-SSE stream reaches a terminal event. The
 * route is `POST /api/workspaces/:workspaceId/chat/stream` behind
 * `requireWorkspaceWriteAccess()` (MC-2); the smoke adds no bypass.
 */
async function armChatStream(options, credentials) {
  const label = "POST /api/workspaces/<workspaceId>/chat/stream";
  const url = `${options.baseUrl}/api/workspaces/${encodeURIComponent(credentials.workspaceId)}/chat/stream`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHAT_READ_DEADLINE_MS);
  let accumulated = "";

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${credentials.token}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ message: "ping" }),
      signal: controller.signal,
    });

    assertStatus(response, 200, label);
    assertContentType(response, "text/event-stream", label);

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error(`${label} returned no readable body`);
    }

    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      accumulated += decoder.decode(value, { stream: true });
      if (CHAT_TERMINAL_EVENTS.some((event) => accumulated.includes(event))) {
        return accumulated;
      }
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        `${label} hit the ${CHAT_READ_DEADLINE_MS / 1000}s read deadline without a terminal event ` +
          `(accepted: ${CHAT_TERMINAL_EVENTS.join(" or ")}); observed ${accumulated.length} bytes`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  throw new Error(
    `${label} stream ended without a terminal event ` +
      `(accepted: ${CHAT_TERMINAL_EVENTS.join(" or ")}); observed ${accumulated.length} bytes: ` +
      JSON.stringify(accumulated.slice(0, 200)),
  );
}

/** Runs one arm and prints its single ✓ line. */
async function runArm(name, arm) {
  const result = await arm();
  console.log(`✓ ${name}`);
  return result;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // Credential gate at parse time: no request has been issued yet.
  const credentials = resolveChatCredentials(options);

  console.log(`smoke:ssr base-url=${options.baseUrl}${options.chat ? " (chat arm enabled)" : ""}`);

  const assetPath = await runArm("GET / (SSR document)", () => armSsrDocument(options));
  await runArm("GET /chats/smoke-deep-link (SSR deep link)", () => armDeepLink(options));
  await runArm(`GET ${assetPath} (hashed asset, single immutable cache-control)`, () =>
    armHashedAsset(options, assetPath),
  );
  await runArm("GET /healthz (liveness JSON, no render)", () => armHealthz(options));
  await runArm("GET /manifest.webmanifest (PWA manifest)", () => armManifest(options));
  await runArm("GET /sw.js (generated shell service worker)", () => armServiceWorker(options));

  if (credentials) {
    const observed = await runArm("POST chat/stream (SSE terminal event)", () =>
      armChatStream(options, credentials),
    );
    const terminal = CHAT_TERMINAL_EVENTS.find((event) => observed.includes(event));
    console.log(`✓ chat terminal event observed: ${terminal}`);
  }

  console.log("SMOKE_SSR_OK");
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`✗ smoke:ssr: ${reason}`);
  // Never `process.exit` here: Node must flush stdout/stderr first.
  process.exitCode = 1;
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-tki — the plugin UI seam, end to end, with the REAL sibling
 * plugins.
 *
 * `e2e/plugin-ui-delivery.spec.ts` pins the seam with a FAKE plugin injected
 * through the `tsx -r` override. What it cannot prove is that the two real
 * plugin packages register their own units, that the server-side filter
 * advertises ONLY the live unit (not the two dormant built chunks), and that
 * the real chunks execute in a browser through the real asset cookie.
 *
 * This spec closes that gap against the ordinary stack:
 *  - a HOST boot of the community server owns :3000 (the docker server
 *    container does not resolve the sibling packages — stop it first and let
 *    the Playwright webServer boot the host `tsx` server);
 *  - `vite preview` serves the BUILT frontend on :5173.
 *
 * Arms:
 *  1. server  — the manifest carries exactly the post-241 live units with the
 *               delivered slots / URLs / routes, and mints the asset cookie;
 *  2. asset   — the minted cookie serves both chunks; a FRESH credential-less
 *               context is refused (401) for both;
 *  3. browser — `/settings/prezzi-saas` renders the SaaS pricing panel plus its
 *               rail voice, the navigation "System" group holds exactly one SSO
 *               voice, and clicking it reaches the plugin-rendered `/sso` page
 *               with the chunk imported same-origin.
 *
 * Every prerequisite is a documented SKIP, never a silent pass. The spec never
 * contacts a host other than the two shared E2E origins (`e2e/lib/endpoints.ts`,
 * CONTEXT D-07) and never logs a token, the cookie or a connection string.
 *
 * NOTE ON NAMING: this file deliberately speaks in manifest-level terms
 * (ids, slots, moduleUrl, routePath, permission). The private package names,
 * their feature-flag tokens and private identifiers belong to the sibling
 * repos — the community tree stays clean of them.
 */

import { createRequire } from "node:module";
import path from "node:path";
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN, SERVER_ORIGIN } from "./lib/endpoints";
import { readJsonOrFail } from "./lib/preflight-json";

/**
 * The slot vocabulary is the SHARED contract the server itself validates
 * against (`frontendSlotSchema`), not a copy of it: a core that grows a slot
 * must not turn this spec red. Same resolution seam as `e2e/globalSetup.ts`
 * (createRequire from the server manifest, because `e2e/` has no tsconfig).
 */
const requireFromServer = createRequire(path.resolve("packages/server/package.json"));
const { FRONTEND_SLOTS } = requireFromServer("@simmetric-chat/shared") as typeof import("@simmetric-chat/shared");

/**
 * Every unit the real plugins register today (post-241 live registry, extended
 * by the enterprise Phase 10 / core Phase 244: the enterprise sibling also
 * advertises the backup and DLP-history settings panels; the SaaS sibling
 * advertises the pricing subsection). This is the REQUIRED set: every id must
 * be present, and extra sibling units are allowed — the core repo cannot pin a
 * sibling's version across the two-repo topology.
 */
const LIVE_MODULE_IDS = [
  "backup-panel",
  "branding-panel",
  "connectors-panel",
  "dlp-history-panel",
  "event-log-admin-nav",
  "event-log-page",
  "saas-pricing-markup",
  "sso-admin-nav",
  "sso-settings-panel",
] as const;
/** Built-but-dormant chunks the plugins intentionally never register. */
const DORMANT_MODULE_IDS = ["widget-cost-section", "chat-cost-badge"] as const;
/** The closed slot vocabulary — imported from the shared schema, never re-typed. */
const SLOT_VOCABULARY = new Set<string>(FRONTEND_SLOTS);

const PRICING_CHUNK = "/api/plugin-assets/saas/saas-pricing-panel.js";
const SSO_CHUNK = "/api/plugin-assets/enterprise/sso-settings-panel.js";
const EVENT_LOG_CHUNK = "/api/plugin-assets/enterprise/event-log-page.js";

/** The documented recovery for a boot that does not serve the real plugins. */
const STALE_SERVER_RUNBOOK =
  "stop the `simmetric-chat-server` docker container so the Playwright webServer can boot the host `tsx` server on :3000";

interface ManifestEntry {
  id: string;
  slot: string;
  moduleUrl: string;
  routePath?: string;
  permission?: string;
  /** Existing core slug the entry attaches to (settings.section/subsection). */
  slotParent?: string;
  /** Server-side licence filter input (never the authorization). */
  feature?: string;
}

interface FrontendManifest {
  seamVersion: number;
  assetsBase: string;
  modules: ManifestEntry[];
}

type Preflight =
  | {
      ok: true;
      manifest: FrontendManifest;
      cookiePair: string;
      cookieHeader: string;
      /** Required units the loaded manifest lacks — a CONTRACT failure, not a skip. */
      missingRequired: string[];
    }
  | { ok: false; reason: string };

/** Strict shape read: anything else is treated as "no manifest served". */
function parseManifest(raw: unknown): FrontendManifest | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const candidate = raw as { seamVersion?: unknown; assetsBase?: unknown; modules?: unknown };
  if (candidate.seamVersion !== 1) return undefined;
  if (candidate.assetsBase !== "/api/plugin-assets") return undefined;
  if (!Array.isArray(candidate.modules)) return undefined;

  const modules: ManifestEntry[] = [];
  for (const item of candidate.modules) {
    if (item === null || typeof item !== "object") return undefined;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== "string") return undefined;
    if (typeof entry.slot !== "string") return undefined;
    if (typeof entry.moduleUrl !== "string") return undefined;
    modules.push({
      id: entry.id,
      slot: entry.slot,
      moduleUrl: entry.moduleUrl,
      routePath: typeof entry.routePath === "string" ? entry.routePath : undefined,
      permission: typeof entry.permission === "string" ? entry.permission : undefined,
      // `slotParent` / `feature` are part of the manifest contract and were
      // previously dropped here — which made the spec unable to notice a
      // panel that lost its host slug or its licence filter.
      slotParent: typeof entry.slotParent === "string" ? entry.slotParent : undefined,
      feature: typeof entry.feature === "string" ? entry.feature : undefined,
    });
  }
  return { seamVersion: 1, assetsBase: "/api/plugin-assets", modules };
}

function entryById(manifest: FrontendManifest, id: string): ManifestEntry {
  const found = manifest.modules.find((entry) => entry.id === id);
  if (!found) throw new Error(`manifest entry "${id}" is absent`);
  return found;
}

/**
 * Prove the boot under test is the one this spec is about: a host boot of the
 * community server with BOTH real plugins loaded, serving the filtered
 * manifest and minting the asset cookie. Every failure names the missing
 * prerequisite instead of letting a stale boot pass.
 */
async function runPreflight(request: APIRequestContext): Promise<Preflight> {
  let loginRes;
  try {
    loginRes = await request.post(`${SERVER_ORIGIN}/api/auth/login`, {
      data: { username: "admin", password: "admin123" },
      timeout: 20_000,
    });
  } catch {
    return {
      ok: false,
      reason: `the community server on ${SERVER_ORIGIN} is unreachable — ${STALE_SERVER_RUNBOOK}`,
    };
  }
  if (!loginRes.ok()) {
    return {
      ok: false,
      reason: `admin login against ${SERVER_ORIGIN} answered ${loginRes.status()} — ${STALE_SERVER_RUNBOOK}`,
    };
  }

  const loginRead = await readJsonOrFail(loginRes);
  if (!loginRead.ok) {
    return {
      ok: false,
      reason: `admin login against ${SERVER_ORIGIN} answered 200 with an unreadable body — ${STALE_SERVER_RUNBOOK}`,
    };
  }
  const body = loginRead.body as { token?: unknown };
  if (typeof body.token !== "string" || body.token.length === 0) {
    return { ok: false, reason: `admin login against ${SERVER_ORIGIN} returned no token — ${STALE_SERVER_RUNBOOK}` };
  }

  const headers = { Authorization: `Bearer ${body.token}` };
  let modulesRes;
  try {
    modulesRes = await request.get(`${SERVER_ORIGIN}/api/enterprise/modules`, { headers, timeout: 20_000 });
  } catch {
    return {
      ok: false,
      reason: `GET ${SERVER_ORIGIN}/api/enterprise/modules is unreachable — ${STALE_SERVER_RUNBOOK}`,
    };
  }

  if (modulesRes.status() === 404) {
    return {
      ok: false,
      reason:
        "GET /api/enterprise/modules answers 404 — the private plugin package is not installed/loaded in this boot " +
        "(a community build, or the plugin failed to load). Install the plugin package and restart the host server.",
    };
  }
  if (modulesRes.status() !== 200) {
    return {
      ok: false,
      reason:
        `GET /api/enterprise/modules answered ${modulesRes.status()} instead of 200 — a stale or foreign process owns :3000; ` +
        STALE_SERVER_RUNBOOK,
    };
  }

  const modulesRead = await readJsonOrFail(modulesRes);
  if (!modulesRead.ok) {
    return {
      ok: false,
      reason:
        `GET ${SERVER_ORIGIN}/api/enterprise/modules answered 200 with an unreadable body — ` +
        STALE_SERVER_RUNBOOK,
    };
  }
  const modulesBody = modulesRead.body as { frontend?: unknown };
  const manifest = parseManifest(modulesBody.frontend);
  if (!manifest) {
    return {
      ok: false,
      reason:
        "the boot serves no plugin frontend manifest (the `frontend` block is absent or malformed) — a stale docker boot, " +
        "or a core that predates the TB-05 seam. " +
        STALE_SERVER_RUNBOOK,
    };
  }

  const ids = manifest.modules.map((entry) => entry.id);
  // A manifest is SERVED (the plugin seam exists): a missing required unit is a
  // contract failure the arms must assert, never a skip. Only an absent or
  // unreadable manifest above is a prerequisite skip — that is the CI shape,
  // where the sibling plugins do not exist at all.
  const missing = LIVE_MODULE_IDS.filter((id) => !ids.includes(id));

  const rawCookies = (await modulesRes.headersArray())
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .map((header) => header.value);
  const minted = rawCookies.find((value) => value.startsWith("plugin_assets="));
  if (!minted) {
    return {
      ok: false,
      reason:
        "the manifest response minted no `plugin_assets` cookie — a stale/foreign server boot, or the manifest was served " +
        "without the asset credential. " +
        STALE_SERVER_RUNBOOK,
    };
  }

  return {
    ok: true,
    manifest,
    cookiePair: minted.split(";")[0],
    cookieHeader: minted,
    missingRequired: missing,
  };
}

let preflightPromise: Promise<Preflight> | undefined;

/** One preflight per worker — the three arms share the same boot. */
function ensurePreflight(request: APIRequestContext): Promise<Preflight> {
  preflightPromise ??= runPreflight(request);
  return preflightPromise;
}

/** The preview only answers once the BUILT frontend is served. */
async function previewReachable(): Promise<boolean> {
  const probe = await playwrightRequest.newContext();
  try {
    const res = await probe.get(`${FRONTEND_ORIGIN}/`, { timeout: 5_000 });
    return res.ok();
  } catch {
    return false;
  } finally {
    await probe.dispose();
  }
}

// ── Arm 1: the manifest ─────────────────────────────────────────────────────

test("server arm: the real plugins advertise every live unit, well-formed and unique", async ({ request }) => {
  test.setTimeout(120_000);
  const preflight = await ensurePreflight(request);
  if (!preflight.ok) {
    test.skip(true, preflight.reason);
    return;
  }
  const { manifest, cookiePair, cookieHeader } = preflight;

  expect(manifest.seamVersion).toBe(1);
  expect(manifest.assetsBase).toBe("/api/plugin-assets");

  const ids = manifest.modules.map((entry) => entry.id);

  // Required core-facing units: all present, no exact count. Extra units are
  // the sibling's inventory (6 SaaS + 8 Enterprise today) — pinning a count
  // would couple this core spec to a sibling's release.
  const missing = LIVE_MODULE_IDS.filter((id) => !ids.includes(id));
  expect(missing, `required plugin units absent: ${missing.join(", ")}`).toEqual([]);

  // Uniqueness — a duplicated id is a real manifest defect the old count hid.
  expect(new Set(ids).size).toBe(ids.length);

  // Well-formedness — every entry carries a contract id, a known slot and a
  // same-origin asset URL (shape is already enforced by parseManifest above;
  // this pins the non-optional contract fields explicitly). The id rule is the
  // SHARED schema's (`z.string().min(1)`), not a narrower local charset: a
  // sibling unit with `_` or `.` in its id is valid and must not read red.
  for (const entry of manifest.modules) {
    expect(entry.id.length, `empty module id on "${entry.slot}"`).toBeGreaterThan(0);
    expect(SLOT_VOCABULARY.has(entry.slot), `unknown slot "${entry.slot}" on "${entry.id}"`).toBe(true);
    expect(
      entry.moduleUrl.startsWith("/api/plugin-assets/"),
      `non-same-origin moduleUrl on "${entry.id}": ${entry.moduleUrl}`,
    ).toBe(true);
  }

  for (const dormant of DORMANT_MODULE_IDS) {
    expect(ids, `the dormant unit "${dormant}" must not be advertised`).not.toContain(dormant);
  }

  // The delivered entry shapes — slots, same-origin URLs, route and gate.
  expect(entryById(manifest, "saas-pricing-markup")).toMatchObject({
    slot: "settings.subsection",
    moduleUrl: PRICING_CHUNK,
    permission: "admin:settings",
  });
  expect(entryById(manifest, "branding-panel")).toMatchObject({
    slot: "settings.subsection",
    moduleUrl: "/api/plugin-assets/enterprise/branding-panel.js",
    permission: "admin:settings",
  });
  expect(entryById(manifest, "connectors-panel")).toMatchObject({
    slot: "settings.section",
    moduleUrl: "/api/plugin-assets/enterprise/connectors-panel.js",
    permission: "admin:settings",
  });
  // Phase 244: the two areas that were notice-only until the enterprise Phase
  // 10 delivered them. Both ride an EXISTING community settings slug
  // (`slotParent`), so they replace the notice without adding a rail row; the
  // host's PLUGIN_HOSTS gate stays the same and the `feature` is a server-side
  // filter input, never the authorization.
  expect(entryById(manifest, "backup-panel")).toMatchObject({
    slot: "settings.section",
    slotParent: "backup",
    moduleUrl: "/api/plugin-assets/enterprise/backup-panel.js",
    permission: "admin:settings",
    feature: "backup_enabled",
  });
  expect(entryById(manifest, "dlp-history-panel")).toMatchObject({
    slot: "settings.section",
    slotParent: "cronologia-dlp",
    moduleUrl: "/api/plugin-assets/enterprise/dlp-history-panel.js",
    permission: "admin:settings",
    feature: "audit_log_immutable",
  });
  expect(entryById(manifest, "sso-settings-panel")).toMatchObject({
    slot: "app.route",
    routePath: "/sso",
    moduleUrl: SSO_CHUNK,
    permission: "admin:settings",
  });
  expect(entryById(manifest, "sso-admin-nav")).toMatchObject({
    slot: "admin.nav",
    routePath: "/sso",
    moduleUrl: SSO_CHUNK,
    permission: "admin:settings",
  });
  expect(entryById(manifest, "event-log-page")).toMatchObject({
    slot: "app.route",
    routePath: "/event-log",
    moduleUrl: EVENT_LOG_CHUNK,
    // The sibling's CR-01 fix aligns this with the route gate
    // (`eventlog:read`); `admin:settings` would hide the entry from the
    // non-admin roles the route admits.
    permission: "eventlog:read",
  });
  expect(entryById(manifest, "event-log-admin-nav")).toMatchObject({
    slot: "admin.nav",
    routePath: "/event-log",
    moduleUrl: EVENT_LOG_CHUNK,
    // Same CR-01 alignment as the page entry above: the nav voice is visible
    // to the non-admin roles the route admits.
    permission: "eventlog:read",
  });

  // The asset credential is the manifest's side effect: HttpOnly, path-scoped.
  expect(cookiePair.startsWith("plugin_assets=")).toBe(true);
  expect(cookieHeader).toContain("Path=/api/plugin-assets");
  expect(cookieHeader.toLowerCase()).toContain("httponly");
});

// ── Arm 2: the asset route ──────────────────────────────────────────────────

test("asset arm: the signed cookie serves both chunks and an anonymous caller is refused", async ({ request }) => {
  test.setTimeout(120_000);
  const preflight = await ensurePreflight(request);
  if (!preflight.ok) {
    test.skip(true, preflight.reason);
    return;
  }

  for (const chunk of [PRICING_CHUNK, SSO_CHUNK]) {
    const res = await request.get(`${SERVER_ORIGIN}${chunk}`, {
      headers: { Cookie: preflight.cookiePair },
      timeout: 20_000,
    });
    expect(res.status(), `${chunk} with the manifest-minted cookie`).toBe(200);
    expect(res.headers()["content-type"] ?? "", `${chunk} content type`).toContain("javascript");
    expect((await res.text()).length, `${chunk} body must not be empty`).toBeGreaterThan(0);
  }

  // A native `import()` carries no Authorization header. A FRESH context is
  // required: the `request` fixture's cookie jar would replay the minted
  // cookie and turn this arm into a copy of the one above.
  const anonymous = await playwrightRequest.newContext();
  try {
    for (const chunk of [PRICING_CHUNK, SSO_CHUNK]) {
      const res = await anonymous.get(`${SERVER_ORIGIN}${chunk}`, { timeout: 20_000 });
      expect(res.status(), `${chunk} with no credential at all`).toBe(401);
    }
  } finally {
    await anonymous.dispose();
  }
});

// ── Arm 3: the browser ──────────────────────────────────────────────────────

test("browser arm: the pricing panel renders in settings and the SSO voice serves the plugin route", async ({
  adminPage: page,
  request,
}) => {
  test.setTimeout(180_000);
  const preflight = await ensurePreflight(request);
  if (!preflight.ok) {
    test.skip(true, preflight.reason);
    return;
  }
  if (!(await previewReachable())) {
    test.skip(
      true,
      `the built frontend preview on ${FRONTEND_ORIGIN} is unreachable — \`vite preview\` serves the BUILT frontend; run \`pnpm --filter frontend build\` first`,
    );
    return;
  }

  // Registered BEFORE navigating so the first chunk fetch is observed.
  const assetRequests: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/plugin-assets/")) assetRequests.push(req.url());
  });

  // The plugin-declared settings host: the SaaS pricing sibling attaches its
  // `settings.subsection` entry to the shipped `prezzi-saas` section, whose body
  // the entry replaces (settings-section-body.tsx PLUGIN_HOSTS).
  await page.goto("/settings/prezzi-saas");

  // The plugin-declared settings panel body. The SaaS sibling's chunk roots at
  // `data-testid="saas-pricing-panel"` (it carries no `settings-section-*` id —
  // TB-11 step 4 replaced the stub), and the core section breadcrumb keeps the
  // static registry label "SaaS pricing (customer markup)".
  await expect(page.locator('[data-testid="saas-pricing-panel"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Model price markup", exact: true })).toBeVisible({
    timeout: 30_000,
  });

  await expect
    .poll(() => assetRequests.some((url) => url.includes(PRICING_CHUNK)), { timeout: 30_000 })
    .toBe(true);
  // Air-gap invariant: every plugin asset comes from the preview origin.
  for (const url of assetRequests) {
    expect(url.startsWith(FRONTEND_ORIGIN), `plugin asset fetched from a foreign origin: ${url}`).toBe(true);
  }

  // The plugin `admin.nav` voice is a card in the shipped Strumenti grid's
  // System group (`routes/strumenti.index.tsx` + `PluginToolCard`); the
  // navigation dialog of the retired SPA no longer exists in this tree.
  await page.goto("/strumenti");
  const systemGroup = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { level: 2, name: "System", exact: true }) });
  await expect(systemGroup).toBeVisible({ timeout: 20_000 });

  // Exactly one voice must match (a spec that matched nothing would pass on a
  // vacuous locator).
  const ssoVoice = systemGroup.getByRole("link", { name: "SSO", exact: true });
  await expect(ssoVoice).toHaveCount(1);

  // Clicking the voice — never a direct /sso navigation — proves it navigates.
  await ssoVoice.click();
  await page.waitForURL((url) => url.pathname === "/sso", { timeout: 20_000 });

  await expect(page.getByRole("heading", { name: "SSO Configuration", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("heading", { name: "SSO configuration unavailable", exact: true })).toHaveCount(0);

  // The enterprise chunk being imported ON /sso is the proof that the plugin
  // route — not a residual core route — served the page.
  await expect.poll(() => assetRequests.some((url) => url.includes(SSO_CHUNK)), { timeout: 30_000 }).toBe(true);
  for (const url of assetRequests.filter((value) => value.includes(SSO_CHUNK))) {
    expect(url.startsWith(FRONTEND_ORIGIN), `plugin chunk fetched from a foreign origin: ${url}`).toBe(true);
  }
});

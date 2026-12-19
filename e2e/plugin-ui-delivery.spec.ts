// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-kmj — TB-05 plugin UI delivery, end to end.
 *
 * The seam itself is community code pinned by unit/component tests. What those
 * tests cannot see is the REAL boot: a plugin package registering its assets
 * and UI units through `PluginContext`, the core serving the filtered
 * `frontend` manifest, minting the signed asset cookie and serving the chunk,
 * and a browser rendering the declared UI on the settings and route surfaces.
 *
 * Because `GET /api/enterprise/modules` belongs to the private plugin (a
 * community checkout has no such route at all), the spec injects a FAKE plugin
 * into the real server boot through the established `tsx -r` preload seam —
 * see `e2e/fixtures/plugin-ui-bootstrap.cts` and `plugin-ui-fake.cjs`. The
 * private sibling packages are never referenced.
 *
 * Arms:
 *  - licensed (server :3199, preview :5273) — manifest + asset + browser render;
 *  - plugin without UI (server :3198, lazily spawned) — the exact original
 *    body, no cookie, no asset route;
 *  - no plugin (server :3197, preview :5274) — neither route exists, the core
 *    rail and route table are unchanged.
 *
 * Post-241 contract (CONTEXT D-14, 243-RESEARCH §5.2): the fake declares a
 * `settings.section`, an `app.route` and a `settings.subsection` entry, and the
 * browser arms prove all three hosts plus the notice-only settings partition.
 * The five chunked + two notice-only surfaces are proved as a partition — the
 * fake deliberately does NOT ship five bundles.
 *
 * Every child lives in its own process group and is killed in `afterAll`
 * (SIGTERM, 10 s, SIGKILL) so no server or preview survives the file; the
 * runtime asset directory is a `mkdtemp` under the OS tmp dir and is removed.
 * Nothing here touches the ordinary Playwright webServer trio (:3000/:5173).
 */

import { test, expect, request as playwrightRequest, type APIRequestContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FRONTEND_PORT, SERVER_PORT } from "./lib/endpoints";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BOOTSTRAP_PATH = path.join(REPO_ROOT, "e2e/fixtures/plugin-ui-bootstrap.cts");
const PNPM = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const LICENSED_PORT = 3199;
const NO_UI_PORT = 3198;
const NO_PLUGIN_PORT = 3197;
const LICENSED_PREVIEW_PORT = 5273;
const NO_PLUGIN_PREVIEW_PORT = 5274;

const LICENSED_BASE = `http://localhost:${LICENSED_PORT}`;
const NO_UI_BASE = `http://localhost:${NO_UI_PORT}`;
const NO_PLUGIN_BASE = `http://localhost:${NO_PLUGIN_PORT}`;
const LICENSED_PREVIEW_BASE = `http://localhost:${LICENSED_PREVIEW_PORT}`;
const NO_PLUGIN_PREVIEW_BASE = `http://localhost:${NO_PLUGIN_PREVIEW_PORT}`;

/**
 * The ESM chunk the server serves byte-for-byte. The counter increments in the
 * COMPONENT body (not at module-evaluation time), so a second mount — the
 * section page after the group page — is observable.
 */
const ENTRY_SOURCE =
  "export default function Tb05PluginEntry() { window.__TB05_PLUGIN_MOUNTS__ = (window.__TB05_PLUGIN_MOUNTS__ || 0) + 1; document.body.dataset.tb05Plugin = 'mounted'; return null; }\n";

/** Expected manifest entries — deliberately NOT imported from the fixture. */
const EXPECTED_SETTINGS_ENTRY = {
  id: "tb05-fake-settings",
  pluginId: "tb05-fake",
  slot: "settings.section",
  slotParent: "providers",
  moduleUrl: "/api/plugin-assets/tb05/entry.js",
  labels: { en: "TB-05 Plugin" },
  order: 10,
};

const EXPECTED_ROUTE_ENTRY = {
  id: "tb05-fake-route",
  pluginId: "tb05-fake",
  slot: "app.route",
  routePath: "/plugin/tb05",
  moduleUrl: "/api/plugin-assets/tb05/entry.js",
  labels: { en: "TB-05 Plugin" },
  order: 20,
};

/** Post-241 (D-06): a tab inside Aspetto, never a rail row. */
const EXPECTED_SUBSECTION_ENTRY = {
  id: "tb05-fake-subsection",
  pluginId: "tb05-fake",
  slot: "settings.subsection",
  slotParent: "aspetto",
  moduleUrl: "/api/plugin-assets/tb05/entry.js",
  labels: { en: "TB-05 Panel" },
  order: 30,
};

// ── Child-process harness ────────────────────────────────────────────────────

const children = new Set<ChildProcess>();
const stderrTails = new Map<ChildProcess, string>();
let assetDir: string | undefined;
let serversReady: Promise<void> | undefined;
let previewsReady: Promise<void> | undefined;

function track(child: ChildProcess): ChildProcess {
  children.add(child);
  stderrTails.set(child, "");
  child.stderr?.on("data", (chunk: Buffer) => {
    const prev = stderrTails.get(child) ?? "";
    stderrTails.set(child, (prev + chunk.toString()).slice(-6000));
  });
  return child;
}

/** Spawn one child in its own process group (so SIGTERM reaches tsx AND node). */
function spawnTracked(command: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  return track(child);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const signalGroup = (signal: NodeJS.Signals): void => {
    if (process.platform === "win32" || !child.pid) {
      child.kill(signal);
      return;
    }
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
  signalGroup("SIGTERM");
  await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 10_000))]);
  if (child.exitCode === null && child.signalCode === null) {
    signalGroup("SIGKILL");
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
  }
  children.delete(child);
}

/**
 * Resolve when the boot has mounted EVERY route. `[server] Listening on
 * <host>:<port>` (Phase 265-02) fires BEFORE the async boot body (plugin loads,
 * asset routes, catch-alls), so the later "Startup model refresh" line — emitted
 * immediately after `mountCatchAlls()` — is the readiness marker.
 */
function waitForServerReady(child: ChildProcess, label: string, timeoutMs = 150_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let buffered = "";
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.off("data", onData);
      child.off("exit", onExit);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      finish(
        new Error(`${label}: not ready within ${timeoutMs}ms\nstderr tail:\n${stderrTails.get(child) || "<empty>"}`),
      );
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffered = (buffered + chunk.toString()).slice(-40_000);
      const listening = buffered.includes("[server] Listening on");
      const mounted =
        buffered.includes("Startup model refresh complete") || buffered.includes("Startup model refresh skipped");
      if (listening && mounted) finish();
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finish(
        new Error(
          `${label}: exited before ready (code ${String(code)}, signal ${String(signal)})\n` +
            `stderr tail:\n${stderrTails.get(child) || "<empty>"}`,
        ),
      );
    };
    child.stdout?.on("data", onData);
    child.on("exit", onExit);
  });
}

async function spawnServer(port: number, extraEnv: Record<string, string>, label: string): Promise<ChildProcess> {
  const child = spawnTracked(
    PNPM,
    ["--filter", "server", "exec", "tsx", "-r", BOOTSTRAP_PATH, "src/index.ts"],
    { ...process.env, SERVER_PORT: String(port), E2E_RUN: "1", ...extraEnv },
  );
  await waitForServerReady(child, label);
  return child;
}

/** Idempotent: the server arms and the browser arm share one pair of boots. */
function ensureServers(): Promise<void> {
  serversReady ??= (async () => {
    assetDir = mkdtempSync(path.join(tmpdir(), "tb05-plugin-assets-"));
    writeFileSync(path.join(assetDir, "entry.js"), ENTRY_SOURCE, "utf8");
    await spawnServer(LICENSED_PORT, { TB05_ASSET_DIR: assetDir }, "licensed server");
    await spawnServer(NO_PLUGIN_PORT, { TB05_MODE: "community" }, "no-plugin server");
  })();
  return serversReady;
}

// ── Vite preview harness (the browser arms) ────────────────────────────────

/**
 * `vite preview` serves the BUILT dist and proxies `/api` to
 * `VITE_BACKEND_TARGET` (vite.config.ts). That seam is what lets a spec-owned
 * preview point at a spec-owned injected server, so the browser sees exactly
 * the licensed or the no-plugin backend — never the shared :3000 stack.
 */
async function waitForPreviewReady(port: number, label: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const probe = await playwrightRequest.newContext();
  try {
    while (Date.now() < deadline) {
      try {
        const res = await probe.get(`http://localhost:${port}/`, { timeout: 5_000 });
        if (res.ok()) return;
      } catch {
        // not up yet
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`${label}: vite preview on :${port} did not answer within ${timeoutMs}ms`);
  } finally {
    await probe.dispose();
  }
}

function spawnPreview(port: number, backendPort: number, label: string): Promise<void> {
  // Vite 8.4's `vite:command-lock` refuses a second preview process for the
  // same project — the suite's own preview on FRONTEND_PORT already holds it.
  // These previews are deliberately separate listeners, so bypass the lock.
  spawnTracked(
    PNPM,
    [
      "--filter",
      "frontend",
      "exec",
      "vite",
      "preview",
      "--port",
      String(port),
      "--strictPort",
      "--bypass-lock",
    ],
    { ...process.env, VITE_BACKEND_TARGET: `http://localhost:${backendPort}` },
  );
  return waitForPreviewReady(port, label);
}

function ensurePreviews(): Promise<void> {
  previewsReady ??= (async () => {
    await ensureServers();
    await spawnPreview(LICENSED_PREVIEW_PORT, LICENSED_PORT, "licensed preview");
    await spawnPreview(NO_PLUGIN_PREVIEW_PORT, NO_PLUGIN_PORT, "no-plugin preview");
  })();
  return previewsReady;
}

// ── HTTP helpers ────────────────────────────────────────────────────────────

async function login(request: APIRequestContext, base: string): Promise<string> {
  const res = await request.post(`${base}/api/auth/login`, {
    data: { username: "admin", password: "admin123" },
    timeout: 20_000,
  });
  const body = await res.text();
  expect(res.ok(), `login against ${base} failed: ${res.status()} ${body}`).toBeTruthy();
  const parsed = JSON.parse(body) as { token?: string };
  expect(parsed.token, `login against ${base} returned no token`).toBeTruthy();
  return parsed.token as string;
}

function findAssetCookie(rawSetCookies: string[]): string | undefined {
  const minted = rawSetCookies.find((value) => value.startsWith("plugin_assets="));
  return minted ? minted.split(";")[0] : undefined;
}

/** Mint a fresh signed asset cookie from the licensed manifest response. */
async function mintAssetCookie(request: APIRequestContext): Promise<string> {
  const token = await login(request, LICENSED_BASE);
  const res = await request.get(`${LICENSED_BASE}/api/enterprise/modules`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status()).toBe(200);
  const rawCookies = (await res.headersArray())
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .map((header) => header.value);
  const cookie = findAssetCookie(rawCookies);
  expect(cookie, `no plugin_assets cookie in: ${JSON.stringify(rawCookies)}`).toBeTruthy();
  return cookie as string;
}

// ── Browser helpers ─────────────────────────────────────────────────────────

const PLUGIN_LABEL = "TB-05 Plugin";
const SUBSECTION_LABEL = "TB-05 Panel";

/** The shipped settings rail: real `Link`s inside one named `nav` (Phase 233). */
function settingsRail(page: Page) {
  return page.getByRole("navigation", { name: "Settings sections" });
}

/**
 * Open a settings section and wait until the rail is populated. The plugin
 * voices are merged into the registry after the manifest answers, so waiting
 * for more than one link avoids reading a half-loaded rail.
 */
async function openSettingsRail(page: Page, baseUrl: string, section = "provider"): Promise<void> {
  await page.goto(`${baseUrl}/settings/${section}`);
  const rail = settingsRail(page);
  await rail.waitFor({ state: "visible", timeout: 20_000 });
  await expect
    .poll(async () => rail.getByRole("link").count(), { timeout: 20_000 })
    .toBeGreaterThan(1);
}

/** Log into a preview origin (admin/admin123), tolerating the force-change arm. */
async function loginInBrowser(page: Page, baseUrl: string): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("simmetric-language", "en");
  });
  await page.goto(`${baseUrl}/`);
  // The shipped Input renders no `type="text"` attribute (Phase 243): the
  // stable handle is the label's `htmlFor` id in `login-form.tsx`.
  await page.waitForSelector("input#username", { timeout: 15_000 }).catch(() => {});

  const usernameInput = page.locator("input#username");
  if (await usernameInput.isVisible().catch(() => false)) {
    await usernameInput.fill("admin");
    await page.locator("input#password").fill("admin123");
    await page.locator('button[type="submit"]').click();
  }

  await page
    .locator("header")
    .or(page.getByText("Set a new password"))
    .first()
    .waitFor({ state: "visible", timeout: 20_000 });

  // The bootstrap admin may still carry mustChangePassword on a fresh DB —
  // complete the one-time screen so the authenticated shell renders.
  if (await page.getByText("Set a new password").isVisible().catch(() => false)) {
    const passwords = page.locator('input[type="password"]');
    await passwords.nth(0).fill("admin123");
    await passwords.nth(1).fill("admin123");
    await page.locator('button[type="submit"]').click();
    await page.locator("header").first().waitFor({ state: "visible", timeout: 20_000 });
  }
}

/** The injected chunk's mount counter (0 when the module never executed). */
async function readMountCount(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __TB05_PLUGIN_MOUNTS__?: number }).__TB05_PLUGIN_MOUNTS__ ?? 0,
  );
}

// ── Spec-owned ports ────────────────────────────────────────────────────────

/**
 * CONTEXT D-07: the fake servers/previews are spec-owned and stay local to this
 * file; they are NOT suite topology and must never be added to `e2e/lib/endpoints.ts`.
 * Proving the five ports are disjoint from the shared trio is what guarantees a
 * fake boot cannot shadow (or be shadowed by) the ordinary Playwright webServer.
 */
test("fake-plugin ports cannot shadow the shared E2E topology", () => {
  const fakePorts = [
    LICENSED_PORT,
    NO_UI_PORT,
    NO_PLUGIN_PORT,
    LICENSED_PREVIEW_PORT,
    NO_PLUGIN_PREVIEW_PORT,
  ];
  expect(new Set(fakePorts).size, "every spec-owned fake port must be distinct").toBe(fakePorts.length);
  expect(fakePorts).not.toContain(FRONTEND_PORT);
  expect(fakePorts).not.toContain(SERVER_PORT);
});

// Every child and the tmp asset dir are released after the last test in the
// file, whichever describe block the run selected.
test.afterAll(async () => {
  for (const child of Array.from(children)) {
    await stopChild(child);
  }
  if (assetDir) {
    rmSync(assetDir, { recursive: true, force: true });
    assetDir = undefined;
  }
});

// ── Server arms ─────────────────────────────────────────────────────────────

test.describe("TB-05 server delivery", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.setTimeout(400_000);
    await ensureServers();
  });

  test("TB-05 server: licensed boot serves the filtered manifest, the minted cookie and the asset", async ({
    request,
  }) => {
    test.setTimeout(180_000);
    const token = await login(request, LICENSED_BASE);

    const manifestRes = await request.get(`${LICENSED_BASE}/api/enterprise/modules`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(manifestRes.status()).toBe(200);
    const body = (await manifestRes.json()) as {
      modules: string[];
      frontend?: unknown;
    };
    expect(body.modules).toEqual(["tb05-fake"]);
    expect(body.frontend).toEqual({
      seamVersion: 1,
      assetsBase: "/api/plugin-assets",
      modules: [EXPECTED_SETTINGS_ENTRY, EXPECTED_ROUTE_ENTRY, EXPECTED_SUBSECTION_ENTRY],
    });

    const rawCookies = (await manifestRes.headersArray())
      .filter((header) => header.name.toLowerCase() === "set-cookie")
      .map((header) => header.value);
    const minted = rawCookies.find((value) => value.startsWith("plugin_assets="));
    expect(minted, `no plugin_assets cookie in: ${JSON.stringify(rawCookies)}`).toBeTruthy();
    expect(minted as string).toContain("Path=/api/plugin-assets");
    expect((minted as string).toLowerCase()).toContain("httponly");
    const cookiePair = findAssetCookie(rawCookies) as string;

    const assetRes = await request.get(`${LICENSED_BASE}/api/plugin-assets/tb05/entry.js`, {
      headers: { Cookie: cookiePair },
    });
    expect(assetRes.status()).toBe(200);
    expect(await assetRes.text()).toBe(ENTRY_SOURCE);
    const assetHeaders = assetRes.headers();
    expect(assetHeaders["content-type"]).toContain("javascript");
    expect(assetHeaders["cache-control"]).toBe("private, max-age=300");
    expect(assetHeaders["x-content-type-options"]).toBe("nosniff");

    // A native import() carries no Authorization header — with no credential
    // at all the route must refuse. Fresh context: the `request` fixture's
    // cookie jar would otherwise replay the minted cookie.
    const anonymous = await playwrightRequest.newContext();
    try {
      const denied = await anonymous.get(`${LICENSED_BASE}/api/plugin-assets/tb05/entry.js`);
      expect(denied.status()).toBe(401);
    } finally {
      await anonymous.dispose();
    }
  });

  test("TB-05 server: a plugin without UI keeps the exact original body and mounts no asset route", async ({
    request,
  }) => {
    test.setTimeout(180_000);
    const child = await spawnServer(NO_UI_PORT, { TB05_UI: "off" }, "plugin-without-ui server");
    try {
      const licensedCookie = await mintAssetCookie(request);
      const token = await login(request, NO_UI_BASE);
      const manifestRes = await request.get(`${NO_UI_BASE}/api/enterprise/modules`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(manifestRes.status()).toBe(200);
      const body = (await manifestRes.json()) as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["modules"]);
      expect(body).toEqual({ modules: ["tb05-fake"] });

      const rawCookies = (await manifestRes.headersArray())
        .filter((header) => header.name.toLowerCase() === "set-cookie")
        .map((header) => header.value);
      expect(rawCookies.filter((value) => value.startsWith("plugin_assets="))).toEqual([]);

      const assetRes = await request.get(`${NO_UI_BASE}/api/plugin-assets/tb05/entry.js`, {
        headers: { Cookie: licensedCookie },
      });
      expect(assetRes.status()).toBe(404);
    } finally {
      await stopChild(child);
    }
  });

  test("TB-05 server: a no-plugin boot exposes neither the modules route nor an asset route", async ({ request }) => {
    test.setTimeout(180_000);
    const licenseCookie = await mintAssetCookie(request);
    const token = await login(request, NO_PLUGIN_BASE);

    const modulesRes = await request.get(`${NO_PLUGIN_BASE}/api/enterprise/modules`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(modulesRes.status()).toBe(404);

    const assetRes = await request.get(`${NO_PLUGIN_BASE}/api/plugin-assets/tb05/entry.js`, {
      headers: { Cookie: licenseCookie },
    });
    expect(assetRes.status()).toBe(404);
  });
});

// ── Browser arms ────────────────────────────────────────────────────────────

test.describe("TB-05 browser rendering", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    test.setTimeout(480_000);
    await ensurePreviews();
  });

  test("TB-05 browser: the licensed build lists the entries and executes the declared module", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loginInBrowser(page, LICENSED_PREVIEW_BASE);
    await openSettingsRail(page, LICENSED_PREVIEW_BASE);

    // (1) The rail lists the declared `settings.section` label — the shipped
    //     registry merges the entry as a real Link (`settings-nav.tsx`), not the
    //     pre-238 menu button.
    const voice = settingsRail(page).getByRole("link", { name: PLUGIN_LABEL, exact: true });
    await expect(voice).toBeVisible({ timeout: 20_000 });

    // (2) The section page addressed by that row mounts the declared chunk. The
    //     fake's `slotParent` ("providers") is not a registry slug, so the merge
    //     appends the row to the last group and the row id becomes the slug.
    const mountsBeforeVoice = await readMountCount(page);
    expect(mountsBeforeVoice).toBe(0);
    await voice.click();
    await page.waitForURL((url) => url.pathname === "/settings/tb05-fake-settings", { timeout: 20_000 });
    await page.waitForFunction(
      (previous) =>
        ((window as unknown as { __TB05_PLUGIN_MOUNTS__?: number }).__TB05_PLUGIN_MOUNTS__ ?? 0) > previous,
      mountsBeforeVoice,
      { timeout: 20_000 },
    );

    // (3) The `settings.subsection` entry (slotParent "aspetto") is a TAB in
    //     Aspetto and mounts the SAME chunk — the post-241 subsection host
    //     (241 D-06, `appearance-panel.tsx`).
    await page.goto(`${LICENSED_PREVIEW_BASE}/settings/aspetto`);
    const subsectionTab = page.getByRole("tab", { name: SUBSECTION_LABEL, exact: true });
    await expect(subsectionTab).toBeVisible({ timeout: 20_000 });
    const mountsBeforeTab = await readMountCount(page);
    expect(mountsBeforeTab).toBe(0);
    await subsectionTab.click();
    await page.waitForFunction(
      (previous) =>
        ((window as unknown as { __TB05_PLUGIN_MOUNTS__?: number }).__TB05_PLUGIN_MOUNTS__ ?? 0) > previous,
      mountsBeforeTab,
      { timeout: 20_000 },
    );

    // (4) The declared `app.route` renders the module on a fresh navigation,
    //     and the chunk is fetched from the PREVIEW origin (same-origin only
    //     — the air-gap invariant, never a third party).
    const assetRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/plugin-assets/tb05/entry.js")) assetRequests.push(request.url());
    });
    await page.goto(`${LICENSED_PREVIEW_BASE}/plugin/tb05`);
    await page.waitForFunction(() => document.body.dataset.tb05Plugin === "mounted", undefined, {
      timeout: 20_000,
    });
    expect(assetRequests.length).toBeGreaterThan(0);
    for (const url of assetRequests) {
      expect(url.startsWith(LICENSED_PREVIEW_BASE)).toBe(true);
    }
  });

  test("TB-05 browser: the no-plugin build keeps the core rail and serves the in-shell 404", async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    const licensedPage = await context.newPage();

    await loginInBrowser(page, NO_PLUGIN_PREVIEW_BASE);
    await loginInBrowser(licensedPage, LICENSED_PREVIEW_BASE);
    await openSettingsRail(page, NO_PLUGIN_PREVIEW_BASE);
    await openSettingsRail(licensedPage, LICENSED_PREVIEW_BASE);

    // The licensed rail must be fully merged before the differential is read;
    // its plugin link is the proof that the manifest landed.
    await expect(
      settingsRail(licensedPage).getByRole("link", { name: PLUGIN_LABEL, exact: true }),
    ).toBeVisible({ timeout: 20_000 });

    // Differential, not a snapshot: exactly one rail link fewer without the
    // plugin (the core registry is identical — same DB, same lattice; only the
    // plugin entry can differ).
    await expect
      .poll(
        async () => {
          const [licensedCount, noPluginCount] = await Promise.all([
            settingsRail(licensedPage).getByRole("link").count(),
            settingsRail(page).getByRole("link").count(),
          ]);
          return noPluginCount - licensedCount;
        },
        { timeout: 20_000 },
      )
      .toBe(-1);

    await expect(settingsRail(page).getByRole("link", { name: PLUGIN_LABEL, exact: true })).toHaveCount(0);

    // The plugin route does not exist: the shipped catch-all renders the
    // in-shell 404 (`routes/$.tsx`, Phase 241 D-09) instead of the retired SPA
    // redirect, and the module never executes.
    await page.goto(`${NO_PLUGIN_PREVIEW_BASE}/plugin/tb05`);
    await expect(page.getByRole("heading", { level: 2, name: "Page not found" })).toBeVisible({
      timeout: 20_000,
    });
    expect(await page.evaluate(() => document.body.dataset.tb05Plugin)).toBeUndefined();
    expect(await readMountCount(page)).toBe(0);
  });

  test("TB-05 browser: the notice-only settings hosts mount no plugin chunk", async ({ page }) => {
    test.setTimeout(240_000);
    await loginInBrowser(page, LICENSED_PREVIEW_BASE);

    // Phase 241 D-11: the shipped settings partition is chunked hosts plus two
    // notice-only hosts. A notice-only host renders `LicenseFeatureNotice`
    // (`settings-section-body.tsx` PLUGIN_HOSTS) and never mounts a chunk, so
    // no `TB-05` entry may appear in the content area and the counter stays 0.
    const noticeOnlyHosts = [
      {
        section: "backup",
        label: "Backup",
        hint: "Backups and restore: the surface is provided by the enterprise plugin.",
      },
      {
        section: "cronologia-dlp",
        label: "DLP history",
        hint: "DLP events detected over time: the history is an Enterprise surface.",
      },
    ] as const;

    for (const host of noticeOnlyHosts) {
      await page.goto(`${LICENSED_PREVIEW_BASE}/settings/${host.section}`);
      await expect(page.getByText(host.hint, { exact: true })).toBeVisible({ timeout: 20_000 });
      // The shipped section body is a named region (`routes/settings.$section.tsx`
      // wraps it as `<section aria-label=…>`): scope the negative there, because
      // the settings rail (outside the body) legitimately carries the plugin row.
      const body = page.getByRole("region", { name: host.label, exact: true });
      await expect(body).toBeVisible({ timeout: 20_000 });
      await expect(body.getByText(/TB-05/)).toHaveCount(0);
      expect(await readMountCount(page)).toBe(0);
    }
  });
});

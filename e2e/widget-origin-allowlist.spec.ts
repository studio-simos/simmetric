// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-12, D-11) — the widget embed under its per-widget
 * origin allowlist. This is the verify-work Test 2 checkpoint that the phase
 * plans declared `manual-only`: the CORS predicate unit tests prove the
 * decision, but only a real browser proves `frame-ancestors` enforcement on a
 * cross-origin iframe.
 *
 * globalSetup seeds the E2E widget with `allowedOrigins: [FRONTEND_ORIGIN]`,
 * so this spec proves both arms the checkpoint names:
 *  - a parent ON the allowlist embeds the real iframe (widgetPage fixture),
 *  - a parent OUTSIDE the allowlist cannot embed the widget.
 *
 * The second arm is a POLICY denial, not a browser CSP refusal: since quick
 * 261117-fqz the widget service derives the embedder origin from the iframe
 * GET's Referer and the server checks it against the per-widget allowlist
 * BEFORE serving the document — a non-allowlisted parent gets 403, which
 * Chromium reports as a failed resource. `frame-ancestors` stays the
 * browser-side backstop for deployments that serve the document directly; the
 * first test asserts it is allowlist-derived and never the wildcard.
 *
 * The second origin is `FRONTEND_ALT_ORIGIN` — the same preview listener under
 * the `127.0.0.1` spelling, a DIFFERENT origin to the browser but absent from
 * the widget's allowlist.
 *
 * Licence-gated like the rest of the widget suite: Community builds turn
 * `widget_enabled` off (402/503), so the tests skip with a written reason.
 */

import type { APIRequestContext, Page, Response } from "@playwright/test";

import { test, expect } from "./fixtures";
import {
  FRONTEND_ALT_ORIGIN,
  FRONTEND_ORIGIN,
  SERVER_ORIGIN,
  WIDGET_HOST,
  WIDGET_ORIGIN,
} from "./lib/endpoints";

test.describe("Phase 252 — widget embed allowlist (real cross-origin iframe)", () => {
  test.beforeAll(async ({ request }) => {
    const res = await request.get(`${SERVER_ORIGIN}/api/license/info`, { timeout: 10000 });
    if (res.ok()) {
      const info = (await res.json()) as { tier?: string };
      if (info.tier !== "enterprise") {
        test.skip(true, "Enterprise license required (Community build — widget_enabled is off)");
      }
    }
  });

  test("the framed document policy is allowlist-derived, never the unrestricted wildcard", async ({ request }) => {
    const widgetId = process.env.E2E_WIDGET_ID;
    expect(widgetId, "E2E_WIDGET_ID must be seeded by globalSetup").toBeTruthy();

    const res = await request.get(`${WIDGET_ORIGIN}/widget/${encodeURIComponent(widgetId!)}`);
    expect(res.ok(), "the iframe document must answer").toBeTruthy();

    const csp = res.headers()["content-security-policy"] ?? "";
    const frameAncestors = /frame-ancestors ([^;]+)/.exec(csp)?.[1]?.trim();
    expect(frameAncestors, "the framed document must carry a frame-ancestors directive").toBeTruthy();
    expect(frameAncestors).not.toBe("*");
    expect(frameAncestors).toContain(FRONTEND_ORIGIN);
    expect(frameAncestors).not.toContain(FRONTEND_ALT_ORIGIN);
  });

  test("an allowlisted parent (localhost) mounts the real iframe", async ({ widgetPage }) => {
    expect(new URL(widgetPage.url()).origin).toBe(FRONTEND_ORIGIN);
    const iframe = widgetPage.locator(`iframe[src*="${WIDGET_HOST}"]`).first();
    await expect(iframe).toBeVisible({ timeout: 10000 });
  });

  test("a non-allowlisted parent (127.0.0.1) cannot embed the widget", async ({ page }) => {
    const widgetId = process.env.E2E_WIDGET_ID;
    expect(widgetId, "E2E_WIDGET_ID must be seeded by globalSetup").toBeTruthy();

    // Register BEFORE navigating: the iframe GET fires while the loader
    // parses. The document request (not the .js loader) is the one the
    // allowlist gates.
    const refusal = page.waitForResponse(
      (res) =>
        res.request().resourceType() === "document" &&
        res.url().includes(`/widget/${widgetId}`),
      { timeout: 20000 },
    );

    await page.goto(
      `${FRONTEND_ALT_ORIGIN}/e2e-widget-host.html?widgetId=${encodeURIComponent(widgetId!)}`,
    );

    const response = await refusal;
    expect(
      response.status(),
      "the widget service must refuse a document requested from a non-allowlisted embedder",
    ).toBe(403);
  });
});

// ============================================================
// Phase 260 (WIDGET-01) — the opaque-origin iframe arm
// ============================================================
//
// A fetch from the TOP-LEVEL page at FRONTEND_ORIGIN is a normal HTTP origin
// and proves nothing about a sandboxed frame, so this arm mounts the real
// loader and speaks from INSIDE the iframe: `sandbox="allow-scripts
// allow-forms"` carries no `allow-same-origin`, so its origin is OPAQUE and
// its fetches carry `Origin: null` with `X-Widget-Origin` on the request.
//
// It deliberately uses the PLAIN `page` fixture. The `widgetPage` fixture
// seeds a session into storage and registers `page.route("**/api/sessions")`
// plus `mockCollector("**/api/chat/*/stream")`; each of those would hide the
// real opaque-origin network path this arm exists to exercise.
//
// Honest-evidence rule: a collected CORS-policy line, a thrown CORS TypeError,
// or a POST that never fires on a booted stack is a defect. An unobservable
// OPTIONS preflight is neither a pass nor a defect — Playwright does not
// reliably surface it, so the readable POST response is the load-bearing
// evidence.

/** Console text and uncaught page errors, collected BEFORE navigation. */
function collectRuntimeSignals(page: Page): {
  consoleLines: string[];
  pageErrors: string[];
} {
  const consoleLines: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => consoleLines.push(msg.text()));
  page.on("pageerror", (err) => pageErrors.push(err.message));
  return { consoleLines, pageErrors };
}

/** CORS refusals that name the widget service (the only in-harness signal). */
function corsRefusals(signals: {
  consoleLines: string[];
  pageErrors: string[];
}): string[] {
  const pattern = /CORS policy|Access-Control-Allow-Headers|blocked by CORS/i;
  return [...signals.consoleLines, ...signals.pageErrors].filter(
    (line) =>
      pattern.test(line) &&
      (line.includes(WIDGET_ORIGIN) || line.includes(WIDGET_HOST)),
  );
}

function requireWidgetId(): string {
  const widgetId = process.env.E2E_WIDGET_ID;
  expect(widgetId, "E2E_WIDGET_ID must be seeded by globalSetup").toBeTruthy();
  return widgetId as string;
}

/** Licence tier, recorded only to interpret the statuses — never to skip. */
async function readLicenseTier(request: APIRequestContext): Promise<string> {
  try {
    const res = await request.get(`${SERVER_ORIGIN}/api/license/info`, {
      timeout: 10000,
    });
    if (!res.ok()) return `unreadable (${res.status()})`;
    const info = (await res.json()) as { tier?: string };
    return info.tier ?? "unknown";
  } catch {
    return "unreadable (request failed)";
  }
}

/** The mounted iframe's sandbox tokens (null when it carries no sandbox). */
async function readIframeSandbox(page: Page): Promise<string[] | null> {
  return page.evaluate((widgetHost) => {
    const iframe = document.querySelector<HTMLIFrameElement>(
      `iframe[src*="${widgetHost}"]`,
    );
    if (!iframe || !iframe.sandbox) return null;
    return Array.from(iframe.sandbox);
  }, WIDGET_HOST);
}

/** Surface a captured status in both the Playwright report and the run log. */
function record(type: string, description: string): void {
  test.info().annotations.push({ type, description });
  console.log(`[phase-260] ${type}: ${description}`);
}

test.describe("Phase 260 — opaque-origin iframe arm (WIDGET-01)", () => {
  // CLEAN-06 (271.1-05): GET /widget/:widgetId is fail-closed. In the Community
  // tier the server answers 402 for the widget config, so the loader answers
  // 503 "Widget disabled" and the iframe never boots — the opaque-origin
  // handshake can only be exercised with a licensed build, like the rest of
  // the widget suite.
  test.beforeAll(async ({ request }) => {
    const res = await request.get(`${SERVER_ORIGIN}/api/license/info`, { timeout: 10000 });
    if (res.ok()) {
      const info = (await res.json()) as { tier?: string };
      if (info.tier !== "enterprise") {
        test.skip(
          true,
          "Enterprise license required — CLEAN-06 fail-closed widget loader (Community answers 503)",
        );
      }
    }
  });

  test("arm 1 — POST /api/sessions from the sandboxed frame", async ({
    page,
    request,
  }) => {
    const signals = collectRuntimeSignals(page);
    const widgetId = requireWidgetId();
    const tier = await readLicenseTier(request);

    // Arm BEFORE navigating: the loader handshake falls through to this POST
    // when no token is seeded, so it fires during first paint.
    const sessionPost = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        res.url() === `${WIDGET_ORIGIN}/api/sessions`,
      { timeout: 20000 },
    );

    await page.goto(
      `${FRONTEND_ORIGIN}/e2e-widget-host.html?widgetId=${encodeURIComponent(widgetId)}`,
    );
    await page.waitForSelector(`iframe[src*="${WIDGET_HOST}"]`, { timeout: 10000 });

    const sandbox = await readIframeSandbox(page);
    expect(sandbox, "the mounted iframe must carry a sandbox attribute").not.toBeNull();
    expect(sandbox as string[]).toContain("allow-scripts");
    expect(
      sandbox as string[],
      "allow-same-origin would give the frame a real origin and void the arm",
    ).not.toContain("allow-same-origin");

    let status: number;
    let captured: Response;
    try {
      captured = await sessionPost;
      status = captured.status();
    } catch (err) {
      const refusals = corsRefusals(signals);
      expect(
        refusals,
        "POST /api/sessions never completed and no CORS-policy line explains it",
      ).not.toEqual([]);
      throw err;
    }

    // The load-bearing evidence: what the frame SENT and what came back.
    // A readable response that never carried the echo, or one whose allow
    // header names anything but the opaque origin, is not this phase's proof.
    expect(
      captured.request().headers()["x-widget-origin"],
      "the sandboxed frame must send the embedder origin echoed by the loader",
    ).toBe(FRONTEND_ORIGIN);
    expect(
      captured.headers()["access-control-allow-origin"],
      "a readable response must carry the opaque-origin allow header",
    ).toBe("null");

    record(
      "phase260-session-post",
      `POST /api/sessions answered ${status} (license tier: ${tier})`,
    );
    // A readable response is the CORS proof. 2xx is functional session
    // creation; a readable 503 "Widget disabled" proves only the CORS half.
    // A 403 is the server's per-widget origin DENIAL (the signature of a
    // missing or mismatched echo) and must never pass as CORS evidence.
    expect(
      status,
      `POST /api/sessions must be readable and not origin-denied (status ${status})`,
    ).toBeGreaterThanOrEqual(200);
    expect(
      status,
      "a 403 here is the server's origin denial, not a CORS proof",
    ).not.toBe(403);
    if (tier.toLowerCase().includes("enterprise")) {
      expect(
        status,
        `on enterprise the session must actually be created (status ${status})`,
      ).toBeLessThan(300);
    }
    expect(
      corsRefusals(signals),
      "no CORS-policy line may be collected for the widget origin",
    ).toEqual([]);
  });

  test("arm 2 — POST /api/chat/:id/stream from the sandboxed frame", async ({
    page,
    request,
  }) => {
    const signals = collectRuntimeSignals(page);
    const widgetId = requireWidgetId();
    const tier = await readLicenseTier(request);

    await page.goto(
      `${FRONTEND_ORIGIN}/e2e-widget-host.html?widgetId=${encodeURIComponent(widgetId)}`,
    );
    await page.waitForSelector(`iframe[src*="${WIDGET_HOST}"]`, { timeout: 10000 });

    const sandbox = await readIframeSandbox(page);
    expect(sandbox, "the mounted iframe must carry a sandbox attribute").not.toBeNull();
    expect(sandbox as string[]).toContain("allow-scripts");
    expect(
      sandbox as string[],
      "allow-same-origin would give the frame a real origin and void the arm",
    ).not.toContain("allow-same-origin");

    // Open the panel through the PARENT-page host FAB (the iframe FAB is
    // hidden on real embeds), clear the PII consent gate and send one message.
    const frame = page.frameLocator(`iframe[src*="${WIDGET_HOST}"]`);
    const hostFab = page.locator("#simmetric-widget button[aria-expanded]");
    await expect(hostFab).toHaveAttribute("aria-expanded", "false");
    await hostFab.click();
    await expect(hostFab).toHaveAttribute("aria-expanded", "true");

    const chatInput = frame.locator("textarea").first();
    await expect(chatInput).toBeVisible({ timeout: 10000 });
    const consentBtn = frame.getByRole("button", { name: "I understand" });
    await expect(consentBtn).toBeVisible({ timeout: 5000 });
    await consentBtn.click();
    await expect(chatInput).toBeEnabled({ timeout: 5000 });

    // Arm BEFORE sending so the stream POST cannot be missed.
    const streamPost = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        res.url().startsWith(`${WIDGET_ORIGIN}/api/chat/`) &&
        res.url().endsWith("/stream"),
      { timeout: 20000 },
    );

    await chatInput.fill("hello");
    await chatInput.press("Enter");

    let status: number;
    let captured: Response;
    try {
      captured = await streamPost;
      status = captured.status();
    } catch (err) {
      const refusals = corsRefusals(signals);
      expect(
        refusals,
        "POST /api/chat/:id/stream never completed and no CORS-policy line explains it",
      ).not.toEqual([]);
      throw err;
    }

    // Same two load-bearing assertions as arm 1: the echo the frame sent and
    // the opaque-origin allow header on the response it could read.
    expect(
      captured.request().headers()["x-widget-origin"],
      "the sandboxed frame must send the embedder origin echoed by the loader",
    ).toBe(FRONTEND_ORIGIN);
    expect(
      captured.headers()["access-control-allow-origin"],
      "a readable response must carry the opaque-origin allow header",
    ).toBe("null");

    record(
      "phase260-stream-post",
      `POST /api/chat/<id>/stream answered ${status} (license tier: ${tier})`,
    );
    // A readable response — whatever its status — is the CORS proof: 200 with
    // text/event-stream proves streaming too; a readable 401 proves only that
    // the request was not blocked. A 403 is the server's origin denial and is
    // never CORS evidence.
    expect(
      status,
      `POST /api/chat/:id/stream must be readable and not origin-denied (status ${status})`,
    ).toBeGreaterThanOrEqual(200);
    expect(
      status,
      "a 403 here is the server's origin denial, not a CORS proof",
    ).not.toBe(403);
    expect(
      corsRefusals(signals),
      "no CORS-policy line may be collected for the widget origin",
    ).toEqual([]);
  });
});

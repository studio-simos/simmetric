// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-10) — the app CSP under a REAL browser, against
 * the production build. This is the verify-work Test 1 checkpoint that the
 * phase plans declared `manual-only`: the unit tests prove the policy string,
 * but only a browser can prove the absence of runtime violations.
 *
 * `playwright.config.ts` boots the frontend with `vite preview`, which serves
 * the Nitro production `.output` on :5173 — the same artifact a deployment
 * serves. The spec:
 *  - installs a `securitypolicyviolation` collector BEFORE any page script,
 *  - loads /login (anonymous) and the chat surface (authenticated),
 *  - asserts zero enforced violations,
 *  - asserts hydration completed: `window.__APP_VERSION__` is written from a
 *    mount effect in `routes/__root.tsx`, so the server render never sets it,
 *  - asserts every executable inline script carries the SAME nonce the
 *    document's CSP header grants (TanStack Start's inline bootstrap).
 *
 * Phase 262 (PWA-01) — the same production artefact also proves the
 * installability contract: the served `manifest.webmanifest` has the two
 * icons (the 512 one maskable) and the app-base `start_url`/`scope`, and the
 * root mount effect registers the generated `/sw.js` at the app base. A real
 * browser is the only place that exercises the service-worker lifecycle; the
 * offline navigation itself stays a manual DevTools check (262-VALIDATION.md).
 */

import { test, expect } from "./fixtures";
import { FRONTEND_ORIGIN } from "./lib/endpoints";

type CspViolation = {
  directive: string;
  blockedURI: string;
  sourceFile: string;
  lineNumber: number;
  sample: string;
};

/** Installed via addInitScript, so it runs before the document's own scripts. */
const collectCspViolations = () => {
  const w = window as unknown as { __cspViolations?: CspViolation[] };
  w.__cspViolations = [];
  document.addEventListener("securitypolicyviolation", (event) => {
    w.__cspViolations?.push({
      directive: event.effectiveDirective,
      blockedURI: event.blockedURI,
      sourceFile: event.sourceFile,
      lineNumber: event.lineNumber,
      sample: event.sample,
    });
  });
};

function nonceFromCsp(csp: string | undefined): string | undefined {
  return csp ? /'nonce-([^']+)'/.exec(csp)?.[1] : undefined;
}

function readViolations(page: import("@playwright/test").Page) {
  return page.evaluate(
    () => (window as unknown as { __cspViolations?: CspViolation[] }).__cspViolations ?? [],
  );
}

function readAppVersion(page: import("@playwright/test").Page) {
  return page.evaluate(
    () => (window as unknown as { __APP_VERSION__?: string }).__APP_VERSION__ ?? null,
  );
}

/**
 * A serialisable projection of the shell-worker registration. A raw
 * `ServiceWorkerRegistration` cannot cross the `page.evaluate` boundary, so the
 * probe returns only the scope and the worker script URL the spec asserts on.
 * `active ?? installing ?? waiting` covers the first-install window, where the
 * worker exists as `installing` before it becomes active.
 */
type ShellWorkerProbe = { scope: string; scriptURL: string | null };

function readShellWorkerRegistration(
  page: import("@playwright/test").Page,
): Promise<ShellWorkerProbe | null> {
  return page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return null;
    const worker =
      registration.active ?? registration.installing ?? registration.waiting;
    return { scope: registration.scope, scriptURL: worker?.scriptURL ?? null };
  });
}

test.describe("Phase 252 — app CSP in a real browser (production build)", () => {
  test("GET /login: zero violations, hydration completes, inline scripts carry the header nonce", async ({ page }) => {
    await page.addInitScript(collectCspViolations);

    const response = await page.goto("/login");
    expect(response, "/login must answer").not.toBeNull();
    expect(new URL(page.url()).origin, "the preview build must serve the intended origin").toBe(FRONTEND_ORIGIN);
    expect(response!.status()).toBeLessThan(400);

    const csp = response!.headers()["content-security-policy"];
    expect(csp, "every SSR document must carry the enforced CSP header").toBeTruthy();
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");

    const headerNonce = nonceFromCsp(csp);
    expect(headerNonce, "the script-src must grant exactly one nonce").toBeTruthy();
    // Code review IN-01: nonceFromCsp takes the FIRST match, so count the
    // grants — the assertion above alone would accept a policy that also
    // grants a second, unrelated nonce.
    expect([...csp!.matchAll(/'nonce-[^']+'/g)], "exactly one nonce grant").toHaveLength(1);

    // Assert the nonce on the SERVED HTML, not the live DOM: TanStack Start's
    // inline streaming/bootstrap scripts are consumed and removed from the
    // document after hydration, so a post-hydration DOM query sees none.
    const html = await response!.text();
    const inlineScriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
      .map(([, attributes]) => attributes)
      .filter((attributes) => !/\bsrc=["']/i.test(attributes))
      .filter((attributes) => {
        const type = (/type=["']([^"']*)["']/i.exec(attributes)?.[1] ?? "").toLowerCase();
        return type === "" || type === "module" || type === "text/javascript";
      });
    expect(
      inlineScriptTags.length,
      "TanStack Start emits inline bootstrap script(s) in the SSR document",
    ).toBeGreaterThan(0);
    for (const attributes of inlineScriptTags) {
      const nonce = /nonce=["']([^"']+)["']/i.exec(attributes)?.[1];
      expect(nonce, `inline script tag lost its nonce: <script${attributes}>`).toBe(headerNonce);
    }

    // Hydration: the mount effect in routes/__root.tsx writes the global on
    // the client only — its presence proves React hydrated.
    await expect
      .poll(() => readAppVersion(page), {
        timeout: 15000,
        message: "client hydration must run the root mount effect",
      })
      .not.toBeNull();

    expect(await readViolations(page), "no enforced CSP violation may fire").toEqual([]);
  });

  test("authenticated chat route: zero violations", async ({ adminPage }) => {
    await adminPage.addInitScript(collectCspViolations);

    await adminPage.goto("/");
    await expect(adminPage.getByPlaceholder("Send a message...")).toBeVisible({ timeout: 20000 });

    await expect
      .poll(() => readAppVersion(adminPage), { timeout: 15000 })
      .not.toBeNull();

    expect(await readViolations(adminPage), "no enforced CSP violation may fire on a chat route").toEqual([]);
  });

  // Phase 262 (PWA-01): the production artefact, in a real browser. The
  // install prefetches the entry closure, so the registration poll gets a
  // generous budget.
  test("PWA-01: the served manifest is installable and /sw.js registers at the app base", async ({ page }) => {
    test.setTimeout(60_000);

    await page.goto("/login");

    // The root mount effect registers the generated worker; `getRegistration()`
    // is null until that promise resolves. Poll until the worker has a script.
    let registration: ShellWorkerProbe | null = null;
    await expect
      .poll(
        async () => {
          registration = await readShellWorkerRegistration(page);
          return registration !== null && registration.scriptURL !== null;
        },
        {
          timeout: 20_000,
          message: "the production build must register a shell worker with a script URL",
        },
      )
      .toBe(true);

    expect(registration, "a shell-worker registration must exist after hydration").not.toBeNull();
    expect(registration!.scriptURL, "the worker script must be the emitted /sw.js").toMatch(/\/sw\.js$/);
    expect(new URL(registration!.scriptURL!).origin, "the worker must be same-origin").toBe(
      FRONTEND_ORIGIN,
    );
    expect(registration!.scope, "the registration scope must be the app base").toBe(
      `${FRONTEND_ORIGIN}/`,
    );

    // The manifest the browser would use for installability, served by the same
    // preview artefact with the manifest media type the Nitro production server
    // also sends (`configurePreviewServer` in vite/manifest-webmanifest.ts).
    const manifestResponse = await page.request.get("/manifest.webmanifest");
    expect(manifestResponse.status(), "/manifest.webmanifest must answer 200").toBe(200);
    expect(
      manifestResponse.headers()["content-type"] ?? "",
      "the manifest must be served with its manifest media type",
    ).toContain("application/manifest+json");

    const manifest = (await manifestResponse.json()) as {
      start_url: string;
      scope: string;
      icons: Array<{ sizes: string; purpose?: string }>;
    };
    expect(manifest.start_url, "start_url is the app base").toBe("/");
    expect(manifest.scope, "scope is the app base").toBe("/");
    expect(manifest.icons, "the manifest declares exactly the two PWA icons").toHaveLength(2);
    const maskable = manifest.icons.find(({ sizes }) => sizes === "512x512");
    expect(maskable, "a 512x512 icon must exist").toBeTruthy();
    expect(maskable!.purpose ?? "", "the 512 icon must be maskable").toContain("maskable");
  });
});

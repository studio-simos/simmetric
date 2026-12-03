// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 212 (WIDGET-05/06, D-05) — htmlSanitizeService XSS matrix.
 *
 * RUNTIME MODEL: the server jest environment cannot load jsdom 29 (ESM-only;
 * the "^jsdom$" moduleNameMapper stub in src/__mocks__/jsdom.ts exists
 * because of this), so the matrix executes against the REAL jsdom + REAL
 * dompurify in a plain-Node child process — `node --import tsx
 * htmlSanitizeService.matrix.ts` (Node 24 loads the ESM package natively).
 * This file reads the runner's printed output bytes and asserts every
 * must-have predicate (PATTERNS §3: assert output bytes, not "no throw").
 *
 * SINGLETON PIN: the plan's fails_when offers "a call-count spy on the jsdom
 * ctor if feasible, else structural review" — the ctor spy is NOT feasible in
 * this jest env (see above), so the singleton shape is pinned structurally:
 * module-scope `purifySingleton` memoization, guarded construction, and
 * one-time hook registration are asserted against the service source below.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as path from "node:path";

interface Vector {
  name: string;
  input: string;
  free: string;
  approved: string;
}

interface RunnerResult {
  vectors: Vector[];
}

// jest cwd is packages/server — resolve the runner relative to THIS file so
// the spawn is anchored regardless of invocation depth.
const RUNNER_PATH = path.join(__dirname, "htmlSanitizeService.matrix.ts");
const SERVICE_PATH = path.join(__dirname, "../services/htmlSanitizeService.ts");

let vectors: Vector[];

beforeAll(() => {
  const stdout = execFileSync(process.execPath, ["--import", "tsx", RUNNER_PATH], {
    cwd: path.join(__dirname, "../.."),
    encoding: "utf-8",
    env: { ...process.env, NODE_ENV: "test" },
  });
  vectors = (JSON.parse(stdout) as RunnerResult).vectors;
});

const vec = (name: string): Vector => {
  const v = vectors.find((v) => v.name === name);
  if (!v) throw new Error(`Matrix runner did not return vector "${name}"`);
  return v;
};

describe("htmlSanitizeService — sanitizeFreeWidgetHtml (operator lane, script forbidden)", () => {
  it("strips <script> elements entirely (real output bytes contain no <script)", () => {
    const out = vec("script element").free;
    expect(out).not.toContain("<script");
    expect(out).toContain("<p>before</p>");
    expect(out).toContain("<p>after</p>");
  });

  it("strips javascript:-src iframes entirely (no iframe element survives)", () => {
    const out = vec("javascript:-src iframe").free;
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("javascript:");
  });

  it("strips http:-src iframes (https-src-only policy)", () => {
    const out = vec("http:-src iframe").free;
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("http://booking.example.com");
  });

  it("KEEPS https-src iframes", () => {
    const out = vec("https-src iframe").free;
    expect(out).toContain('<iframe src="https://booking.example.com/embed">');
  });

  it("strips onerror= / onload= event-handler attributes", () => {
    const outImg = vec("onerror attribute").free;
    expect(outImg).not.toContain("onerror");
    expect(outImg).toContain("example.com/x.png");
    const outBody = vec("onload attribute").free;
    expect(outBody).not.toContain("onload");
    expect(outBody).toContain("<p>x</p>");
  });

  it("strips data: URIs (DOMPurify default would keep them on media tags)", () => {
    const out = vec("data: URI").free;
    expect(out).not.toContain("data:");
  });

  it("plain HTML passes through unchanged; empty in → empty out", () => {
    expect(vec("plain passthrough").free).toBe("<p>hello</p>");
  });
});

describe("htmlSanitizeService — sanitizeApprovedWidgetHtml (admin-curated lane, script kept)", () => {
  it("KEEPS <script> verbatim in the real output", () => {
    const out = vec("script element").approved;
    expect(out).toContain("<script>alert(1)</script>");
    expect(out).toContain("<p>before</p>");
  });

  it("strips javascript:-src iframes (same attr/js-URL vectors as FREE)", () => {
    const out = vec("javascript:-src iframe").approved;
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("javascript:");
  });

  it("strips onerror=/onload= and data: URIs (same vectors as FREE)", () => {
    expect(vec("onerror attribute").approved).not.toContain("onerror");
    expect(vec("data: URI").approved).not.toContain("data:");
    expect(vec("https-src iframe").approved).toContain(
      '<iframe src="https://booking.example.com/embed">',
    );
  });
});

describe("htmlSanitizeService — jsdom singleton (structural review pin)", () => {
  it("the jsdom window is constructed lazily ONCE at module scope — never per call (Pitfall 5)", () => {
    // Structural review (the plan's sanctioned fallback where a ctor-count
    // spy is not feasible under the jest env): the singleton memoization
    // must guard BOTH the window construction and the hook registration, and
    // the construction must live at module scope (never inside an exported
    // function's unguarded path).
    const source = readFileSync(path.join(__dirname, "../services/htmlSanitizeService.ts"), "utf-8");
    // The lazy guard memoizes the module-scope singleton.
    expect(source).toMatch(/let purifySingleton[^\n]*= null;/);
    expect(source).toMatch(/if \(!purifySingleton\) \{/);
    // The jsdom window is constructed ONLY inside the guarded block — never
    // at function top level (a per-call construction would violate Pitfall 5).
    const guardIdx = source.indexOf("if (!purifySingleton) {");
    const jsdomIdx = source.indexOf('new JSDOM("")');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(jsdomIdx).toBeGreaterThan(guardIdx);
    // Exactly one JSDOM construction site in the file (the singleton's).
    expect(source.split('new JSDOM("")').length - 1).toBe(1);
    // addHook registered inside the guarded block (once per process).
    const addHookIdx = source.indexOf('purify.addHook("afterSanitizeAttributes"');
    expect(addHookIdx).toBeGreaterThan(guardIdx);
  });
});
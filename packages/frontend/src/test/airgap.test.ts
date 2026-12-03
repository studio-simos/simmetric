// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Relative import, not the `@` alias: `@` points at `./src`, and the scanner
// lives in `packages/frontend/scripts/`.
import { findRemoteResources, scan } from "../../scripts/airgap-check.mjs";

// Vitest runs with the package as its working directory (the RUN banner names
// packages/frontend), both under `pnpm --filter … test` and turbo. A file URL
// is useless here: Vite rewrites `import.meta.url` in the test module.
const PACKAGE_ROOT = process.cwd();

describe("air-gap scanner", () => {
  it("the shipped tree loads no remote resource from src/ or public/", () => {
    const { hits, scanned } = scan(PACKAGE_ROOT);
    expect(hits).toEqual([]);
    // Anti-vacuity (code review WR-03): `scan()` treats an absent root as zero
    // files, so a wrong cwd would make this test pass while looking at nothing.
    // The shipped tree has hundreds of sources; a handful means the root is off.
    expect(scanned).toBeGreaterThan(100);
  });

  it("a remote href is reported with its file and line", () => {
    const hits = findRemoteResources(
      "src/routes/__root.tsx",
      'const head = { rel: "stylesheet", href: "https://fonts.googleapis.com/css2" };',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      file: "src/routes/__root.tsx",
      line: 1,
      pattern: "attr-href",
    });
  });

  it("an XML namespace is not a resource load", () => {
    expect(
      findRemoteResources("public/favicon.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    ).toEqual([]);
  });

  it("a loopback loader never leaves the machine", () => {
    for (const line of [
      'loader.src = "http://localhost:3211/widget/x.js";',
      '<link href="http://127.0.0.1:3000/x.css" />',
      '.a { background: url("http://[::1]:3000/x.png"); }',
    ]) {
      expect(findRemoteResources("public/e2e-widget-host.html", line)).toEqual([]);
    }
  });

  it("a remote host on the same line as a loopback URL is still caught", () => {
    const hits = findRemoteResources(
      "public/e2e-widget-host.html",
      '<img src="http://localhost:3211/x" /><img src="https://cdn.example/x.png" />',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.pattern).toBe("attr-src");
  });

  // Code review WR-01: the bare-attribute spelling was the only form covered,
  // so a JSX prop, a template literal, a quoted CSS url() or a lowercase
  // srcset could load a remote asset while the gate stayed green.
  it.each([
    ["JSX string prop", 'const x = <img src={"https://cdn.example/x.png"} />;'],
    ["JSX template prop", "const x = <img src={`https://cdn.example/x.png`} />;"],
    ["lowercase srcset", '<img srcset="https://cdn.example/x.png 2x" />;'],
    ["template url()", ".a { background: url(`https://cdn.example/x.png`); }"],
  ])("catches a remote load written as %s", (_name, line) => {
    expect(findRemoteResources("src/routes/__root.tsx", line).length).toBeGreaterThan(0);
  });

  it("scan ignores src/test/** and *.test.* while counting the clean sources", () => {
    const root = mkdtempSync(join(tmpdir(), "airgap-test-"));
    try {
      mkdirSync(join(root, "src", "components"), { recursive: true });
      mkdirSync(join(root, "src", "test"), { recursive: true });
      writeFileSync(join(root, "src", "components", "clean.tsx"), "export const a = 1;\n");
      writeFileSync(
        join(root, "src", "components", "clean.test.tsx"),
        '<img src="https://cdn.example/x.png" />\n',
      );
      writeFileSync(
        join(root, "src", "test", "helper.ts"),
        '<img src="https://cdn.example/y.png" />\n',
      );

      const { hits, scanned } = scan(root);
      expect(hits).toEqual([]);
      expect(scanned).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

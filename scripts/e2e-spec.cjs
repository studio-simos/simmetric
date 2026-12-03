// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * e2e-spec — run ONE Playwright spec (retro 2026-10-26).
 *
 * Why this exists: `pnpm test:e2e -- e2e/<file>.spec.ts` does not filter in the
 * pnpm version this repo pins — the positional argument never reaches
 * Playwright, so the WHOLE suite runs (147 tests) and unrelated failures pollute
 * the signal. This wrapper strips the separator pnpm forwards verbatim and
 * invokes the installed Playwright CLI directly.
 *
 * Usage:
 *   pnpm test:e2e:spec e2e/plugin-real-ui.spec.ts
 *   pnpm test:e2e:spec e2e/plugin-real-ui.spec.ts --workers=1 --grep "browser"
 *
 * Deliberately NOT a general-purpose runner: no default spec, no globbing, so a
 * typo fails loud instead of silently running everything.
 */
"use strict";

const { spawnSync } = require("node:child_process");

// pnpm forwards its `--` separator verbatim; Playwright has no use for it.
const args = process.argv.slice(2).filter((arg) => arg !== "--");

if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
  process.stderr.write(
    "usage: pnpm test:e2e:spec e2e/<file>.spec.ts [playwright args]\n" +
      "  (runs exactly one spec — the plain `pnpm test:e2e -- <file>` form does not filter)\n",
  );
  process.exit(2);
}

const cli = require.resolve("@playwright/test/cli");
const result = spawnSync(process.execPath, [cli, "test", ...args], { stdio: "inherit" });

if (result.error) {
  process.stderr.write(`[e2e-spec] could not start Playwright: ${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status ?? 1);

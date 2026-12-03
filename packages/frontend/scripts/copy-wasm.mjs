#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * copy-wasm.mjs — pre-build step that lands the wasm-pack output in the
 * frontend public dir.
 *
 * Copies ONLY `packages/wasm-core/pkg/*.wasm` into `public/wasm/` so Vite
 * emits it verbatim under `<base>/wasm/…` and `src/lib/wasm-loader.ts` can
 * fetch it SAME-ORIGIN. The JS glue is bundled from source via the
 * `@wasm-core` alias, so no .js lands here; the copy is restricted to
 * `.wasm` on purpose (asking for `pkg/*` would also copy package.json,
 * README and the .d.ts files into the public output).
 *
 * Fails the build when the wasm binary is missing — the loader has no
 * fallback (design Q6=b), so shipping a bundle without the binary would
 * break client-side scanning silently.
 *
 * `--if-present` relaxes that for `vite dev`: a developer without a wasm-pack
 * build keeps booting (the loader reports `wasm-load-failed` and consumers
 * render the localized error state), and `public/wasm/` is left untouched.
 *
 * Usage: node packages/frontend/scripts/copy-wasm.mjs [--if-present]
 * Exit 0 = public/wasm holds exactly the .wasm files (or --if-present with no
 * build) · Exit 1 = missing build without --if-present.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG_DIR = path.join(PACKAGE_ROOT, "..", "wasm-core", "pkg");
const OUT_DIR = path.join(PACKAGE_ROOT, "public", "wasm");

const IF_PRESENT = process.argv.includes("--if-present");

const wasmFiles = existsSync(PKG_DIR) ? readdirSync(PKG_DIR).filter((name) => name.endsWith(".wasm")) : [];

if (wasmFiles.length === 0) {
  if (IF_PRESENT) {
    console.warn(
      "no .wasm found in packages/wasm-core/pkg — skipping the copy. Run `pnpm wasm:build` for WASM-backed client-side DLP.",
    );
    process.exit(0);
  }
  console.error("no .wasm found in packages/wasm-core/pkg — run `pnpm --filter @simmetric-chat/wasm-core wasm:build` first.");
  process.exit(1);
}

// Start from a clean dir so a stale binary from an older crate never ships.
rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

for (const name of wasmFiles) {
  cpSync(path.join(PKG_DIR, name), path.join(OUT_DIR, name));
}

// Post-condition: the public dir holds wasm binaries and nothing else.
const landed = readdirSync(OUT_DIR);
for (const name of landed) {
  if (!name.endsWith(".wasm") || !statSync(path.join(OUT_DIR, name)).isFile()) {
    console.error(`unexpected non-wasm entry in public/wasm: ${name}`);
    process.exit(1);
  }
}

console.log(`copied ${landed.join(", ")} -> public/wasm/ (same-origin loader target).`);

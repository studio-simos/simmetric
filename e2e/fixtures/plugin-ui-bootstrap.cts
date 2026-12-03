// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-kmj — `tsx -r` bootstrap for the TB-05 delivery E2E.
 *
 * Spawned as `tsx -r <this file> src/index.ts`: Node requires this module
 * INSIDE the child BEFORE the server entry boots, so the loader's
 * `__pluginResolver` seam (pluginLoaderCore.ts) is overridden before any
 * `createPluginLoader` reads it. The same mechanism the Phase-180
 * `enterpriseMockBootstrap.ts` fixture establishes — no production env-var
 * read exists, the injection is an argument of the spawned command only.
 *
 * The extension is `.cts`, not `.ts`: the repository root declares
 * `"type": "module"`, so a plain `.ts` under `e2e/` is ESM and `--require`
 * cannot preload it. `.cts` is CommonJS by definition, which is what the
 * `-r` preload and a synchronous `require` need.
 *
 * Two arms:
 *  - `TB05_MODE=community` → EVERY loader resolve throws the community
 *    MODULE_NOT_FOUND no-op (pluginLoaderCore's community arm). Deterministic
 *    on a machine where the private sibling is linked, which would otherwise
 *    resolve successfully and load the real package.
 *  - default (licensed) → ONLY the enterprise loader resolves to the fake
 *    plugin. The SaaS and web-studio loaders deliberately keep the community
 *    no-op: they accept disjoint apiVersions ([2] / [3]), so handing them the
 *    apiVersion-1 fake would fail loud and kill the boot. A community checkout
 *    legitimately has neither package installed.
 */

const path = require("path") as typeof import("path");

const HERE: string = __dirname;

/** The loader whose contract the fixture plugin implements. */
const FIXTURE_LOADER = "enterprise";

function moduleNotFound(specifier: string): Error & { code?: string } {
  const err = new Error(`Cannot find module '${specifier}'`) as Error & { code?: string };
  err.code = "MODULE_NOT_FOUND";
  return err;
}

const corePath = path.resolve(HERE, "../../packages/server/src/services/pluginLoaderCore");
const { __pluginResolver } = require(corePath) as {
  __pluginResolver: {
    resolve(specifier: string): string;
    load(modulePath: string): unknown;
  };
};

const COMMUNITY = process.env.TB05_MODE === "community";

__pluginResolver.resolve = (specifier: string): string => {
  // Community arm: nothing is installed — the loader logs its info-level
  // no-op and mounts neither the modules route nor any asset route.
  if (COMMUNITY) throw moduleNotFound(specifier);
  // Licensed arm: only the owning loader sees the fixture.
  if (specifier.split("/").pop() !== FIXTURE_LOADER) throw moduleNotFound(specifier);
  return path.resolve(HERE, "plugin-ui-fake.cjs");
};

__pluginResolver.load = (modulePath: string): unknown => require(modulePath);

export {};

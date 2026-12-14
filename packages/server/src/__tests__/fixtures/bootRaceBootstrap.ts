// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * bootRaceBootstrap.ts — `tsx -r` preload for bootRace.integration.test.ts
 * (Phase 31, FLOW-02 / D-07).
 *
 * Spawned as `npx tsx -r <this file> <server entry>`: Node requires this
 * module BEFORE `index.ts` boots, INSIDE the child process. It does three
 * things, all test-only:
 *
 *  1. Injects a boot delay so the pre-bind window is wide enough to observe
 *     from outside. The delay is applied to `prisma.$connect()` — the FIRST
 *     awaited step of the boot chain (services/bootServer.ts), before the
 *     port is bound (D-01).
 *  2. Overrides the loader's `__pluginResolver` seam so the enterprise loader
 *     loads the sibling mock plugin (`bootRaceMockPlugin.cjs`) which mounts a
 *     public probe route. The SaaS and web-studio loaders are deliberately
 *     reported as "not installed" (MODULE_NOT_FOUND) so the child boots as a
 *     community build with exactly ONE loader-mounted route, independent of
 *     which optional plugin packages happen to be linked on the machine.
 *  3. Reads NO env var to enable itself. It is inert unless preloaded; no
 *     production code imports it or knows it exists (T-31-14).
 *
 * Why the `$connect` property patch: on this Prisma build `$connect` is an
 * OWN instance property, not a `PrismaClient.prototype` method, and the app's
 * singleton is the tenant-scope EXTENDED client (`utils/prisma.ts`). The
 * prototype assignment below is kept as the documented primary seam (it is
 * inert on this build); the observed delay comes from patching the `$connect`
 * property on the module's default export, which is the SAME object the boot
 * chain receives through `createBootDependencies()`.
 *
 * No production hook exists: the delay and the probe route live only here,
 * loaded via `-r` in tests (mirrors enterpriseMockBootstrap.ts, Phase 180
 * PUB-02).
 */

// @ts-nocheck — fixture preloaded by tsx; it patches runtime objects on
// purpose and is never part of the compiled server surface.

const path = require("path");

const BOOT_DELAY_MS = 1500;
let delayConsumed = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Apply the injected boot delay exactly once, whichever seam fires first. */
async function applyBootDelay(): Promise<void> {
  if (delayConsumed) return;
  delayConsumed = true;
  await sleep(BOOT_DELAY_MS);
}

// --- 1. Primary (documented) seam: patch the PrismaClient prototype. -------
// Inert on this Prisma build ($connect is an instance property), retained as
// the first attempt the plan prescribes and as a guard for a future version
// that moves the method onto the prototype.
const { PrismaClient } = require("@prisma/client");
const originalProtoConnect = PrismaClient.prototype.$connect;
PrismaClient.prototype.$connect = async function patchedProtoConnect(
  this: unknown,
  ...args: unknown[]
): Promise<void> {
  await applyBootDelay();
  if (typeof originalProtoConnect === "function") {
    await originalProtoConnect.apply(this, args);
  }
};

// --- 2. Observed seam: patch $connect on the app's singleton. -------------
// Requiring utils/prisma constructs the SAME singleton the boot chain uses
// (CJS module cache); assigning the property on its default export is visible
// to `createBootDependencies()`.
const prismaModule = require("../../utils/prisma");
const prismaClient = prismaModule.default ?? prismaModule.prisma;
const originalConnect = prismaClient.$connect.bind(prismaClient);
prismaClient.$connect = async function patchedClientConnect(
  ...args: unknown[]
): Promise<void> {
  await applyBootDelay();
  return originalConnect(...args);
};

// --- 3. Loader seam: mock enterprise, report the other plugins uninstalled. -
const loaderPath = path.resolve(__dirname, "../../services/enterpriseLoader");
const { __pluginResolver } = require(loaderPath);

const MOCK_PLUGIN_PATH = path.resolve(__dirname, "./bootRaceMockPlugin.cjs");
const originalResolve = __pluginResolver.resolve.bind(__pluginResolver);

function moduleNotFound(specifier: string): never {
  const err = new Error(`Cannot find module '${specifier}'`);
  err.code = "MODULE_NOT_FOUND";
  throw err;
}

// Same two-step contract as production (D-05): resolve -> load. Enterprise
// gets the mock; SaaS and web-studio take the community "not installed"
// no-op path even on a machine where those packages are linked, so the proof
// never depends on optional plugin builds.
__pluginResolver.resolve = (specifier: string): string => {
  if (specifier === "@simmetric-chat/enterprise") return MOCK_PLUGIN_PATH;
  if (specifier === "@simmetric-chat/saas" || specifier === "@simmetric-chat/web-studio") {
    return moduleNotFound(specifier);
  }
  return originalResolve(specifier);
};
__pluginResolver.load = (modulePath: string): unknown => require(modulePath);

export {};

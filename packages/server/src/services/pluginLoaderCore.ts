// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 186 (SAAS-05, D-02) — shared plugin loader core.
 *
 * The SINGLE loader machinery (resolver seam + ctx factory + fail-loud
 * arms + bookkeeping) extracted VERBATIM from `enterpriseLoader.ts`
 * (Phase 140). Both the enterprise loader and the Phase-186 SaaS loader
 * are thin facades over `createPluginLoader` — zero duplication of the
 * resolve → require → register sequence (SC-2).
 *
 * Decision citations carried from the extraction source
 * (140-CONTEXT.md / 186-CONTEXT.md):
 *  - D-05 (140): two-step require.resolve → require (never collapse —
 *    collapsing is fail-open; a broken install must not be mistaken
 *    for "not installed")
 *  - D-06 (140): community no-op logs at info level with "community" + "no-op"
 *  - D-07 (140): register() throws → logger.error + process.exit(1)
 *    (fail-loud, NOT fail-open — a broken install cannot silently degrade
 *    to community and hide the outage from a paying customer)
 *  - D-02 (186): the ctx factory (buildPluginContext) is SHARED — both
 *    loaders hand their plugin the SAME ctx surface.
 *  - D-03 (186): apiVersion acceptance is PER-LOADER (`acceptedApiVersions`)
 *    — enterpriseLoader accepts [1], saasLoader requires [2]. The shared
 *    `API_VERSION` const (now 2) is the SAAS gate only; a loader that
 *    compared against the const post-bump would exit(1) every real
 *    enterprise install (Pitfall 1).
 *  - Per-loader registries (186, Pattern 4 / Pitfall 2): the schedulers
 *    Map + shutdownCallbacks array are created INSIDE createPluginLoader
 *    so each loader's teardown drains independently (reverse teardown
 *    SaaS-before-enterprise per D-10).
 */

import path from "node:path";
import fs from "node:fs";
import type { Express, Request, RequestHandler, Response } from "express";
import { logger } from "../utils/logger";
import prisma, { prismaUnscoped } from "../utils/prisma";
import { getEnv } from "../config/env";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { getLicenseInfo, isFeatureEnabled as isLicenseFeatureEnabled } from "./licenseService";
import { getEffectivePermissions, isAdmin } from "../utils/auth";
import {
  FRONTEND_SLOTS,
  frontendModuleEntrySchema,
  frontendSlotSchema,
  pluginFrontendManifestSchema,
  type FeatureFlag,
  type FrontendModuleEntry,
  type PluginContext,
  type PluginFrontendManifest,
  type PluginScheduler,
  type MinimalPrismaClient,
  type AuditLog,
  type AuditLogEvent,
  type ConfigKeyValidator,
  type PluginSkillDefinition,
} from "@simmetric-chat/shared";
import { setAuditLogDelegate } from "./eventLogService";
// Phase 145 (Pitfall 1): alias import to avoid the name collision between
// the `ctx.registerConfigKeyValidator` method (defined on the ctx object
// literal below) and the community `registerConfigKeyValidator` export.
// The alias mirrors the Phase 144 `setAuditLogDelegate` → `registerAuditLogWriter`
// pattern. Without the alias, `registerConfigKeyValidator(fn)` inside the
// ctx method body would be a recursive self-call (stack overflow at boot).
import { registerConfigKeyValidator as addConfigKeyValidator } from "./systemConfigService";
// Phase 147 (Pitfall 1 — same alias pattern as Phase 145): alias import to
// avoid the name collision between the `ctx.overrideFeatureLimit` method
// (defined on the ctx object literal below) and the community
// `setLimitOverride` export. The alias `addLimitOverride` mirrors the
// Phase 145 `addConfigKeyValidator` convention. Without the alias, a future
// rename of the ctx method to `setLimitOverride` would produce a recursive
// self-call (stack overflow at boot).
import { setLimitOverride as addLimitOverride } from "./licenseService";
// Phase 186 (SAAS-05, D-06 — Pitfall 3 alias convention): a real v2 hook
// forward (the first of two — `registerTenantProvisioner` joins it in
// Phase 2 saas-plugin D-13). `ctx.registerQuotaEnforcer(fn)` (defined on
// the ctx object literal in buildSaaSPluginContext below) must NOT call an
// import of the same name — a body calling `setQuotaEnforcer` via an import
// named `setQuotaEnforcer` would be a recursive self-call (stack overflow
// at boot, Phase 145 Pitfall 1 recurrence). Alias-imported as
// `addQuotaEnforcer`, mirroring `addConfigKeyValidator` / `addLimitOverride`.
import { setQuotaEnforcer as addQuotaEnforcer } from "../middleware/license";
// Phase 2 saas-plugin (D-13 — Pitfall 3 alias convention): the SECOND real
// v2 hook forward. `ctx.registerTenantProvisioner(p)` must NOT call an
// import of the same name — recursive self-call (Phase 145 Pitfall 1
// recurrence). Alias-imported as `addTenantProvisioner`, mirroring
// `addQuotaEnforcer`.
import { setTenantProvisioner as addTenantProvisioner } from "./tenantProvisionerRegistry";
// Phase 4 saas-plugin (D-01 — Pitfall 3 alias convention): the THIRD real
// v2 hook forward. `ctx.registerBillingProvider(p)` must NOT call an import
// of the same name — recursive self-call (Phase 145 Pitfall 1 recurrence).
// Alias-imported as `addBillingProvider`, mirroring `addQuotaEnforcer` /
// `addTenantProvisioner`.
import { setBillingProvider as addBillingProvider } from "./billingProviderRegistry";
// Phase 11 (TEAM-06 — D-02/D-03, Pitfall 3 alias convention): the tenant
// active-organization resolver slot. `ctx.registerTenantResolver(r)` must NOT
// call an import of the same name — recursive self-call (Phase 145 Pitfall 1
// recurrence). Alias-imported as `addTenantResolver`, mirroring
// `addBillingProvider` / `addTenantProvisioner`. Unlike the provisioning slot,
// this one HAS a core consumer (`resolveOrgFor`).
import { setTenantResolver as addTenantResolver } from "./tenantResolverRegistry";
// Phase 12 (AUTH-04 — D-01, Pitfall 3 alias convention): the login-guard slot.
// `ctx.registerLoginGuard(g)` must NOT call an import of the same name —
// recursive self-call (Phase 145 Pitfall 1 recurrence). Alias-imported as
// `addLoginGuard`, mirroring `addTenantResolver`. The slot's consumer is
// `authService.login` (one consult point, fail-closed per D-04).
import { setLoginGuard as addLoginGuard } from "./loginGuardRegistry";
// Phase 13 GDPR (D-12, Pitfall 3 alias convention): the tenant-data purger
// slot. `ctx.registerTenantDataPurger(consume)` must NOT call an import of the
// same name — recursive self-call at boot (Phase 145 Pitfall 1 recurrence).
// The SETTER is alias-imported as `addTenantDataPurger`; the forward reads the
// slot back through `getTenantDataPurger()`. The core BUILDS the purger once
// per ctx build and fills the slot before the ctx is returned (closure only —
// no query, no I/O at construction).
import {
  getTenantDataPurger,
  setTenantDataPurger as addTenantDataPurger,
} from "./tenantDataPurgerRegistry";
// Phase 13 GDPR (D-12): the core BUILDS the purger (its FK order, storage,
// collector and auth-cache eviction) — the loader only constructs it (closure
// only, no query, no I/O) and fills the slot.
import { createTenantDataPurger } from "./tenantDataPurger";
import { getStorageProvider } from "./storageProvider";
// Phase 18 (D-277 — Pitfall 3 alias convention): the plugin builtin-skill
// seam. `ctx.registerSkill(skill)` must NOT call an import of the same name —
// that would be a recursive self-call (Phase 145 Pitfall 1 recurrence).
// Alias-imported as `addPluginSkill`, mirroring `addConfigKeyValidator` /
// `addQuotaEnforcer` / `addTenantProvisioner` / `addBillingProvider`.
import { registerSkill as addPluginSkill } from "../agent/skills";
import type { AgentSkillDefinition } from "../agent/skills";
// quick 261026-l47 (TB-02 — Pitfall 3 alias convention): the billing-stamp
// slot. `ctx.registerBilledCostStamper(fn)` must NOT call an import of the
// same name — recursive self-call (Phase 145 Pitfall 1 recurrence).
// Alias-imported as `addBilledCostStamper`, mirroring `addBillingProvider`.
// `getBilledCostStamper` reads the same slot back for the teardown ownership
// guard.
import {
  setBilledCostStamper as addBilledCostStamper,
  getBilledCostStamper,
} from "./billedCostStamperRegistry";
import type {
  SaaSPluginContext,
  QuotaEnforcer,
  BillingProvider,
  BilledCostStamper,
  PlanResolver,
  TenantProvisioner,
  TenantResolver,
  LoginGuard,
  TenantDataPurger,
  UpgradeHandler,
  UpgradeMatch,
  WebStudioPluginContext,
} from "@simmetric-chat/shared";
// Phase 1 (web-studio spike, CORE-01): type-only — the dispatcher module is
// never loaded by this file at runtime, only its route shape is reused.
import type { UpgradeRoute } from "./upgradeDispatcher";

/**
 * Per-loader registry bundle (Phase 186, Pattern 4 / Pitfall 2). One
 * bundle per created loader — `createPluginLoader` owns it, the ctx
 * methods close over it, and `shutdown()` drains ONLY this bundle so
 * `shutdownSaaSPlugin()` / `shutdownEnterprisePlugin()` are independently
 * sequenceable (D-10 reverse teardown).
 */
export interface PluginRegistries {
  /** Registered schedulers — stopped during graceful shutdown. */
  schedulers: Map<string, PluginScheduler>;
  /** Registered onShutdown callbacks — invoked during graceful shutdown. */
  shutdownCallbacks: Array<() => void | Promise<void>>;
  /**
   * Phase 1 (web-studio spike, CORE-01): registered upgrade routes, drained in
   * the same per-loader bundle as the two registries above. Per-loader for the
   * same reason (Pitfall 2): one loader's teardown must never drain another
   * loader's routes.
   */
  upgradeRoutes: UpgradeRoute[];
  /**
   * quick 261026-27y (TB-05): UI units declared by this loader's plugin,
   * keyed by entry id. Per-loader for the same reason as the slices above —
   * a plugin's disposer can never touch another loader's entries.
   */
  frontendModules: Map<string, FrontendModuleEntry>;
  /**
   * quick 261026-27y (TB-05): static asset prefixes this loader's plugin
   * registered, prefix → absolute resolved directory. Drained by the same
   * teardown as the rest of the bundle.
   */
  assetMounts: Map<string, string>;
  /**
   * quick 261026-l47 (TB-02): the billed-cost stamper THIS loader's plugin
   * registered, if any — the ownership record for teardown (the module slot in
   * billedCostStamperRegistry.ts is what the run finalizers read). OPTIONAL on
   * purpose: the partial `PluginRegistries` literals in existing tests stay
   * valid (`undefined` reads as "this loader registered nothing"), so the seam
   * is additive for every in-repo caller. A loader may only clear the module
   * slot while it still points at the function recorded here, or an unload
   * would steal a newer loader's registration.
   */
  billedCostStamper?: BilledCostStamper | null;
}

/** The single same-origin asset prefix — never an origin, never a CDN. */
const FRONTEND_ASSETS_BASE = "/api/plugin-assets";

/** Prefix shape a plugin may claim (`/api/plugin-assets/<namespace>`). */
const ASSET_PREFIX_PATTERN = /^\/api\/plugin-assets\/[a-z0-9][a-z0-9._-]*$/;

/**
 * Resolve + load seam (D-05 two-step). Production uses the real
 * `require.resolve` → `require(resolvedPath)` pair. Tests override these
 * to simulate "not installed" (resolve throws MODULE_NOT_FOUND) and
 * "broken install" (load throws) without needing the real package on disk.
 *
 * The two-step is NEVER collapsed into a single `require(name)` try/catch:
 * that would conflate "not installed" with "broken install" and silently
 * degrade a paying customer's broken enterprise install to community
 * (fail-open — exactly what D-07 forbids).
 */
interface PluginResolver {
  resolve(specifier: string): string;
  load(modulePath: string): unknown;
}

/** @internal — exported for test injection only. */
export const __pluginResolver: PluginResolver = {
  resolve(specifier: string): string {
    // Branch-free since Phase 180 (PUB-02): the Phase-146 test-mock env-var
    // redirect was removed from production code. Subprocess tests that
    // need a mock plugin inject via the `tsx -r` bootstrap fixture
    // (__tests__/fixtures/enterpriseMockBootstrap.ts) which overrides this
    // resolver in the child before boot — no production env-var read
    // remains.
    return require.resolve(specifier);
  },
  load(modulePath: string): unknown {
    return require(modulePath);
  },
};

/**
 * Per-loader loader options (Phase 186 — RESEARCH Pattern 1). The two
 * loaders differ ONLY in these fields: `name` (log prefix), `specifier`
 * (hardcoded module id — never operator/config input, T-186-02),
 * `acceptedApiVersions` (per-loader acceptance, D-03), and `buildContext`
 * (the shared factory, + the v2 hooks for SaaS).
 */
export interface PluginLoaderOptions {
  /** Loader name — log prefix (e.g. "enterprise" | "saas"). */
  name: string;
  /** Hardcoded plugin package specifier (never operator/config input). */
  specifier: string;
  /**
   * apiVersion values this loader accepts (D-03 per-loader check).
   * Hardcoded per loader — NEVER the shared `API_VERSION` const
   * (Pitfall 1: after the contract bump to 2, a `[API_VERSION]` here
   * would exit(1) every real enterprise install declaring apiVersion 1).
   */
  acceptedApiVersions: number[];
  /**
   * Optional display label for the package-name-bearing log strings
   * (defaults to `name`). The enterprise strings say "no enterprise
   * package found" / "Enterprise package found but failed to load";
   * the SaaS loader passes `label: "SaaS"` so its strings read
   * "no SaaS package found" / "SaaS package found but failed to load".
   */
  label?: string;
  /** Build the PluginContext handed to `plugin.register(ctx)`. */
  buildContext: (app: Express, registries: PluginRegistries) => PluginContext;
  /**
   * Phase 202 (D-04): optional managed-registry fallback resolver —
   * mirrors the two-step PluginResolver shape (resolve(specifier) →
   * load(modulePath)). ABSENT (native enterprise/SaaS loaders) ⇒
   * byte-identical Phase-186 behavior (P2: never downgraded to fail-soft).
   */
  managedResolver?: PluginResolver;
  /**
   * Phase 202 (D-03 fail-soft): "fail-loud" (default) keeps every
   * process.exit(1) arm byte-identically (native callers that omit this
   * option are unaffected); "fail-soft" (managed rows) records the failure
   * + continues boot — the row carries the lastError, never the process.
   */
  failureMode?: "fail-loud" | "fail-soft";
  /**
   * Phase 202 (PLGM-03, D4/D6): per-loader license gate — invoked AFTER
   * probe/apiVersion acceptance and BEFORE register. The gate is CALLER-OWNED
   * (P3): the managed loader passes it ONLY for licenseMode=platform rows;
   * none/self rows never get a gate, so resolvePluginLicense is never
   * consulted for them. A refusal throws LicenseGateError so the caller
   * distinguishes "not licensed" (row stays INSTALLED — never loaded, never
   * failed, D4) from a hard load failure. Native loaders never pass a gate →
   * byte-identical behavior (P2).
   */
  licenseGate?: () => Promise<{ ok: boolean; reason: string }>;
}

/**
 * Phase 202 (PLGM-03, D4): thrown by the loadPlugin license-gate hook when
 * the caller-owned gate refuses the row. NEVER reaches the fail-loud/fail-soft
 * exit/record arms — the managed loader catches this class FIRST and keeps
 * the row installed (a not-licensed plugin is not a failure, D4/D6).
 */
export class LicenseGateError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`license gate refused (${reason})`);
    this.name = "LicenseGateError";
    this.reason = reason;
  }
}

/** A loader created by `createPluginLoader` — load at boot, shutdown reverse. */
export interface PluginLoader {
  loadPlugin(app: Express): Promise<void>;
  /**
   * Graceful teardown for THIS loader's registries.
   *
   * Phase 2 (CORE-02, D-05): `budgetMs` is the caller-owned slice of the
   * core's global 5 s shutdown cap. Omitted → 5000, byte-identical to the
   * Phase 146 behavior for enterprise/SaaS (neither passes an argument).
   * The webstudio facade passes `WEBSTUDIO_TEARDOWN_BUDGET_MS` so a single
   * hanging plugin callback can never consume the whole outer budget and
   * starve `prisma.$disconnect()`.
   */
  shutdown(budgetMs?: number): Promise<void>;
  /**
   * Phase 1 (web-studio spike, CORE-01): the upgrade routes this loader's
   * plugin registered. Read-only — the boot sequencer collects them to decide
   * whether the `'upgrade'` listener is needed at all.
   */
  getUpgradeRoutes(): readonly UpgradeRoute[];
  /**
   * quick 261026-27y (TB-05): the UI units this loader's plugin declared,
   * in registration order. Read-only — the module-level collector merges all
   * loaders (creation order) and applies cross-plugin first-wins.
   */
  getFrontendModules(): readonly FrontendModuleEntry[];
  /**
   * quick 261026-27y (TB-05): the asset mounts this loader's plugin
   * registered (prefix → resolved absolute directory). Read-only.
   */
  getAssetMounts(): ReadonlyMap<string, string>;
}

/**
 * Phase 186 (D-02) — the SHARED ctx factory. Both loaders call this SAME
 * factory, so the ctx surface is identical for enterprise and SaaS
 * (CONTEXT.md specifics: "due plugin, una superficie"). Extracted VERBATIM
 * from `enterpriseLoader.ts:167-284` — every comment carrying a decision
 * ID is preserved byte-for-byte.
 *
 * `registries` defaults to a fresh bundle; `createPluginLoader` always
 * passes its own so the ctx's registerScheduler/onShutdown methods close
 * over the OWNING loader's registries (per-loader teardown, D-10).
 */
export function buildPluginContext(
  app: Express,
  registries: PluginRegistries = {
    schedulers: new Map(),
    shutdownCallbacks: [],
    upgradeRoutes: [],
    frontendModules: new Map(),
    assetMounts: new Map(),
    billedCostStamper: null,
  },
): PluginContext {
  return {
    app,
    // PrismaClient is structurally compatible but lacks the loose string
    // index signature MinimalPrismaClient declares (it has typed model
    // accessors instead). Cast through unknown to satisfy the contract —
    // the enterprise plugin accesses models via the index signature.
    prisma: prisma as unknown as MinimalPrismaClient,
    logger,
    env: getEnv() as unknown as Record<string, unknown>,
    licenseInfo: getLicenseInfo(),
    // CR-05 (quick 261120-x45): the LIVE feature predicate. `licenseInfo`
    // above is a BOOT SNAPSHOT; the core's `getLicenseInfo()` replaces its
    // module-level cache on runtime expiry and on DB-driven rotation, so only
    // this forward sees a mid-runtime change. Delegating to
    // `licenseService.isFeatureEnabled` keeps the plugin's live read identical
    // to the core's own `requireFeature` gate. The wrapper keeps the shared
    // signature `(flag: string) => boolean` and is the ONE cast site (the
    // contract deliberately does not depend on the core's `FeatureFlag` union).
    isFeatureEnabled: (flag: string) => isLicenseFeatureEnabled(flag as FeatureFlag),
    // Phase 10 (D-135.a): capability flag for the per-call actor claim seam.
    // A read of the already-parsed env — no network call, no boot effect when
    // the secret is absent (the plugin then reports the missing capability).
    agentActorSeam: Boolean(getEnv().WEBSTUDIO_AGENT_CLAIM_SECRET),
    mountProtected(pathOrRouter: string | unknown, routerArg?: unknown): void {
      // Phase 143 (Finding 1) overload: mountProtected(router) → /api/enterprise
      // (default, backward-compatible with Phase 142 health route);
      // mountProtected("/api/sso", router) → /api/sso (explicit path).
      // D-07: apply community authMiddleware before the plugin's router. The
      // core owns auth (it has authMiddleware + JWT_SECRET); the plugin owns
      // the route handler. Hitting any enterprise route without a valid
      // Authorization header returns 401 (SC-4).
      //
      // CR-05 (185-05, T-185-21): the TENANT slot sits BETWEEN auth and the
      // plugin router (authMiddleware → tenantContextMiddleware → router,
      // D-09). Enterprise routers cannot import community middleware — this
      // loader is the ONLY seam — so without the slot here, req.organizationId
      // stayed undefined on every enterprise surface: requireFeatureLimit's
      // D-07 guard 404ed every request (backup creation hard-broken for
      // paying customers) and tenant-model reads ran unscoped. The tenant
      // middleware resolves the org from the JWT principal's live membership
      // (D-01) and opens the ALS run, so enterprise requireFeatureLimit
      // counting and scoped reads work identically to community routes.
      const path = typeof pathOrRouter === "string" ? pathOrRouter : "/api/enterprise";
      const router = typeof pathOrRouter === "string"
        ? routerArg as unknown as import("express").Router
        : pathOrRouter as unknown as import("express").Router;
      // quick 261026-27y (TB-05): the module manifest decorator sits on the
      // ONE protected mount seam, between the tenant slot and the plugin
      // router. It is a no-op (immediate next()) when nothing registered UI,
      // so a community build's protected surface is unchanged.
      app.use(path, authMiddleware, tenantContextMiddleware, withFrontendManifest(), router);
    },
    mountPublic(pathOrRouter: string | unknown, routerArg?: unknown): void {
      // Phase 143 (Finding 1) overload: mountPublic(router) → /api/enterprise
      // (default — standardized; the Phase 142 hardcoded `/api/sso` was the
      // Finding 1 bug); mountPublic("/api/auth", router) → /api/auth (explicit
      // path for SAML/OIDC callbacks, SCIM with own Bearer auth).
      // mountPublic: NO authMiddleware (unauthenticated — SAML/OIDC callbacks
      // are IdP-initiated; SCIM applies its own scimAuth Bearer token).
      //
      // Tenant-slot posture (CR-05, 185-05): NO tenant slot — DOCUMENTED
      // auth-tier exception (D-02 style). IdP-initiated SAML/OIDC callbacks
      // have NO principal yet (the callback itself CREATES the session), and
      // SCIM applies its own Bearer auth — there is no principal to resolve
      // an org from, and a tenant slot here would fail-closed 404 every
      // IdP round-trip. Enterprise surfaces mounted through mountPublic are
      // auth-tier surfaces, not tenant-tier surfaces.
      const path = typeof pathOrRouter === "string" ? pathOrRouter : "/api/enterprise";
      const router = typeof pathOrRouter === "string"
        ? routerArg as unknown as import("express").Router
        : pathOrRouter as unknown as import("express").Router;
      app.use(path, router);
    },
    // Phase 143 capabilities: core-owned auth/crypto delegated to the plugin.
    // The enterprise package can only import @simmetric-chat/shared; it
    // cannot import the community authService/encryptionService. Use require()
    // to avoid circular-import risk (both are community-internal modules the
    // loader already imports transitively). Cites D-02 + RESEARCH Open Q 3.
    generateToken(userId: string): string {
      const { generateToken } = require("./authService") as { generateToken: (userId: string) => string };
      return generateToken(userId);
    },
    // Phase 213 (D-05): core-owned visibility resolver delegated to the
    // plugin. The enterprise event-logs route scopes its reads through this
    // member — same lazy-require delegate idiom as generateToken/decrypt
    // above (the enterprise package cannot import community services; the
    // loader owns the seam). Resolved PER REQUEST — no caching (the
    // Pitfall-9 revocation contract).
    async getVisibilityScope(
      actorId: string,
      user: unknown,
    ): Promise<{ visibleUserIds: string[] | null }> {
      const { getVisibilityScope } = require("./visibilityScopeService") as {
        getVisibilityScope: (
          actorId: string,
          user: unknown,
        ) => Promise<{ visibleUserIds: string[] | null }>;
      };
      return getVisibilityScope(actorId, user);
    },
    decrypt(ciphertext: string): string {
      const { decrypt } = require("./encryptionService") as { decrypt: (ciphertext: string) => string };
      return decrypt(ciphertext);
    },
    encrypt(plaintext: string): string {
      const { encrypt } = require("./encryptionService") as { encrypt: (plaintext: string) => string };
      return encrypt(plaintext);
    },
    // Phase 193 (LDAP-03 — RESEARCH Pitfall 4 option b): core-owned
    // auth-cache eviction delegated to the plugin. Same lazy-require
    // delegate idiom as generateToken/decrypt above (the enterprise
    // package cannot import community services; the loader owns the
    // seam). Non-blocking: invalidateAuthCache never throws (Redis
    // failures are logged inside authService), so the forward is a
    // plain await.
    async invalidateAuthCache(userId: string): Promise<void> {
      const { invalidateAuthCache } = require("./authService") as {
        invalidateAuthCache: (userId: string) => Promise<void>;
      };
      await invalidateAuthCache(userId);
    },
    // Phase 193 (LDAP-03 — RESEARCH Open Question 1 option b): delegates
    // to createPersonalWorkspace (Phase 189 substrate). The three args
    // are forwarded verbatim; a PersonalWorkspaceConflictError thrown by
    // the service propagates to the enterprise caller as a thrown Error
    // (the enterprise JIT arm catches and maps it to the uniform
    // failure arm).
    provisionPersonalWorkspace(
      userId: string,
      workspaceName: string,
      organizationId: string,
    ): Promise<unknown> {
      const { createPersonalWorkspace } = require("./personalWorkspaceService") as {
        createPersonalWorkspace: (
          userId: string,
          workspaceName: string,
          organizationId: string,
        ) => Promise<unknown>;
      };
      return createPersonalWorkspace(userId, workspaceName, organizationId);
    },
    registerScheduler(name: string, scheduler: PluginScheduler): void {
      registries.schedulers.set(name, scheduler);
      // Start immediately (RESEARCH Finding 2) — the loader runs at boot,
      // after prisma.$connect, so the scheduler can safely hit the DB.
      void Promise.resolve(scheduler.start()).catch((err: unknown) => {
        logger.error(`[enterprise] Scheduler "${name}" failed to start`, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    },
    onShutdown(fn: () => void | Promise<void>): void {
      registries.shutdownCallbacks.push(fn);
    },
    // quick 261026-27y (TB-05): additive, OPTIONAL UI seam (see the
    // PluginContext docblocks). The entry is validated here — the core never
    // trusts a plugin-supplied shape. Same id within one plugin REPLACES the
    // previous entry; the disposer removes exactly the entry this call
    // stored and is idempotent (a re-registration that replaced it makes the
    // stale disposer a no-op).
    registerFrontendModule(entry: FrontendModuleEntry): () => void {
      const slotCheck = frontendSlotSchema.safeParse(entry?.slot);
      if (!slotCheck.success) {
        throw new Error(
          `[plugin] registerFrontendModule: unknown slot "${String((entry as { slot?: unknown } | null)?.slot)}"`,
        );
      }
      const parsed = frontendModuleEntrySchema.safeParse(entry);
      if (!parsed.success) {
        const reason = parsed.error.issues.map((issue) => issue.message).join("; ");
        throw new Error(
          `[plugin] registerFrontendModule: invalid entry "${String(entry?.id)}": ${reason}`,
        );
      }
      const stored = parsed.data;
      registries.frontendModules.set(stored.id, stored);

      return (): void => {
        if (registries.frontendModules.get(stored.id) === stored) {
          registries.frontendModules.delete(stored.id);
        }
      };
    },
    // quick 261026-27y (TB-05): additive, OPTIONAL asset mount. The prefix is
    // constrained to the plugin's own namespace under the single
    // `/api/plugin-assets` base (no `..`, no `//`, no trailing slash) and the
    // directory is resolved and stat-checked once, at registration.
    mountPluginAssets(pathPrefix: string, dir: string): void {
      if (!ASSET_PREFIX_PATTERN.test(pathPrefix)) {
        throw new Error(
          `[plugin] mountPluginAssets: prefix must match /api/plugin-assets/<namespace> (got "${pathPrefix}")`,
        );
      }
      if (registries.assetMounts.has(pathPrefix)) {
        throw new Error(`[plugin] mountPluginAssets: prefix already registered "${pathPrefix}"`);
      }
      const resolvedDir = path.resolve(dir);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolvedDir);
      } catch {
        throw new Error(`[plugin] mountPluginAssets: directory not found for "${pathPrefix}"`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`[plugin] mountPluginAssets: not a directory for "${pathPrefix}"`);
      }
      registries.assetMounts.set(pathPrefix, resolvedDir);
    },
    // D-11 (Phase 144): registerAuditLogWriter — called by enterprise
    // register(ctx) to inject the enterprise audit writer into the community
    // logEvent() shim. Forwards to setAuditLogDelegate(fn) in eventLogService.ts.
    registerAuditLogWriter(fn: (event: AuditLogEvent) => Promise<void>): void {
      setAuditLogDelegate(fn);
    },
    // D-01 (Phase 145): registerConfigKeyValidator — called by enterprise
    // register(ctx) to inject the branding config-key validator into the
    // community updateSettings() loop. Forwards to the community setter
    // (alias import — Pitfall 1). Same IoC shape as registerAuditLogWriter.
    registerConfigKeyValidator(fn: ConfigKeyValidator): void {
      addConfigKeyValidator(fn);
    },
    // quick 261026-l47 (TB-02): billing-stamp IoC. Records the stamper on the
    // OWNING bundle (so teardown can prove ownership) AND publishes it to the
    // module slot the six ledger write sites read. Plain overwrite — same
    // single-slot semantics as registerBillingProvider / registerQuotaEnforcer /
    // registerTenantProvisioner (the alias import is Pitfall 3).
    registerBilledCostStamper(fn: BilledCostStamper): void {
      registries.billedCostStamper = fn;
      addBilledCostStamper(fn);
    },
    // D-10 (Phase 144): replace the throwing stub with the real AuditLog
    // interface. The enterprise register(ctx) sets this field with its
    // implementation; the community loader initializes it as a placeholder.
    // The community logEvent() shim does NOT use ctx.auditLog — it delegates
    // via registerAuditLogWriter (D-11).
    auditLog: undefined as unknown as AuditLog,
    // D-01 (Phase 147 — EPA-07): real override resolver. Forwards to the
    // community `setLimitOverride` setter via the alias import
    // (`addLimitOverride` — Phase 145 Pitfall 1 pattern). The module-level
    // `limitOverrides` map lives in `licenseService.ts` (D-03 — beside
    // `getFeatureLimit` for zero-indirection reads); `getFeatureLimit()`
    // consults the map FIRST (D-01). Reactive revocation: `clearLimitOverrides()`
    // runs at the START of `initLicense()` and in `getLicenseInfo()`'s
    // runtime-expiry branch (SC-1). Signature byte-identical to Phase 140
    // D-02 — no shared version bump (D-11).
    overrideFeatureLimit(flag: string, value: number): void {
      addLimitOverride(flag, value);
    },

    // Phase 247 (D-13): chat-connector extension seams for third-party
    // plugins — the mirror of overrideFeatureLimit's alias-import delegation.
    // Neither member has an in-tree consumer: the four community adapters are
    // registered by the explicit initConnectors() boot call, and the
    // community Discord gateway feeds the messageRouter directly. A plugin
    // using these members lands in the same community-side registry/pipeline
    // (which import the agent orchestrator/filter chain — unimportable across
    // the boundary). Lazy require at call time (same circular-import-safe
    // idiom as generateToken/decrypt). SaaS inherits both via the
    // buildSaaSPluginContext spread.
    registerChatConnectorAdapter(platform: string, adapter: unknown): void {
      const { registerAdapter } = require("./connectors/registry") as {
        registerAdapter: (platform: string, adapter: unknown) => void;
      };
      registerAdapter(platform, adapter);
    },
    async handleChatConnectorInbound(connector: unknown, message: unknown): Promise<void> {
      const { handleIncomingMessage } = require("./connectors/messageRouter") as {
        handleIncomingMessage: (connector: unknown, message: unknown) => Promise<void>;
      };
      return handleIncomingMessage(connector, message);
    },
  };
}

/**
 * Phase 186 (SAAS-05, D-01/D-02/D-06/D-07) — the v2 SaaS ctx wrapper.
 *
 * Spreads the SHARED `buildPluginContext(app, registries)` output (the SaaS
 * plugin receives the FULL enterprise-identical surface — Pitfall 8 parity,
 * "due plugin, una superficie") and adds the 5 v2 members typed as
 * `SaaSPluginContext`:
 *
 *  - `registerQuotaEnforcer` (D-06): a real forward — delegates to
 *    the `setQuotaEnforcer` single-slot registry in middleware/license.ts
 *    (alias-imported as `addQuotaEnforcer` — Pitfall 3). `requireFeatureLimit`
 *    consults the registry AFTER the core 402 arm (core deny wins).
 *  - `registerTenantProvisioner` (Phase 2 saas-plugin D-13): the SECOND
 *    real forward — delegates to the `setTenantProvisioner` single-slot
 *    registry in services/tenantProvisionerRegistry.ts (alias-imported as
 *    `addTenantProvisioner` — Pitfall 3). Replaces the Phase 186 throwing
 *    stub: wiring the plugin's signup journey against the stub would
 *    exit(1) the platform at boot. NO core consumer in v0.1 — Phase 4's
 *    billing-service consumes the slot via `getTenantProvisioner()`.
 *  - `registerBillingProvider` (Phase 4 saas-plugin D-01): the THIRD real
 *    forward — delegates to the `setBillingProvider` single-slot registry
 *    in services/billingProviderRegistry.ts (alias-imported as
 *    `addBillingProvider` — Pitfall 3). Replaces the Phase 186 D-07
 *    throwing stub: the plugin's Phase-4 register() wires LemonSqueezy
 *    against this hook. NO core consumer in v0.1 — the plugin's own
 *    services consume the slot via `getBillingProvider()`.
 *  - `registerTenantResolver` (Phase 11 TEAM-06 D-02/D-03): the FOURTH real
 *    forward — delegates to the `setTenantResolver` single-slot registry in
 *    services/tenantResolverRegistry.ts (alias-imported as
 *    `addTenantResolver` — Pitfall 3). The tenant middleware's
 *    `resolveOrgFor` consults the slot after the API-key arm and before the
 *    first-live-membership arm; a null answer or a throw falls through.
 *    Optional/additive: absent registration keeps resolution byte-identical.
 *  - `registerLoginGuard` (Phase 12 AUTH-04 D-01): the FIFTH real forward —
 *    delegates to the `setLoginGuard` single-slot registry in
 *    services/loginGuardRegistry.ts (alias-imported as `addLoginGuard` —
 *    Pitfall 3). `authService.login` consults the slot at ONE point, between
 *    the disabled check and the token mint; a throw is converted to the
 *    typed `mfa_unavailable` refusal (D-04 fail-closed, deliberately NOT the
 *    Phase 11 resolver's fall-through posture). Optional/additive: absent
 *    registration keeps the login response byte-identical.
 *  - `getSessionUser` (Phase 12 Q-01): lazy-require delegate to
 *    `authService.getSessionUser` (the `generateToken` idiom) returning the
 *    exact `user` payload `login` returns, or null for an absent user.
 *  - `registerTenantDataPurger` (Phase 13 GDPR D-12/D-28): the core hands
 *    its pre-built `TenantDataPurger` to the plugin's consumer callback
 *    synchronously at boot (the core owns the FK order, storage, collector
 *    and auth-cache eviction — the plugin cannot implement them). Reads the
 *    `getTenantDataPurger()` slot; an empty slot is a build-order defect
 *    (one error, no consumer call). Optional/additive: an absent member
 *    means erase stays UNAVAILABLE on the plugin side.
 *  - `registerPlanResolver` (D-07): registry-style stub — throws
 *    synchronously "not wired until Parte II". A stub that returns instead
 *    of throwing is a silent no-op (Pitfall 5); the resolver is consumed
 *    directly by the plugin (Phase 3) — no core consumption.
 *  - `issueTenantLicense` (D-04): rejects "not wired until Parte II" — NO
 *    private-key env read and NO signing code in core; the real RS256
 *    implementation is Parte II plugin infra.
 */
export function buildSaaSPluginContext(
  app: Express,
  registries: PluginRegistries = {
    schedulers: new Map(),
    shutdownCallbacks: [],
    upgradeRoutes: [],
    frontendModules: new Map(),
    assetMounts: new Map(),
    billedCostStamper: null,
  },
): SaaSPluginContext {
  const base = buildPluginContext(app, registries);
  // Phase 13 GDPR (D-12): build the ONE tenant-data purger and fill its
  // single slot BEFORE the ctx is returned — `registerTenantDataPurger`
  // reads the slot synchronously, and the plugin's `register(ctx)` runs right
  // after this factory returns. Construction is closure-only: no query, no
  // I/O, no provider resolution (T-13-15 / closure-only construction).
  //
  // The UNEXTENDED client is deliberate: the erase runs outside the request
  // ALS and the Q-02 predicate must see memberships in OTHER organizations
  // (the tenant-scoped singleton would AND-merge the active org into that
  // read and could anonymise a user still live elsewhere — T-13-18).
  addTenantDataPurger(
    createTenantDataPurger({
      prisma: prismaUnscoped,
      getStorageProvider,
      getEnv,
      // Lazy require per call — the same circular-import-safe idiom as the
      // ctx's own invalidateAuthCache member (authService imports prisma).
      invalidateAuthCache: async (userId: string): Promise<void> => {
        const { invalidateAuthCache } = require("./authService") as {
          invalidateAuthCache: (userId: string) => Promise<void>;
        };
        await invalidateAuthCache(userId);
      },
      logger,
    }),
  );
  return {
    ...base,
    // Phase 11 (TEAM-06 — D-02/D-03): the SaaS-only, unextended client for
    // cross-org reads. The base `prisma` is tenant-scope-extended (it
    // AND-merges the active organization into OrganizationMember reads),
    // which would hide a second membership and make a switch target invisible.
    // Kept out of the base context so enterprise/web-studio keep the scoped
    // client.
    prismaUnscoped: prismaUnscoped as unknown as MinimalPrismaClient,
    registerBillingProvider(provider: BillingProvider): void {
      // Phase 4 saas-plugin (D-01): real forward into the
      // services/billingProviderRegistry.ts single-slot registry (replaces
      // the Phase 186 D-07 throwing stub — a registration against the stub
      // would exit(1) the platform at boot). Alias import — Pitfall 3. NO
      // core consumer in v0.1; the plugin's own services consume the slot
      // via getBillingProvider(). Plain overwrite + null-reset semantics,
      // byte-identical to the quota/provisioner slots.
      addBillingProvider(provider);
    },
    registerQuotaEnforcer(enforcer: QuotaEnforcer): void {
      // D-06: real forward into the middleware/license.ts registry (the
      // consumption point consults it when the core count passes). Alias
      // import — Pitfall 3.
      addQuotaEnforcer(enforcer);
    },
    registerPlanResolver(_resolver: PlanResolver): void {
      throw new Error("not wired until Parte II");
    },
    registerTenantProvisioner(provisioner: TenantProvisioner): void {
      // Phase 2 saas-plugin (D-13): real forward into the
      // services/tenantProvisionerRegistry.ts single-slot registry (replaces
      // the Phase 186 throwing stub — a registration against the stub would
      // exit(1) the platform at boot). Alias import — Pitfall 3. NO core
      // consumer in v0.1; Phase 4's billing-service consumes the slot via
      // getTenantProvisioner().
      addTenantProvisioner(provisioner);
    },
    registerTenantResolver(resolver: TenantResolver): void {
      // Phase 11 (TEAM-06 D-02/D-03): real forward into the
      // services/tenantResolverRegistry.ts single-slot registry. Alias
      // import — Pitfall 3. The slot's consumer is the tenant middleware's
      // resolveOrgFor (a null answer or a throw falls through).
      addTenantResolver(resolver);
    },
    registerLoginGuard(guard: LoginGuard): void {
      // Phase 12 (AUTH-04 D-01): real forward into the
      // services/loginGuardRegistry.ts single-slot registry. Alias import —
      // Pitfall 3. The slot's ONE consumer is authService.login, between the
      // disabledAt check and the token mint. A throw is NOT swallowed: it is
      // converted to the typed mfa_unavailable refusal (D-04 fail-closed).
      addLoginGuard(guard);
    },
    registerTenantDataPurger(consume: (purger: TenantDataPurger) => void): void {
      // Phase 13 GDPR (D-12/D-28): the core OWNS the destructive callable
      // (its FK order, storage keys, collector URL/secret, auth-cache
      // eviction) — the plugin cannot import any of it, so the loader HANDS
      // the pre-built purger to the plugin's consumer synchronously at boot.
      // The getter (not a same-named local) is what makes the forward
      // non-recursive (T-13-15). A null slot here is a BUILD-ORDER defect —
      // the purger is filled in this very function before the ctx is
      // returned — so it is an error, not a silent no-op.
      const purger = getTenantDataPurger();
      if (purger === null) {
        logger.error(
          "[plugin-loader] tenant data purger slot is empty — consumer not called (build-order defect)",
        );
        return;
      }
      consume(purger);
    },
    getSessionUser(userId: string): Promise<unknown | null> {
      // Phase 12 (Q-01): lazy-require delegate in the exact generateToken
      // idiom (circular-import safety). Returns the same `user` payload
      // login returns, composed once by authService.composeSession.
      const { getSessionUser } = require("./authService") as {
        getSessionUser: (id: string) => Promise<unknown | null>;
      };
      return getSessionUser(userId);
    },
    issueTenantLicense(
      _organizationId: string,
      _plan: string,
      _expiresAt: Date,
    ): Promise<string> {
      return Promise.reject(new Error("not wired until Parte II"));
    },
  };
}

/**
 * Phase 2 (CORE-02) — the web-studio v3 ctx wrapper.
 *
 * The latent-by-design knip tag (named here without its leading sigil so
 * knip's tag parser does not read this note as a live tag) was removed when
 * the `webstudio` facade landed (`services/webstudioLoader.ts`):
 * `buildWebStudioPluginContext` now HAS a caller and `collectUpgradeRoutes()`
 * has a real consumer, so the tag's premise ("shipped ahead of its loader")
 * is no longer true.
 *
 * Phase 1 (web-studio risk spike, CORE-01) — the v3 ctx wrapper.
 *
 * Spreads the SHARED `buildPluginContext(app, registries)` output (the web
 * studio plugin receives the full enterprise-identical surface, same parity
 * rule as `buildSaaSPluginContext`) and adds the two v3 members:
 * `registerUpgradeHandler(match, handler)` and `registerSkill(skill)`.
 *
 * `signature-decision.md` recorded `signature: match`, so BOTH forms are part
 * of the contract and both branches below must stay:
 *  - a `string` is a boundary-aware pathname prefix and must start with `/`
 *    (a relative prefix silently matches nothing);
 *  - a function is a predicate over the whole `IncomingMessage`, which is what
 *    lets the primary preview design (`preview-<id>.<host>`) route on `Host`.
 *
 * Returns the disposer for the registration, in the same IoC shape as
 * `onShutdown`: the route lives in the OWNING loader's registry, so a plugin
 * that unregisters cannot touch another loader's routes.
 */
export function buildWebStudioPluginContext(
  app: Express,
  registries: PluginRegistries = {
    schedulers: new Map(),
    shutdownCallbacks: [],
    upgradeRoutes: [],
    frontendModules: new Map(),
    assetMounts: new Map(),
    billedCostStamper: null,
  },
): WebStudioPluginContext {
  const base = buildPluginContext(app, registries);
  return {
    ...base,
    registerUpgradeHandler(match: UpgradeMatch, handler: UpgradeHandler): () => void {
      if (typeof match === "string") {
        // A prefix that does not start with "/" can never match a parsed
        // pathname — fail loud at registration instead of silently routing
        // nothing at runtime.
        if (!match.startsWith("/")) {
          throw new Error("[webstudio] registerUpgradeHandler: match must start with '/'");
        }
      } else if (typeof match !== "function") {
        throw new Error(
          "[webstudio] registerUpgradeHandler: match must be a path prefix or a predicate",
        );
      }

      const route: UpgradeRoute = { match, handler };
      registries.upgradeRoutes.push(route);

      return (): void => {
        const index = registries.upgradeRoutes.indexOf(route);
        if (index >= 0) {
          registries.upgradeRoutes.splice(index, 1);
        }
      };
    },
    registerSkill(skill: PluginSkillDefinition): void {
      // D-277 / T-18-01: the reserved `webstudio-` namespace is a HARD gate at
      // the ctx boundary. A plugin must never be able to claim a community
      // skill name, and the rejection must happen BEFORE the registry is
      // touched — the test proves the map stays unchanged after a refusal.
      if (!skill.name.startsWith("webstudio-")) {
        throw new Error("[webstudio] registerSkill: name must start with 'webstudio-'");
      }
      // The shared contract is structural on purpose (shared must not import
      // the server's types); this adapter is the one place the two meet.
      addPluginSkill(skill as unknown as AgentSkillDefinition);
    },
  };
}

/**
 * Phase 1 (web-studio spike, CORE-01): every loader created by
 * `createPluginLoader`, in creation order.
 *
 * There is deliberately no per-loader map here: the boot sequencer asks ONE
 * question ("did anything register an upgrade route?") and the per-loader
 * registries above stay the only owners of the routes themselves.
 */
const allLoaders: PluginLoader[] = [];

/**
 * Phase 1 (web-studio spike, CORE-01): flat view of every registered upgrade
 * route across all loaders, in loader creation order.
 *
 * `attachUpgradeDispatcher` is called with this and installs NO listener when
 * it is empty — which is what keeps a community build byte-identical.
 */
export function collectUpgradeRoutes(): UpgradeRoute[] {
  return allLoaders.flatMap((loader) => loader.getUpgradeRoutes());
}

/** Duplicate ids already warned about — one warn per process, not per request. */
const warnedFrontendDuplicates = new Set<string>();

/**
 * quick 261026-27y (TB-05): flat view of every declared frontend module
 * across all loaders, in loader creation order.
 *
 * Cross-plugin semantics live HERE, not in the per-loader registration:
 *  - a duplicate entry id keeps the FIRST loader's entry (creation order) and
 *    warns once;
 *  - the aggregate is ordered `order` ascending with an `id` tie-break, so
 *    two plugins cannot disagree about position.
 *
 * An empty result is the community signal: the manifest block is absent and
 * no asset route is mounted.
 */
export function collectFrontendRegistrations(): FrontendModuleEntry[] {
  const seen = new Map<string, FrontendModuleEntry>();
  for (const loader of allLoaders) {
    for (const entry of loader.getFrontendModules()) {
      if (seen.has(entry.id)) {
        if (!warnedFrontendDuplicates.has(entry.id)) {
          warnedFrontendDuplicates.add(entry.id);
          logger.warn("[plugin-frontend] duplicate frontend module id — keeping the first registration", {
            id: entry.id,
            ignoredPluginId: entry.pluginId,
          });
        }
        continue;
      }
      seen.set(entry.id, entry);
    }
  }
  return Array.from(seen.values()).sort(compareFrontendEntries);
}

/**
 * quick 261026-27y (TB-05): flat view of every asset mount across all
 * loaders, in loader creation order. A prefix can belong to only one loader
 * (the per-loader registry rejects a duplicate within a plugin); across
 * loaders the first creation wins.
 */
export function collectAssetMounts(): Map<string, string> {
  const mounts = new Map<string, string>();
  for (const loader of allLoaders) {
    for (const [prefix, dir] of loader.getAssetMounts()) {
      if (!mounts.has(prefix)) mounts.set(prefix, dir);
    }
  }
  return mounts;
}

/** Ascending `order`, ties broken by `id` — the one aggregate ordering rule. */
function compareFrontendEntries(a: FrontendModuleEntry, b: FrontendModuleEntry): number {
  const orderDelta = (a.order ?? 0) - (b.order ?? 0);
  if (orderDelta !== 0) return orderDelta;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Boundary-aware same-origin check: `/api/plugin-assets/ns` or under it. */
function isUnderPrefix(moduleUrl: string, prefix: string): boolean {
  return moduleUrl === prefix || moduleUrl.startsWith(`${prefix}/`);
}

/**
 * quick 261026-27y (TB-05): build the per-caller manifest block.
 *
 * Filtering is SERVER-SIDE and per request (the manifest is a hint, never the
 * gate — T-27y-03/T-27y-04):
 *  - `permission`: admins pass everything; otherwise the caller's effective
 *    permission set must contain it;
 *  - `feature`: a declared flag must be enabled for the current license;
 *  - `moduleUrl`: must be root-relative AND under a registered asset mount —
 *    a foreign origin is rejected and logged, so the air-gap invariant holds
 *    even if a plugin lies.
 *
 * Returns `undefined` when nothing survives: the caller then emits the exact
 * original body (no `frontend` key).
 */
function buildFrontendManifest(
  actorId: string | null,
  user: unknown,
): PluginFrontendManifest | undefined {
  const registered = collectFrontendRegistrations();
  if (registered.length === 0) return undefined;

  const prefixes = Array.from(collectAssetMounts().keys());
  const knownSlots = new Set<string>(FRONTEND_SLOTS);
  const admin = isAdmin(user);
  const permissions = admin ? null : getEffectivePermissions(user);

  const visible: FrontendModuleEntry[] = [];
  for (const entry of registered) {
    if (!knownSlots.has(entry.slot)) {
      logger.warn("[plugin-frontend] dropping entry with an unknown slot", {
        id: entry.id,
        slot: entry.slot,
      });
      continue;
    }
    if (!entry.moduleUrl.startsWith("/") || !prefixes.some((prefix) => isUnderPrefix(entry.moduleUrl, prefix))) {
      logger.warn("[plugin-frontend] dropping entry whose moduleUrl is not under a registered same-origin prefix", {
        id: entry.id,
        moduleUrl: entry.moduleUrl,
        actorId,
      });
      continue;
    }
    if (entry.permission && permissions !== null && !permissions.includes(entry.permission)) {
      continue;
    }
    if (entry.feature && !isLicenseFeatureEnabled(entry.feature)) {
      continue;
    }
    visible.push(entry);
  }

  if (visible.length === 0) return undefined;

  visible.sort(compareFrontendEntries);
  const manifest: PluginFrontendManifest = {
    seamVersion: 1,
    assetsBase: FRONTEND_ASSETS_BASE,
    modules: visible,
  };

  // Internal invariant: the builder must emit exactly the contract shape. A
  // failure here is a core bug, so degrade to absence rather than ship a
  // malformed block.
  if (!pluginFrontendManifestSchema.safeParse(manifest).success) {
    logger.error("[plugin-frontend] built manifest failed contract validation — omitting the block");
    return undefined;
  }
  return manifest;
}

/**
 * quick 261026-27y (TB-05): the manifest decorator mounted at the protected
 * mount seam.
 *
 * Community hot path: with no registration it calls `next()` immediately and
 * never touches `res`. When a plugin registered UI, it patches `res.json` for
 * the current response only and attaches the `frontend` block to a body that
 * already carries a `modules` array — every other body passes through
 * untouched.
 *
 * The asset cookie is minted together with the manifest (only when a manifest
 * survives filtering): a signed, HttpOnly, same-origin cookie scoped to the
 * asset prefix, so a browser `import()` can fetch plugin chunks without a
 * token in the URL. The Bearer auth path stays as the fallback.
 */
export function withFrontendManifest(): RequestHandler {
  return (req: Request, res: Response, next) => {
    if (collectFrontendRegistrations().length === 0) {
      next();
      return;
    }

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const carriesModules =
        body !== null &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        Array.isArray((body as { modules?: unknown }).modules);
      if (!carriesModules) return originalJson(body);

      const manifest = buildFrontendManifest(req.userId ?? null, req.user);
      if (!manifest) return originalJson(body);

      const sessionExpiry = getEnv().SESSION_EXPIRY;
      res.cookie("plugin_assets", JSON.stringify({ u: req.userId ?? null, e: Date.now() + sessionExpiry }), {
        signed: true,
        httpOnly: true,
        sameSite: "strict",
        path: FRONTEND_ASSETS_BASE,
        maxAge: sessionExpiry,
        // `Secure` rides the REQUEST's own transport: a TLS-fronted deployment
        // (with `trust proxy` configured) gets the attribute, while a LAN /
        // plain-HTTP / air-gapped deployment keeps working. Never hardcode it
        // and never key it off NODE_ENV — the transport is the fact we have.
        // `u` in the payload is INFORMATIONAL only; authorization rides the
        // signature + expiry (see pluginAssets.ts), never the user field.
        secure: req.secure,
      });
      return originalJson({ ...(body as Record<string, unknown>), frontend: manifest });
    }) as Response["json"];

    next();
  };
}

/**
 * Optionally load the plugin package named by `options.specifier` and
 * register it against the server's PluginContext. Async because
 * `plugin.register(ctx)` may return a Promise (future SSO init / backup
 * bootstrap). The fail-loud sequence is the VERBATIM `enterpriseLoader.ts`
 * :106-297 machinery with `name` interpolated into every log string
 * (D-09 — the SaaS loader copies the enterprise semantics by construction).
 */
export function createPluginLoader(options: PluginLoaderOptions): PluginLoader {
  // Per-loader registries (Pitfall 2): created per LOADER (closure state),
  // not module-level — each loader's shutdown drains only its own bundle.
  const registries: PluginRegistries = {
    schedulers: new Map(),
    shutdownCallbacks: [],
    upgradeRoutes: [],
    frontendModules: new Map(),
    assetMounts: new Map(),
    billedCostStamper: null,
  };

  const name = options.name;
  const label = options.label ?? options.name;
  const Label = label.charAt(0).toUpperCase() + label.slice(1);

  async function loadPlugin(app: Express): Promise<void> {
    // Phase 202 (D-04/D-03): the managed path swaps the resolver for the
    // managed chain (rides the SAME two-step PluginResolver seam shape —
    // NEVER collapsed; pluginLoaderCore.ts:104-107). Native callers
    // (managedResolver absent) get byte-identical Phase-186 behavior (P2).
    const resolver = options.managedResolver ?? __pluginResolver;
    const failSoft = options.failureMode === "fail-soft";
    let modulePath: string;
    try {
      modulePath = resolver.resolve(options.specifier);
    } catch (resolveErr: unknown) {
      const code = (resolveErr as { code?: string })?.code;
      if (code === "MODULE_NOT_FOUND") {
        // D-06: community build — info level, "community" + "no-op".
        logger.info(
          `[${name}] Community build — no ${label} package found (no-op)`,
          { reason: "MODULE_NOT_FOUND" },
        );
        return;
      }
      // Any other resolve error is fail-loud — never fail-open. Managed rows
      // (fail-soft) record the failure and let boot continue (D-03).
      logger.error(`[${name}] Failed to resolve ${label} package`, {
        error: resolveErr instanceof Error ? resolveErr.message : String(resolveErr),
        code,
      });
      if (failSoft) {
        throw new Error(`[${name}] resolve failed: ${resolveErr instanceof Error ? resolveErr.message : String(resolveErr)}`, { cause: resolveErr });
      }
      process.exit(1);
      return; // unreachable, keeps TS happy
    }

    let pluginModule: unknown;
    try {
      pluginModule = resolver.load(modulePath);
    } catch (loadErr: unknown) {
      // D-07: broken install (ERR_REQUIRE_ESM, SyntaxError, etc.) — fail-loud.
      // Managed rows (fail-soft) record + continue (D-03).
      logger.error(`[${name}] ${Label} package found but failed to load`, {
        error: loadErr instanceof Error ? loadErr.message : String(loadErr),
      });
      if (failSoft) {
        throw new Error(`[${name}] load failed: ${loadErr instanceof Error ? loadErr.message : String(loadErr)}`, { cause: loadErr });
      }
      process.exit(1);
      return;
    }

    // The plugin package exports its plugin as the default export.
    // Support both `module.exports = plugin` and
    // `module.exports = { __esModule: true, default: plugin }`.
    const plugin = (
      pluginModule && typeof pluginModule === "object" && "default" in (pluginModule as Record<string, unknown>)
        ? (pluginModule as { default: { apiVersion?: number; register?: (ctx: PluginContext) => void | Promise<void> } }).default
        : (pluginModule as { apiVersion?: number; register?: (ctx: PluginContext) => void | Promise<void> })
    );

    if (!plugin || typeof plugin.register !== "function") {
      logger.error(`[${name}] ${Label} package did not export a valid plugin (missing register)`, {});
      if (failSoft) {
        throw new Error(`[${name}] missing register`);
      }
      process.exit(1);
      return;
    }

    // D-03 (186): runtime apiVersion check, PER LOADER. Compile-time-only is
    // insufficient — a mismatched package must fail loud at boot. The
    // acceptance list is hardcoded per loader (enterprise [1], SaaS [2]) —
    // NEVER the shared API_VERSION const (Pitfall 1).
    const declaredVersion = plugin.apiVersion;
    if (declaredVersion === undefined || !options.acceptedApiVersions.includes(declaredVersion)) {
      logger.error(`[${name}] API version mismatch`, {
        expected: options.acceptedApiVersions.join("|"),
        got: plugin.apiVersion,
      });
      if (failSoft) {
        throw new Error(`[${name}] apiVersion mismatch (expected ${options.acceptedApiVersions.join("|")}, got ${String(declaredVersion)})`);
      }
      process.exit(1);
      return;
    }

    const ctx: PluginContext = options.buildContext(app, registries);

    // Phase 202 (PLGM-03, D4/D6): the per-loader license gate — AFTER
    // probe/apiVersion acceptance, BEFORE register. Caller-owned (P3): only
    // the managed loader passes it, and only for licenseMode=platform rows.
    // A refusal throws LicenseGateError (NOT the fail-loud/fail-soft arms —
    // the gate sits before the register try/catch and propagates untouched):
    // the managed loader catches it and keeps the row installed (D4), so a
    // not-licensed plugin is never recorded as failed, never loaded, and
    // never registers.
    if (options.licenseGate) {
      const verdict = await options.licenseGate();
      if (!verdict.ok) {
        logger.warn(`[${name}] license gate — skipping register`, {
          reason: verdict.reason,
        });
        throw new LicenseGateError(verdict.reason);
      }
    }

    try {
      await plugin.register(ctx);
      logger.info(`[${name}] Plugin registered successfully`);
    } catch (registerErr: unknown) {
      // D-07: fail-loud. NEVER catch-and-continue to community — that
      // would silently strip a paying customer's enterprise features.
      // Managed rows (fail-soft) record + continue (D-03): the row carries
      // the lastError, the boot continues, the process never exits.
      logger.error(`[${name}] Plugin registration failed`, {
        error: registerErr instanceof Error ? registerErr.message : String(registerErr),
      });
      if (failSoft) {
        throw new Error(`[${name}] register failed: ${registerErr instanceof Error ? registerErr.message : String(registerErr)}`, { cause: registerErr });
      }
      process.exit(1);
    }
  }

  /**
   * Graceful shutdown — stop plugin schedulers and invoke onShutdown
   * callbacks. MUST be called BEFORE `prisma.$disconnect()` so plugin
   * teardown can still hit the DB (RESEARCH Finding 2). Enforced by
   * `__tests__/bootOrder.test.ts`.
   *
   * Phase 146 (D-03 — SC-2): each `scheduler.stop()` and each `onShutdown`
   * callback is wrapped in a `Promise.race([fn, timeout])` so a single
   * hanging teardown cannot block the rest of the shutdown sequence. The
   * existing 5s outer cap in `gracefulShutdown`
   * (`shutdownSequence.ts` — `Promise.race([shutdownSequence, timeout])`)
   * stays as the container-runtime grace-period hard limit.
   *
   * Phase 2 (CORE-02, D-05): `budgetMs` is the caller-owned slice of that
   * outer cap (default 5000 keeps enterprise/SaaS byte-identical — neither
   * passes an argument). Without it the per-item cap EQUALED the global cap,
   * so one pending callback consumed the whole budget and
   * `prisma.$disconnect()` was never reached.
   *
   * Phase 2 (WR-02): the slice is a deadline for the WHOLE drain, not a
   * per-item allowance. `remaining()` recomputes the budget left, so N
   * pending callbacks can never consume N × `budgetMs` (the documented
   * invariant "a pending callback can consume at most the slice, never the
   * core's whole 5 s cap" was false under per-item budgeting). The losing
   * timer is cleared in `finally`, so a resolved shutdown leaves no armed
   * timer keeping the event loop alive.
   */
  async function shutdown(budgetMs: number = 5000): Promise<void> {
    const deadline = Date.now() + budgetMs;
    const remaining = (): number => Math.max(0, deadline - Date.now());

    /** Run one teardown step under whatever is LEFT of the shared budget. */
    const runWithinBudget = async (step: () => void | Promise<void>): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(step),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, remaining());
          }),
        ]);
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    };

    for (const [schedulerName, scheduler] of registries.schedulers) {
      try {
        await runWithinBudget(() => scheduler.stop());
      } catch (err: unknown) {
        logger.warn(`[${name}] Scheduler "${schedulerName}" failed to stop cleanly`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    registries.schedulers.clear();

    for (const cb of registries.shutdownCallbacks) {
      try {
        await runWithinBudget(cb);
      } catch (err: unknown) {
        logger.warn(`[${name}] onShutdown callback failed`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    registries.shutdownCallbacks.length = 0;

    // Phase 1 (web-studio spike, CORE-01): drain this loader's upgrade routes.
    // A route has no start/stop lifecycle of its own — the `'upgrade'`
    // listener is removed by `detachUpgradeDispatcher()` in the boot
    // sequencer BEFORE `prisma.$disconnect()` — so the per-item try/catch is
    // here for the same reason as the callbacks above: a future per-route
    // teardown hook joins this loop without changing its shape, and one bad
    // route can never abort the rest of the drain.
    for (const route of registries.upgradeRoutes) {
      try {
        // Nothing to release per route today; the entry is dropped below.
        void route;
      } catch (err: unknown) {
        logger.warn(`[${name}] Upgrade route failed to drain`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    registries.upgradeRoutes.length = 0;

    // quick 261026-27y (TB-05): drain the UI seam with the same per-loader
    // bundle. No per-entry lifecycle exists — the manifest and the asset route
    // are read from these maps per request — so clearing is the whole drain.
    registries.frontendModules.clear();
    registries.assetMounts.clear();

    // quick 261026-l47 (TB-02): release the billing-stamp slot with the same
    // per-loader drain. The identity guard is REQUIRED — a shut-down loader must
    // never wipe a NEWER loader's registration (the slot is module-level and
    // single-slot, unlike the maps above). The bundle's own record is dropped
    // unconditionally so a second shutdown is a no-op.
    if (
      registries.billedCostStamper != null &&
      getBilledCostStamper() === registries.billedCostStamper
    ) {
      addBilledCostStamper(null);
    }
    registries.billedCostStamper = null;
  }

  const loader: PluginLoader = {
    loadPlugin,
    shutdown,
    getUpgradeRoutes: (): readonly UpgradeRoute[] => registries.upgradeRoutes,
    getFrontendModules: (): readonly FrontendModuleEntry[] =>
      Array.from(registries.frontendModules.values()),
    getAssetMounts: (): ReadonlyMap<string, string> => registries.assetMounts,
  };

  // Phase 1 (web-studio spike, CORE-01): the boot sequencer collects routes
  // from here (there is no other loader registry in the core). Registered
  // before the return so a loader that fails to load still contributes its
  // (empty) route list — a failed load registers nothing.
  allLoaders.push(loader);

  return loader;
}
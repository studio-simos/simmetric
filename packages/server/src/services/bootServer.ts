// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 31 (FLOW-02) — the awaited pre-bind boot chain.
 *
 * Extracted from index.ts so the bind order is runtime-testable without a DB
 * (D-05/D-06). Every DB/seed/loader/mount step is injectable via `deps`
 * (defaults come from `createBootDependencies()`); the function ends by calling
 * `server.listen(...)` — the ONLY bind in the process (D-01).
 *
 * The chain stays awaited and sequential: the TCP port is not opened until
 * connect, the seeds, the license steps, the four loaders, the asset routes,
 * the upgrade dispatcher, the LDAP composite and mountCatchAlls have all
 * completed (D-01). `mountCatchAlls` is injected (it is defined in index.ts) to
 * avoid a circular import.
 *
 * Fail-loud lives in the CALLER (index.ts): a pre-bind throw is logged with a
 * stable code and exits non-zero before the port ever opens (D-03). This module
 * never calls process.exit — that would kill the Jest worker running the
 * DB-free order test (D-06).
 */

import fs from "fs";
import path from "path";
import type { Express, Router } from "express";
import type { Server } from "node:http";
import type { MinimalLogger } from "@simmetric-chat/shared";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { PLUGINS_STORAGE_DIR } from "./pluginManagerService";
import type { UpgradeRoute, UpgradeRouteSource } from "./upgradeDispatcher";

/**
 * One member per order-critical boot step. Every member keeps the SAME
 * identifier as the call it replaced, so the source-string boot pins keep
 * matching the call text after the extraction (D-10/Pitfall 1).
 */
export interface BootDependencies {
  prisma: { $connect: () => Promise<void> };
  seedDatabase: () => Promise<void>;
  initLicense: () => void;
  resolveInstanceLicenseFromDB: () => Promise<void>;
  startLicenseConvergence: () => void;
  seedTemplates: () => Promise<void>;
  seedConfigDefaults: () => Promise<void>;
  ensureSetupWizardMode: () => Promise<void>;
  workspaceRoleAdvisory: () => Promise<void>;
  seedServiceAccount: () => Promise<void>;
  seedWidgetApiKey: () => Promise<void>;
  seedBootstrapAdmin: () => Promise<void>;
  backfillArchivePageTitles: () => Promise<unknown>;
  backfillLocalLLMOnlyPropagation: () => Promise<unknown>;
  renameRawToRawSources: () => Promise<unknown>;
  backfillSearchVectorMulti: () => Promise<unknown>;
  backfillChatCreatedBy: () => Promise<unknown>;
  backfillChatSearchVectorMulti: () => Promise<unknown>;
  initPostgreSQLFTS: () => Promise<void>;
  initFilters: () => Promise<void>;
  autoDetectOllama: () => Promise<void>;
  healPgbossQueueDuplicates: () => Promise<unknown>;
  startJobQueue: () => Promise<void>;
  loadEnterprisePlugin: (app: Express) => Promise<void>;
  loadSaaSPlugin: (app: Express) => Promise<void>;
  announceCostEnforcementPosture: () => void;
  loadWebStudioPlugin: (app: Express) => Promise<void>;
  loadManagedPlugins: (app: Express) => Promise<void>;
  installPluginAssetRoutes: (app: Express) => void;
  attachUpgradeDispatcher: (
    server: Server,
    source: UpgradeRouteSource,
    log: MinimalLogger,
  ) => unknown;
  collectUpgradeRoutes: () => readonly UpgradeRoute[];
  createAuthLdapCompositeRouter: () => Router;
  mountCatchAlls: (app: Express) => void;
  onListening: () => void;
  port: number;
  host: string | undefined;
}

/**
 * Run the full awaited boot chain, then bind the port. The `server.listen`
 * call is the last statement and the only bind in the process (D-01).
 */
export async function bootServer(
  app: Express,
  server: Server,
  deps: BootDependencies,
): Promise<void> {
  const {
    prisma,
    seedDatabase,
    initLicense,
    resolveInstanceLicenseFromDB,
    startLicenseConvergence,
    seedTemplates,
    seedConfigDefaults,
    ensureSetupWizardMode,
    workspaceRoleAdvisory,
    seedServiceAccount,
    seedWidgetApiKey,
    seedBootstrapAdmin,
    backfillArchivePageTitles,
    backfillLocalLLMOnlyPropagation,
    renameRawToRawSources,
    backfillSearchVectorMulti,
    backfillChatCreatedBy,
    backfillChatSearchVectorMulti,
    initPostgreSQLFTS,
    initFilters,
    autoDetectOllama,
    healPgbossQueueDuplicates,
    startJobQueue,
    loadEnterprisePlugin,
    loadSaaSPlugin,
    announceCostEnforcementPosture,
    loadWebStudioPlugin,
    loadManagedPlugins,
    installPluginAssetRoutes,
    attachUpgradeDispatcher,
    collectUpgradeRoutes,
    createAuthLdapCompositeRouter,
    mountCatchAlls,
    onListening,
    port,
    host,
  } = deps;

  const env = getEnv();

  try {
    await prisma.$connect();
    logger.info("[server] Database connected");

    // Phase 161 (DR-04): single-instance advisory. Fires when the cached
    // env config has no REDIS_URL and we are running in the prod tier. Uses
    // getEnv().REDIS_URL (Zod-validated, cached) not process.env (matches
    // redisService.ts consumption path). Advisory only — non-blocking. Logs
    // the key NAME, never the value (V7 Logging). Phase 31 (D-04): the
    // advisory stays in the boot, AFTER $connect() — a failed DB connection
    // is fatal and never reaches it.
    if (env.NODE_ENV === "production" && !env.REDIS_URL) {
      logger.warn(
        `[server] REDIS_URL is unset in production — running in single-instance mode. ` +
        `Distributed scheduler locking is disabled; running more than one server ` +
        `instance will double-execute reapers, consistency checks, and vector cleanup. ` +
        `Set REDIS_URL to enable cross-instance lock coordination.`,
      );
    }

    // Auto-seed roles, permissions, and menu sections (idempotent)
    await seedDatabase();

    // Initialize license system
    initLicense();

    // Phase 202 (PLGM-03, D-07/Pitfall 1): enterprise DB→env instance-license
    // fallback — an ADDITIVE async boot step between initLicense() and
    // the enterprise plugin load. Without a verified enterprise row the
    // LICENSE_KEY env path is untouched (the cached license stays whatever
    // initLicense() derived); a verified enterprise DB row overrides it via
    // the additive setCachedLicense setter. initLicense() and every sync
    // getLicenseInfo()/getFeatureLimit() call site stay byte-identical —
    // making initLicense async would break the lazy sync call sites
    // (Pitfall 1 warning sign). DB hiccups never kill boot (fail-open to the
    // env fallback, T-202-08).
    await resolveInstanceLicenseFromDB();

    // Scaling step 6: peers re-derive their own cached license when an admin
    // writes one on another replica. The read API stays synchronous; only the
    // invalidation crosses the bus.
    startLicenseConvergence();

    // Seed built-in workspace templates
    await seedTemplates();

    // Seed system config defaults
    await seedConfigDefaults();

    // Phase 152 (WIZ-02, D-04): derive setup_wizard_mode — MUST run AFTER
    // seedConfigDefaults() (the row must exist) and BEFORE
    // seedBootstrapAdmin() (the skip guard reads the derived value).
    // Reordering reopens the seed-vs-wizard race (RESEARCH Pitfall 1).
    await ensureSetupWizardMode();

    // Phase 252 plan 04 (S-251-08, D-03, T-252-11): surface a disabled
    // workspace role-grading flag. Runs AFTER seedConfigDefaults() (the row
    // must exist) and after the wizard-mode derivation. Advisory only: a
    // hard fail would break the documented rollback
    // (`scripts/set-workspace-role-enforcement.cjs --value false`), so this
    // never exits. The pure helper names the key and its state; the log line
    // carries no configuration value. Its own try/catch keeps a transient
    // config-read failure from turning the advisor into a boot stopper.
    await workspaceRoleAdvisory();

    // Ensure branding assets directory exists (idempotent)
    try {
      fs.mkdirSync(path.resolve("storage/branding"), { recursive: true });
    } catch {
      // ignore — the /branding download handler's fs arm will 404 if missing
    }

    // Phase 202 (PLGM-01/02, Edge E6): ensure the managed plugin storage
    // dir exists (idempotent, mirrors the branding mkdir precedent) and
    // sweep orphan `.tmp-*` install dirs — an install interrupted by a
    // crash/restart leaves `.tmp-*` staging dirs behind; the boot sweep
    // recovers them (rm dirs older than 10 minutes — a live install is
    // shorter than the cap and the install mutex serializes concurrent
    // installs, so a younger dir is in-flight work, not an orphan).
    try {
      fs.mkdirSync(PLUGINS_STORAGE_DIR, { recursive: true });
      const ORPHAN_TMP_MAX_AGE_MS = 10 * 60 * 1000;
      for (const entry of fs.readdirSync(PLUGINS_STORAGE_DIR)) {
        if (!entry.startsWith(".tmp-")) continue;
        try {
          const stat = fs.statSync(path.join(PLUGINS_STORAGE_DIR, entry));
          if (Date.now() - stat.mtimeMs > ORPHAN_TMP_MAX_AGE_MS) {
            fs.rmSync(path.join(PLUGINS_STORAGE_DIR, entry), { recursive: true, force: true });
            logger.info(`[boot] swept orphan plugin tmp dir: ${entry}`, {});
          }
        } catch {
          // ignore per-entry stat/rm failures — the sweep is best-effort
        }
      }
    } catch {
      // ignore — same fs-arm idiom as the branding mkdir above
    }

    // MCP marketplace catalog entries are owned by `prisma db seed`
    // (prisma/seed.ts, MCP_CATALOG_ENTRIES). The former boot-time clone here
    // seeded only 12 hand-written placeholder URLs that never resolved
    // (debug marketplace-dead-mcp-entries) — removed so the catalog has a
    // single source of truth.

    // Seed widget service account
    await seedServiceAccount();

    // 151-02 (G-151-1a/1b follow-up): mint the api_keys row matching the
    // configured WIDGET_API_KEY so the widget service's outbound calls to
    // /api/internal/widget authenticate (apiKeyMiddleware requires a DB row,
    // the env var alone is not enough — docker 500s without this).
    await seedWidgetApiKey();

    // Seed bootstrap admin (only when no admin exists yet; default admin/admin123, must change at first login)
    await seedBootstrapAdmin();

    // D-11: idempotent backfill of UUID/placeholder ArchivePage titles (mirror seedBootstrapAdmin)
    await backfillArchivePageTitles();

    // D-15: idempotent backfill of ArchiveConfig.config.localLLMOnly from
    // WorkspaceTemplate.constraints.localLLMOnly (strictest-wins across
    // the creator's accessible workspaces). Populates the PHI gate flag for
    // existing archives so the gate is not dead code in production.
    await backfillLocalLLMOnlyPropagation();

    // WIKI-02 D-02: idempotent raw/ -> raw_sources/ rename for existing archives.
    await renameRawToRawSources();

    // Phase 151 (RAG-01): idempotent backfill of the multi-locale
    // searchVectorMulti column. Startup-synchronous (mirrors the existing
    // backfills); a failure is logged and does NOT crash boot — the query
    // cutover ships only after this backfill has completed on a given
    // deployment (D-03 ordering).
    try {
      await backfillSearchVectorMulti();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`[server] searchVectorMulti backfill failed (non-fatal): ${message}`);
    }

    // Phase 274 (D-02): idempotent backfill of Chat.createdBy for legacy rows
    // where it is still NULL. Startup-synchronous (mirrors the
    // searchVectorMulti backfill); a failure is logged and does NOT crash boot.
    try {
      await backfillChatCreatedBy();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`[server] chatCreatedBy backfill failed (non-fatal): ${message}`);
    }

    // Phase 276 (D-03): idempotent backfill of ChatMessage.searchVectorMulti
    // for legacy, restored and imported rows where it is still NULL.
    // Startup-synchronous (mirrors the searchVectorMulti/chatCreatedBy
    // backfills); a failure is logged and does NOT crash boot.
    try {
      await backfillChatSearchVectorMulti();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`[server] chatSearchVectorMulti backfill failed (non-fatal): ${message}`);
    }

    // D-02: Initialize PostgreSQL FTS extensions
    await initPostgreSQLFTS();

    // Phase 143 (EPA-03) Plan 02: initSamlStrategy() moved to the enterprise
    // plugin's register(ctx) — called after ctx.prisma is available. The
    // community boot no longer initializes SAML.

    // Phase 100-01: discover and register filter plugins (DLP at priority -1).
    // Runs BEFORE the HTTP listener so plugins are registered before any request.
    await initFilters();

    // D-08, D-09: Auto-detect Docker Ollama service (zero-config deployments)
    await autoDetectOllama();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[server] Database connection failed", { error: message });
    // Phase 31 (D-03): rethrow — the caller logs the stable boot_failed code
    // and exits non-zero WITHOUT binding. The module never exits by itself.
    throw err;
  }

  // pgboss-queue-pkey-duplicate (2026-09-16): self-heal the queue table BEFORE
  // pg-boss touches it (the service's own contract: "run once per boot BEFORE
  // any pg-boss work"). On a healthy table this is a single aggregate query
  // (no-op). When the queue_pkey index/heap divergence produced duplicate
  // queue rows (its failure signature: constant `duplicate key value violates
  // unique constraint "queue_pkey"` warns), it dedups, re-creates the affected
  // queues and REINDEXes the unique index. Never throws (see service contract)
  // — safe to call unguarded here.
  //
  // ORDER IS LOAD-BEARING: `boss.start()` bootstraps pg-boss's own queues
  // against this table. Repairing AFTER the start would mean the start ran on
  // the corrupted index — it can fail, and `startJobQueue` does not retry, so
  // the repair would land on a queue that stays offline until a restart. The
  // heal is a no-op when the schema does not exist yet (first boot).
  await healPgbossQueueDuplicates();

  // Phase 164 (SCALE-04, Q-01, D-03/D-05): start pg-boss AFTER
  // prisma.$connect() and BEFORE loadEnterprisePlugin + the
  // NODE_ENV==="production" scheduler block. startJobQueue has its OWN
  // internal try/catch (D-05: a queue-specific failure degrades to null, never
  // throws, never process.exit) — it is deliberately placed OUTSIDE the prisma
  // try/catch above (which rethrows on failure). Boot-order invariant enforced
  // by src/__tests__/bootOrder.test.ts.
  await startJobQueue();

  // Phase 140 (EPA-01, D-08): load the enterprise plugin AFTER
  // prisma.$connect() + initLicense() and BEFORE the NODE_ENV==="production"
  // scheduler block. Community builds (no @simmetric-chat/enterprise
  // installed) log an info-level no-op and continue. Register-throws is
  // fail-loud (the caller exits non-zero, D-07) — never fail-open. Boot order is
  // enforced by src/__tests__/bootOrder.test.ts.
  await loadEnterprisePlugin(app);

  // Phase 186 (SAAS-05, D-10): SaaS plugin loads AFTER enterprise — boot
  // order pinned by bootOrder.test.ts. Register-throw is fail-loud
  // (the caller exits non-zero, D-09) and CANNOT continue on to the catch-all mount
  // below (sequential awaited step — no half-mounted route surface,
  // T-186-08). Community builds (no @simmetric-chat/saas installed) log an
  // info-level no-op and continue (SC-4).
  await loadSaaSPlugin(app);

  // Phase 18 (HARDEN-01, D-03): the cost-enforcement posture is announced
  // ONCE here — after the SaaS plugin registered its billing provider and
  // before the catch-all mount. Under a commercial licence with degraded
  // enforcement this is a logger.error; boot NEVER exits (the degradation
  // stays observable at /ready and doctor). Order pinned by bootOrder.test.ts.
  announceCostEnforcementPosture();

  // Phase 2 (CORE-02, D-04): `loadWebStudioPlugin(app)` runs AFTER SaaS and
  // BEFORE the managed plugins. That position is what makes the strict
  // reverse teardown order — managed → webstudio → saas → enterprise —
  // mirror the boot order (pinned by bootOrder.test.ts).
  //
  // `attachUpgradeDispatcher` below deliberately stays AFTER
  // `loadManagedPlugins`: it must run after EVERY loader has had the chance
  // to register a route, and `collectUpgradeRoutes()` aggregates
  // `allLoaders` (which includes this facade because its loader is created
  // at module load).
  //
  // An installation without the package logs an info-level no-op and boot
  // continues; a broken install is fail-loud (exits non-zero) inside the
  // awaited step, so it can never fall through to the catch-all mount.
  await loadWebStudioPlugin(app);

  // Phase 202 (PLGM-02, D-09): managed plugins load AFTER SaaS — the
  // pinned chain is loadEnterprisePlugin → loadSaaSPlugin →
  // loadManagedPlugins → authLdapComposite → mountCatchAlls (research
  // Open Q 2). Fail-soft (D-03): a managed register throw records
  // status=failed + lastError and boot CONTINUES to the catch-alls —
  // never process.exit on the managed path. License gate: ONLY
  // licenseMode=platform rows are license-gated (P3 — none/self rows
  // never consult the license service, D6); a platform row without a
  // verified license stays status=installed (never loaded, D4).
  await loadManagedPlugins(app);

  // quick 261026-27y (TB-05): plugin asset routes are installed AFTER every
  // loader has had the chance to register a mount and BEFORE the catch-alls,
  // so a plugin chunk is reachable. With no mount registered this is a
  // no-op — a community build gains no route, no middleware and no extra
  // request.
  installPluginAssetRoutes(app);

  // Phase 1 (web-studio risk spike, CORE-01): attach the SINGLE core-owned
  // `'upgrade'` listener, after every loader has had its chance to register
  // a route and before the mounts that follow.
  //
  // Conditional attach is the whole point: with NO route registered, NO
  // listener is installed, so a community build keeps its exact current
  // behaviour. That matters because Node accepts EVERY upgrade request as
  // soon as a listener exists, and there is no fallback to Express — an
  // unconditional listener would silently change how every client sending
  // `Upgrade` is treated.
  //
  // An upgrade never traverses Express, so `mountCatchAlls(app)` below can
  // never intercept one; an upgrade no route claims is closed by the
  // dispatcher with a deterministic 404. The detacher is already recorded in
  // the dispatcher module — `detachUpgradeDispatcher()` invokes it during
  // teardown, which is why the return value is ignored here.
  // WR-04: pass the RESOLVER, never a snapshot — `collectUpgradeRoutes()`
  // builds a new array, so a plugin disposer mutating the loader registry
  // would otherwise be invisible to the already-attached dispatcher.
  // Phase 31 (D-01): attaching to a NOT-yet-listening server is valid — Node
  // fires `'upgrade'` only while the socket accepts connections.
  attachUpgradeDispatcher(server, () => collectUpgradeRoutes(), logger);

  // Phase 193 (LDAP-01, D-13): the community composite login route — the
  // SOLE local-auth fallback arm. Mounted AFTER both plugin loads and
  // BEFORE mountCatchAlls so it receives (a) requests the enterprise LDAP
  // login route deferred via next() on fallback-eligible arms (stage
  // config/unreachable/bindFailure with ldapFallbackToLocal true) and
  // (b) unmatched POST /api/auth/ldap/login requests in community builds
  // (no enterprise plugin installed; serves local auth when the SsoConfig
  // row reports provider "ldap", 404 otherwise). createApp() registers
  // community authRoutes BEFORE the plugins, so exactly one handler owns
  // the response per request — no double-handling is possible. Catch-alls
  // stay last per bootOrder.test.ts.
  app.use("/api/auth", createAuthLdapCompositeRouter());

  // Mount the 404 + error catch-all handlers AFTER loadEnterprisePlugin so
  // enterprise routes are registered before the catch-all and are reachable.
  // (createApp() deliberately omits the catch-all — see its comment.)
  // Phase 186 (D-10/T-186-06): BOTH plugin loads precede the catch-alls —
  // they stay the LAST mount.
  mountCatchAlls(app);

  // Phase 31 (FLOW-02, D-01): the ONLY bind in the process, and the LAST boot
  // statement. Every awaited step above has completed, so the port cannot
  // accept a request against a partially-mounted app.
  server.listen(port, host, onListening);
}

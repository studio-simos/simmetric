// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 31 (FLOW-02) — the real-defaults factory for `bootServer`.
 *
 * `createBootDependencies()` binds the production implementations of every
 * `BootDependencies` member so `index.ts` can pass a single object into the
 * DB-free-testable boot chain (D-05). Only `index.ts` imports this module; the
 * unit order test (bootServerOrder.test.ts) imports `bootServer` alone and
 * supplies fakes, so that suite never touches a database and never reaches
 * pg-boss's ESM entry point.
 */

import type { Express } from "express";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { initLicense } from "./licenseService";
import { resolveInstanceLicenseFromDB } from "./pluginLicenseService";
import { startLicenseConvergence } from "./licenseConvergence";
import { seedDatabase, seedServiceAccount, seedWidgetApiKey, seedBootstrapAdmin } from "./seedService";
import { seedTemplates } from "./templateService";
import { seedConfigDefaults, ensureSetupWizardMode, getSetting } from "./systemConfigService";
import { workspaceRoleEnforcementWarning } from "./bootGuards";
import { backfillArchivePageTitles } from "./archivePageTitleBackfill";
import { backfillLocalLLMOnlyPropagation } from "./archiveLocalLLMOnlyPropagation";
import { renameRawToRawSources } from "./rawSourcesRenameBackfill";
import { backfillSearchVectorMulti } from "./searchVectorMultiBackfill";
import { backfillChatCreatedBy } from "./chatCreatedByBackfill";
import { backfillChatSearchVectorMulti } from "./chatSearchVectorMultiBackfill";
import { initPostgreSQLFTS } from "./ftsService";
import { initFilters } from "../filters/initFilters";
import { autoDetectOllama } from "./ollamaAutoDetectService";
import { healPgbossQueueDuplicates } from "./pgbossQueueHealthService";
import { startJobQueue } from "./jobQueue";
import { loadEnterprisePlugin } from "./enterpriseLoader";
import { loadSaaSPlugin } from "./saasLoader";
import { announceCostEnforcementPosture } from "./costEnforcementSeam";
import { loadWebStudioPlugin } from "./webstudioLoader";
import { loadManagedPlugins } from "./managedLoader";
import { installPluginAssetRoutes } from "../routes/pluginAssets";
import { attachUpgradeDispatcher } from "./upgradeDispatcher";
import { collectUpgradeRoutes } from "./pluginLoaderCore";
import { createAuthLdapCompositeRouter } from "../routes/authLdapComposite";
import type { BootDependencies } from "./bootServer";

/** The handful of inputs the entrypoint owns (port/host/lifecycle/mounts). */
export interface BootDependencyInputs {
  port: number;
  host: string | undefined;
  onListening: () => void;
  mountCatchAlls: (app: Express) => void;
}

/**
 * Build the production `BootDependencies`. Every DB/seed/loader/mount step is
 * wired to its real implementation here; `bootServer` destructures the bag and
 * calls each member with the identifier the source pins expect.
 */
export function createBootDependencies({
  port,
  host,
  onListening,
  mountCatchAlls,
}: BootDependencyInputs): BootDependencies {
  return {
    prisma,
    seedDatabase,
    initLicense,
    resolveInstanceLicenseFromDB,
    startLicenseConvergence,
    seedTemplates,
    seedConfigDefaults,
    ensureSetupWizardMode,
    workspaceRoleAdvisory: async () => {
      // Phase 252 plan 04 (S-251-08, D-03, T-252-11): surface a disabled
      // workspace role-grading flag. The pure helper names the key and its
      // state; the log line carries no configuration value. Its own try/catch
      // keeps a transient config-read failure from turning the advisor into a
      // boot stopper.
      try {
        const enforcementWarning = workspaceRoleEnforcementWarning(
          (await getSetting("WORKSPACE_ROLE_ENFORCEMENT")).value,
        );
        if (enforcementWarning) logger.warn(enforcementWarning);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn("[server] workspace role enforcement flag could not be read (non-fatal)", {
          error: message,
        });
      }
    },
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
  };
}

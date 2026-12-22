// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck — test-only fake dependencies. The BootDependencies shape is
// exercised structurally at runtime (every member is a no-op); @ts-nocheck is
// the convention for __tests__ per AGENTS.md, and it keeps this suite from
// having to mirror the full production type graph.
//
// Phase 31 (FLOW-02, D-06): a DB-free runtime order test. It calls the real
// `bootServer` with fake dependencies and a fake `http.Server` whose `listen`
// is a spy, then asserts that `mountCatchAlls` has RESOLVED before `listen` was
// invoked — and that `listen` fires exactly once. It imports `bootServer`
// ALONE (never bootDefaults/createBootDependencies), so it neither connects to
// a database nor reaches pg-boss.

import type { Express } from "express";
import type { Server } from "node:http";
import { bootServer } from "../services/bootServer";
import { logger } from "../utils/logger";

type Deps = Parameters<typeof bootServer>[2];

/** Every BootDependencies member as a no-op; callers override what they assert. */
function baseDeps(overrides: Record<string, unknown> = {}): Deps {
  const noop = () => {};
  return {
    prisma: { $connect: async () => {} },
    seedDatabase: async () => {},
    initLicense: noop,
    resolveInstanceLicenseFromDB: async () => {},
    startLicenseConvergence: noop,
    seedTemplates: async () => {},
    seedConfigDefaults: async () => {},
    ensureSetupWizardMode: async () => {},
    workspaceRoleAdvisory: async () => {},
    seedServiceAccount: async () => {},
    seedWidgetApiKey: async () => {},
    seedBootstrapAdmin: async () => {},
    backfillArchivePageTitles: async () => ({ updated: 0, scanned: 0 }),
    backfillLocalLLMOnlyPropagation: async () => ({ updated: 0, scanned: 0 }),
    renameRawToRawSources: async () => ({ renamed: 0, skipped: 0 }),
    backfillSearchVectorMulti: async () => ({ chunks: 0, pages: 0 }),
    backfillChatCreatedBy: async () => ({
      updated: 0,
      ledgerUpdated: 0,
      connectorUpdated: 0,
      remainingNull: 0,
    }),
    backfillChatSearchVectorMulti: async () => ({ messages: 0 }),
    initPostgreSQLFTS: async () => {},
    initFilters: async () => {},
    autoDetectOllama: async () => {},
    healPgbossQueueDuplicates: async () => false,
    startJobQueue: async () => {},
    loadEnterprisePlugin: async () => {},
    loadSaaSPlugin: async () => {},
    announceCostEnforcementPosture: noop,
    loadWebStudioPlugin: async () => {},
    loadManagedPlugins: async () => {},
    installPluginAssetRoutes: noop,
    attachUpgradeDispatcher: noop,
    collectUpgradeRoutes: () => [],
    createAuthLdapCompositeRouter: () => ({}),
    mountCatchAlls: noop,
    onListening: noop,
    port: 0,
    host: undefined,
    ...overrides,
  } as Deps;
}

/** A fake Express app: bootServer only calls `app.use(...)` on it. */
function fakeApp(): Express {
  return { use: () => {} } as unknown as Express;
}

/** A fake server: records the bind, then runs the listening callback. */
function fakeServer(order: string[], calls: { listen: number }): Server {
  return {
    listen: (_port: number, _host: string | undefined, cb: () => void) => {
      calls.listen += 1;
      order.push("listen");
      cb();
    },
  } as unknown as Server;
}

describe("bootServer deferred bind (FLOW-02)", () => {
  test("mountCatchAlls resolves before server.listen, which fires exactly once", async () => {
    const order: string[] = [];
    const calls = { listen: 0 };
    const deps = baseDeps({
      mountCatchAlls: () => {
        order.push("mountCatchAlls");
      },
    });

    await bootServer(fakeApp(), fakeServer(order, calls), deps);

    expect(order).toEqual(["mountCatchAlls", "listen"]);
    expect(calls.listen).toBe(1);
  });

  test("non-vacuous: without the mountCatchAlls push the recorded order is only listen", async () => {
    // If `bootServer` did not actually invoke mountCatchAlls (or invoked it
    // after `listen`), the primary assertion above would break. This copy has
    // a no-op mountCatchAlls, so the array would be ["listen"] — proving the
    // order is produced by bootServer, not by the fake server alone.
    const order: string[] = [];
    const calls = { listen: 0 };
    const deps = baseDeps({ mountCatchAlls: () => {} });

    await bootServer(fakeApp(), fakeServer(order, calls), deps);

    expect(order).toEqual(["listen"]);
    expect(calls.listen).toBe(1);
  });

  test("backfillChatCreatedBy runs before server.listen (D-02)", async () => {
    const order: string[] = [];
    const calls = { listen: 0 };
    const deps = baseDeps({
      backfillChatCreatedBy: async () => {
        order.push("backfillChatCreatedBy");
        return {
          updated: 0,
          ledgerUpdated: 0,
          connectorUpdated: 0,
          remainingNull: 0,
        };
      },
    });

    await bootServer(fakeApp(), fakeServer(order, calls), deps);

    expect(order).toEqual(["backfillChatCreatedBy", "listen"]);
    expect(calls.listen).toBe(1);
  });

  test("a rejected backfillChatCreatedBy does not prevent the bind (non-fatal)", async () => {
    const order: string[] = [];
    const calls = { listen: 0 };
    const deps = baseDeps({
      backfillChatCreatedBy: async () => {
        throw new Error("backfill boom");
      },
    });

    await expect(
      bootServer(fakeApp(), fakeServer(order, calls), deps),
    ).resolves.toBeUndefined();
    expect(calls.listen).toBe(1);
    expect(order).toEqual(["listen"]);
  });

  test("backfillChatSearchVectorMulti runs before server.listen (D-03)", async () => {
    const order: string[] = [];
    const calls = { listen: 0 };
    const deps = baseDeps({
      backfillChatSearchVectorMulti: async () => {
        order.push("backfillChatSearchVectorMulti");
        return { messages: 0 };
      },
    });

    await bootServer(fakeApp(), fakeServer(order, calls), deps);

    expect(order).toEqual(["backfillChatSearchVectorMulti", "listen"]);
    expect(calls.listen).toBe(1);
  });

  test("a rejected backfillChatSearchVectorMulti does not prevent the bind (non-fatal)", async () => {
    const order: string[] = [];
    const calls = { listen: 0 };
    const warnSpy = jest
      .spyOn(logger, "warn")
      .mockImplementation(() => undefined as never);
    const deps = baseDeps({
      backfillChatSearchVectorMulti: async () => {
        throw new Error("backfill boom");
      },
    });

    await expect(
      bootServer(fakeApp(), fakeServer(order, calls), deps),
    ).resolves.toBeUndefined();
    expect(calls.listen).toBe(1);
    expect(order).toEqual(["listen"]);
    expect(warnSpy).toHaveBeenCalledWith(
      "[server] chatSearchVectorMulti backfill failed (non-fatal): backfill boom",
    );
    warnSpy.mockRestore();
  });
});

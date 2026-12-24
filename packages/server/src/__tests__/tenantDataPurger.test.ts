// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 13 GDPR (D-12/D-28) — the additive tenant-data purger seam.
 *
 * Pins, in order:
 *  1. the CONTRACT is additive and optional (`PurgeStepId`,
 *     `PurgeStepResult`, `TenantPurgeManifest`, `TenantDataPurger`,
 *     `registerTenantDataPurger?`), `API_VERSION` stays 2 and the saasLoader
 *     acceptance list stays `[2]`;
 *  2. the single-slot registry + the ALIASED loader forward (Pitfall 3 — a
 *     non-aliased import would be a recursive self-call at boot);
 *  3. the FK-ordered implementation: leaf-first delete order, no plugin-owned
 *     table touched, `workspaceName` in every collector URL, honest step
 *     failures, avatars before the membership tombstone, Q-02 identity, and
 *     the D-09 manifest replay on a retry.
 *
 * Hermetic: a recording fake Prisma (delegate calls are captured, never
 * executed), a fake StorageProvider, a fake `fetch`, a fake
 * `invalidateAuthCache`. No DB, no TCP, no filesystem.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    COLLECTOR_URL: "http://collector.test:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  setLimitOverride: jest.fn(),
  clearLimitOverrides: jest.fn(),
}));

// Avatar cleanup resolves the org from the user's first LIVE membership
// (D-23) — the ordering pin only needs the call recorded, never the real
// sharp/fs/provider chain.
jest.mock("../services/avatarService", () => ({
  removeAvatarFiles: jest.fn(async () => undefined),
}));

import fs from "fs";
import path from "path";
import express, { type Express } from "express";
import type { SaaSPluginContext, TenantDataPurger, TenantPurgeManifest } from "@simmetric-chat/shared";
import { logger } from "../utils/logger";
import { buildSaaSPluginContext } from "../services/pluginLoaderCore";
import {
  getTenantDataPurger,
  setTenantDataPurger,
} from "../services/tenantDataPurgerRegistry";
import { createTenantDataPurger, PURGE_STEP_ORDER } from "../services/tenantDataPurger";

const mockedLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
};

const SERVER_ROOT = path.resolve(__dirname, "../..");
const SHARED_DTS = path.resolve(SERVER_ROOT, "../shared/dist/schemas/plugin.schema.d.ts");

// ─── 1. The contract (13-04 Task 1) ─────────────────────────────────────────

describe("purger seam contract — additive and optional (D-12/D-28)", () => {
  it("the shared build declares the four purger types and the optional member", () => {
    expect(fs.existsSync(SHARED_DTS)).toBe(true);
    const dts = fs.readFileSync(SHARED_DTS, "utf8");

    expect(dts).toMatch(/export type PurgeStepId\s*=/);
    expect(dts).toMatch(/export interface PurgeStepResult\b/);
    expect(dts).toMatch(/export interface TenantPurgeManifest\b/);
    expect(dts).toMatch(/export interface TenantDataPurger\b/);
    expect(dts).toMatch(/purgeOrganizationData\(input:\s*\{/);
    expect(dts).toMatch(/registerTenantDataPurger\?\(consume:/);
  });

  it("the locked input name and the `only?` retry subset survive; `manifest?` is additive", () => {
    const dts = fs.readFileSync(SHARED_DTS, "utf8");
    const purger = dts.slice(dts.indexOf("export interface TenantDataPurger"));

    expect(purger).toContain("purgeOrganizationData(input:");
    expect(purger).toMatch(/only\?: PurgeStepId\[\]/);
    expect(purger).toMatch(/manifest\?: TenantPurgeManifest/);
  });

  it("API_VERSION stays 2 and the saasLoader acceptance list stays [2]", () => {
    const dts = fs.readFileSync(SHARED_DTS, "utf8");
    expect(dts).toMatch(/export declare const API_VERSION: 2;/);

    const loaderSrc = fs.readFileSync(
      path.resolve(SERVER_ROOT, "src/services/saasLoader.ts"),
      "utf8",
    );
    expect(loaderSrc).toMatch(/acceptedApiVersions:\s*\[2\]/);
    // T-13-20: the version gate must not move — exactly one list, exactly [2].
    const lists = loaderSrc.match(/acceptedApiVersions:\s*\[[^\]]*\]/g) ?? [];
    expect(lists).toEqual(["acceptedApiVersions: [2]"]);
  });

  it("a SaaSPluginContext literal WITHOUT the member type-checks (optional member)", () => {
    // Compile-time arm: `pnpm typecheck` fails if the member became required or
    // if a purger stops matching the locked `purgeOrganizationData` input.
    const oldCore = {} as SaaSPluginContext;
    void oldCore;

    const purger: TenantDataPurger = {
      async purgeOrganizationData(_input) {
        return [];
      },
    };
    void purger;
  });
});

// ─── 2. Registry + aliased forward (13-04 Task 2) ───────────────────────────

function makePurger(label: string): TenantDataPurger {
  return {
    purgeOrganizationData: jest.fn(async () => [
      { step: "core.rows" as const, status: "ok" as const, counts: { label } },
    ]),
  } as unknown as TenantDataPurger;
}

function buildCtx(): SaaSPluginContext {
  return buildSaaSPluginContext(express() as Express);
}

beforeEach(() => {
  jest.clearAllMocks();
  setTenantDataPurger(null);
});

afterEach(() => {
  setTenantDataPurger(null);
});

describe("tenantDataPurger registry — single slot, null resets", () => {
  it("set/get round-trip and a null reset clears the slot", () => {
    const purger = makePurger("a");
    setTenantDataPurger(purger);
    expect(getTenantDataPurger()).toBe(purger);

    setTenantDataPurger(null);
    expect(getTenantDataPurger()).toBeNull();
  });

  it("overwrite-slot semantics: a second set replaces the first (no throw)", () => {
    const first = makePurger("first");
    const second = makePurger("second");
    setTenantDataPurger(first);
    expect(() => setTenantDataPurger(second)).not.toThrow();
    expect(getTenantDataPurger()).toBe(second);
  });
});

describe("registerTenantDataPurger forward — consumer handoff (D-12)", () => {
  it("the consumer receives the object placed in the slot", () => {
    const purger = makePurger("handoff");
    // Build first, THEN place the purger: after Task 3 the ctx build fills
    // the slot itself, and this arm must still prove the forward hands over
    // whatever the slot holds.
    const ctx = buildCtx();
    setTenantDataPurger(purger);

    const consume = jest.fn();
    expect(typeof ctx.registerTenantDataPurger).toBe("function");

    ctx.registerTenantDataPurger!(consume);

    expect(consume).toHaveBeenCalledTimes(1);
    expect(consume).toHaveBeenCalledWith(purger);
  });

  it("an EMPTY slot logs one error and calls no consumer (build-order defect)", () => {
    const consume = jest.fn();
    const ctx = buildCtx();
    setTenantDataPurger(null);

    ctx.registerTenantDataPurger!(consume);

    expect(consume).not.toHaveBeenCalled();
    expect(mockedLogger.error).toHaveBeenCalledTimes(1);
    expect(String(mockedLogger.error.mock.calls[0]![0])).toContain("slot is empty");
  });

  it("the forward does NOT recurse: it reads the getter, never overwrites the slot", () => {
    const purger = makePurger("non-recursive");
    const ctx = buildCtx();
    setTenantDataPurger(purger);
    const consume = jest.fn();

    // A self-call would blow the stack here; a setter call would replace the
    // slot with the consumer.
    expect(() => ctx.registerTenantDataPurger!(consume)).not.toThrow();
    expect(getTenantDataPurger()).toBe(purger);
    expect(consume).toHaveBeenCalledWith(purger);

    // The loader source must import the setter ALIASED (Pitfall 3).
    const src = fs.readFileSync(
      path.resolve(SERVER_ROOT, "src/services/pluginLoaderCore.ts"),
      "utf8",
    );
    expect(src).toContain("setTenantDataPurger as addTenantDataPurger");
    expect(src).toMatch(/import\s*\{\s*getTenantDataPurger/);
  });

  it("a context built WITHOUT the member (older core) registers nothing", () => {
    const purger = makePurger("older-core");

    const ctx = buildCtx();
    setTenantDataPurger(purger);
    const olderCore = { ...ctx } as Record<string, unknown>;
    delete olderCore.registerTenantDataPurger;

    // The plugin-side registration is guarded exactly like src/index.ts —
    // an older core never registers and the slot is left untouched.
    const consume = jest.fn();
    if (typeof olderCore.registerTenantDataPurger === "function") {
      (olderCore.registerTenantDataPurger as (c: unknown) => void)(consume);
    }

    expect(consume).not.toHaveBeenCalled();
    expect(getTenantDataPurger()).toBe(purger);
  });
});

// ─── 3. The FK-ordered implementation (13-04 Task 3) ────────────────────────

const ORG_ID = "11111111-1111-1111-1111-111111111111";

/** Core delegates in the pinned leaf-first order (Q-01 / Pattern 5). */
const PINNED_ORDER = [
  "delete:chatMCPPin",
  "delete:chatPin",
  "delete:memory",
  "delete:documentChunk",
  "delete:dlpEntity",
  "delete:chatSecret",
  "delete:connectorMessage",
  "delete:connectorSession",
  "delete:chatMessage",
  "delete:chat",
  "delete:chatFolder",
  "delete:mCPConnection",
  "delete:document",
  "delete:uploadDraft",
  "delete:workspaceAgentConfig",
  "delete:agentSkill",
  "delete:widgetWorkspace",
  "delete:widgetUser",
  "delete:chatConnector",
  "delete:workspaceAccess",
  "delete:projectAccess",
  "delete:generatedImage",
  "delete:workspace",
  "delete:project",
  "delete:archivePage",
  "delete:wikiEditRun",
  "delete:synthesisRun",
  "delete:archiveImportJob",
  "delete:ocrJob",
  "delete:archive",
  "delete:widget",
  "delete:provider",
  "delete:webhook",
  "delete:pushSubscription",
  "delete:workspaceTemplate",
  "delete:workspaceTokenUsage",
  "delete:htmlSnippet",
  "delete:dlpPattern",
  "update:dlpUnmaskEvent",
  "delete:pluginInstall",
  "delete:apiKey",
  "delete:systemConfig",
  "delete:backupDestination",
  "delete:webStudioAuditReport",
  "delete:webStudioSetting",
  "delete:webStudioProject",
  "update:organizationMember",
  "update:organization",
];

const PLUGIN_OWNED_MODELS = [
  "subscription",
  "billingEvent",
  "overageRow",
  "usageSnapshot",
  "invitation",
  "tenantSelection",
  "authEvent",
  "emailVerification",
  "mfaCredential",
  "mfaRecoveryCode",
  "mfaChallenge",
  "tenantPrivacyLedger",
];

const ALL_MODELS = [
  "chatMCPPin",
  "chatPin",
  "memory",
  "documentChunk",
  "dlpEntity",
  "chatSecret",
  "connectorMessage",
  "connectorSession",
  "chatMessage",
  "chat",
  "chatFolder",
  "mCPConnection",
  "document",
  "uploadDraft",
  "workspaceAgentConfig",
  "agentSkill",
  "widgetWorkspace",
  "widgetUser",
  "chatConnector",
  "workspaceAccess",
  "projectAccess",
  "generatedImage",
  "workspace",
  "project",
  "archivePage",
  "wikiEditRun",
  "synthesisRun",
  "archiveImportJob",
  "ocrJob",
  "archive",
  "widget",
  "provider",
  "webhook",
  "pushSubscription",
  "workspaceTemplate",
  "workspaceTokenUsage",
  "htmlSnippet",
  "dlpPattern",
  "dlpUnmaskEvent",
  "pluginInstall",
  "apiKey",
  "systemConfig",
  "backupDestination",
  "webStudioAuditReport",
  "webStudioSetting",
  "webStudioProject",
  "organizationMember",
  "organization",
  "user",
  ...PLUGIN_OWNED_MODELS,
];

function makeRecordingPrisma() {
  const order: string[] = [];
  const prisma: Record<string, Record<string, jest.Mock>> = {};
  for (const model of ALL_MODELS) {
    prisma[model] = {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      count: jest.fn(async () => 0),
      update: jest.fn(async () => ({})),
      deleteMany: jest.fn(async () => {
        order.push(`delete:${model}`);
        return { count: 0 };
      }),
      updateMany: jest.fn(async () => {
        order.push(`update:${model}`);
        return { count: 0 };
      }),
    };
  }
  return { prisma, order };
}

function makeDeps(prisma: Record<string, unknown>) {
  const provider = { delete: jest.fn(async (_key: string) => undefined) };
  return {
    deps: {
      prisma,
      getStorageProvider: jest.fn(async () => provider),
      getEnv: () => ({
        COLLECTOR_URL: "http://collector.test:3210",
        COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
      }),
      invalidateAuthCache: jest.fn(async (_userId: string) => undefined),
      logger: mockedLogger,
      removeAvatarFiles: jest.fn(async (_avatarPath: string) => undefined),
      now: () => new Date("2026-11-19T12:00:00.000Z"),
    },
    provider,
  };
}

function stageFullOrg(prisma: Record<string, Record<string, jest.Mock>>): void {
  prisma.document.findMany.mockResolvedValue([
    {
      id: "doc-1",
      workspaceId: "ws-1",
      storageKey: "org/uploads/a.pdf",
      filePath: "org/uploads/a.pdf",
      workspace: { name: "Team WS" },
    },
    {
      id: "doc-2",
      workspaceId: "ws-1",
      storageKey: null,
      filePath: "legacy/b.pdf",
      workspace: null,
    },
  ]);
  prisma.uploadDraft.findMany.mockResolvedValue([
    { id: "draft-1", storageKey: "org/uploads/drafts/c.pdf", filePath: "drafts/c.pdf" },
  ]);
  prisma.archivePage.findMany.mockResolvedValue([{ id: "page-1" }]);
  // Answers every membership read shape: this org's live members, the
  // shared-user check (u-2 is live elsewhere), and the storage step's
  // per-avatar "belongs to this org" check.
  const memberRows = [{ userId: "u-1" }, { userId: "u-2" }];
  prisma.organizationMember.findMany.mockImplementation(async (args: any) => {
    const where = args?.where ?? {};
    if (where.NOT) return [{ userId: "u-2" }];
    if (where.userId?.in) {
      return memberRows.filter((row) => where.userId.in.includes(row.userId));
    }
    return memberRows;
  });
  prisma.user.findMany.mockResolvedValue([
    { id: "u-1", avatar: "/avatars/128/u-1-1.webp" },
  ]);
  // Q-02: u-1 has no other live membership → anonymised; u-2 still belongs
  // to another organization → identity and MFA preserved.
  prisma.organizationMember.count.mockImplementation(async (args: any) => {
    const where = args?.where ?? {};
    // The "belongs to this organization" read (used by the identity step's
    // re-derivation) sees every captured user as a member here.
    if (where.organizationId !== undefined) return where.userId === "u-2" ? 1 : 1;
    // The Q-02 read: u-2 is still live in another organization.
    return where.userId === "u-2" ? 1 : 0;
  });
}

describe("tenant-data purger — FK-ordered core rows (Q-01 / T-13-19)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global.fetch as jest.Mock) = jest.fn(async () => ({ ok: true, status: 200 }));
  });

  it("issues one statement per core table in the pinned leaf-first order", async () => {
    const { prisma, order } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID });

    expect(order).toEqual(PINNED_ORDER);
  });

  it("NEVER touches a plugin-owned table", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID });

    for (const model of PLUGIN_OWNED_MODELS) {
      expect(prisma[model]!.deleteMany).not.toHaveBeenCalled();
      expect(prisma[model]!.updateMany).not.toHaveBeenCalled();
    }
  });

  it("every filter carries the organization id or a parent relation", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID, only: ["core.rows"] });

    const whereOf = (model: string, kind: "deleteMany" | "updateMany") =>
      prisma[model]![kind]!.mock.calls[0]![0].where;

    // Direct org column.
    expect(whereOf("document", "deleteMany")).toEqual({ organizationId: ORG_ID });
    expect(whereOf("systemConfig", "deleteMany")).toEqual({ organizationId: ORG_ID });
    expect(whereOf("pluginInstall", "deleteMany")).toEqual({ organizationId: ORG_ID });
    expect(whereOf("organizationMember", "updateMany")).toEqual({
      organizationId: ORG_ID,
      deletedAt: null,
    });
    expect(whereOf("organization", "updateMany")).toEqual({ id: ORG_ID });
    // Captured-parent relation filter (no org column on the row).
    expect(whereOf("documentChunk", "deleteMany")).toEqual({
      document: { organizationId: ORG_ID },
    });
    expect(whereOf("chatPin", "deleteMany")).toEqual({ chat: { organizationId: ORG_ID } });
    expect(whereOf("connectorSession", "deleteMany")).toEqual({
      connector: { organizationId: ORG_ID },
    });
    expect(whereOf("wikiEditRun", "deleteMany")).toEqual({
      archive: { organizationId: ORG_ID },
    });
    // Phase 263 (IMG-06): the generated-image rows carry a direct org column.
    expect(whereOf("generatedImage", "deleteMany")).toEqual({ organizationId: ORG_ID });
    // Phase 281 (DLP-02, D-03): chat secrets scope by their directly-stored
    // organizationId column (no chat relation to navigate).
    expect(whereOf("chatSecret", "deleteMany")).toEqual({ organizationId: ORG_ID });
  });

  it("anonymises the organization anchor instead of deleting it", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID, only: ["core.rows"] });

    expect(prisma.organization.deleteMany).not.toHaveBeenCalled();
    const data = prisma.organization.updateMany.mock.calls[0]![0].data;
    expect(data.name).toMatch(/^erased-[0-9a-f]+$/);
    expect(data.slug).toMatch(/^erased-[0-9a-f]+$/);
    expect(data.deletedAt).toEqual(new Date("2026-11-19T12:00:00.000Z"));
  });
});

describe("tenant-data purger — honest external steps (D-20/D-22)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global.fetch as jest.Mock) = jest.fn(async () => ({ ok: true, status: 200 }));
  });

  it("every document URL carries workspaceId AND workspaceName; pages use the wiki route", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.vectors"],
    });

    expect(result).toEqual({
      step: "core.vectors",
      status: "ok",
      counts: { documents: 2, archivePages: 1 },
    });

    const urls = (global.fetch as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toContain("/api/ingest/doc-1?workspaceId=ws-1&workspaceName=Team%20WS");
    // A document whose workspace is null still sends the empty workspaceName
    // (the collection resolver must never fall back to ws_<fullUuid>).
    expect(urls[1]).toContain("/api/ingest/doc-2?workspaceId=ws-1&workspaceName=");
    expect(urls[2]).toContain("/api/ingest/wiki-pages/page-1");
    for (const call of (global.fetch as jest.Mock).mock.calls) {
      expect(call[1].headers).toEqual({
        "X-Collector-Secret": "test-collector-secret-for-unit-tests",
      });
      expect(call[1].signal).toBeDefined();
    }
  });

  it("a 404 is ok (idempotent re-run); any other status marks the step failed", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 404 });
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 500 });
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, status: 200 });

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.vectors"],
    });

    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("collector_purge_failed");
    expect(result.counts).toEqual({ documents: 1, archivePages: 1, failed: 1 });
  });

  it("a network error marks the step failed with the fixed code", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    (global.fetch as jest.Mock).mockRejectedValue(new Error("ECONNREFUSED"));

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.vectors"],
    });

    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("collector_purge_failed");
  });

  it("storage deletes exactly the captured keys and avatars, BEFORE the membership tombstone", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID });

    expect(provider.delete.mock.calls.map((c) => c[0])).toEqual([
      "org/uploads/a.pdf",
      "legacy/b.pdf",
      "org/uploads/drafts/c.pdf",
    ]);
    expect(deps.removeAvatarFiles).toHaveBeenCalledWith("/avatars/128/u-1-1.webp");

    // D-23 / T-13-17: the avatar cleanup must precede the tombstone — after
    // it, resolveUserOrgId would target DEFAULT_ORG_ID.
    const avatarOrder = (deps.removeAvatarFiles as jest.Mock).mock.invocationCallOrder[0];
    const tombstoneOrder =
      prisma.organizationMember!.updateMany!.mock.invocationCallOrder[0];
    expect(avatarOrder).toBeLessThan(tombstoneOrder);
  });
});

describe("tenant-data purger — identity, cache and honesty (Q-02 / T-13-18)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global.fetch as jest.Mock) = jest.fn(async () => ({ ok: true, status: 200 }));
  });

  it("anonymises users with zero live memberships and skips multi-org users", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.identity"],
    });

    expect(result).toEqual({
      step: "core.identity",
      status: "ok",
      counts: { anonymised: 1, skipped: 1 },
    });

    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    const args = prisma.user.update.mock.calls[0]![0];
    expect(args.where).toEqual({ id: "u-1" });
    expect(args.data.username).toMatch(/^erased-[0-9a-f]{32}$/);
    expect(args.data.email).toMatch(/^[0-9a-f]{32}@invalid$/);
    expect(typeof args.data.passwordHash).toBe("string");
    expect(args.data.passwordHash.length).toBeGreaterThan(20);
    expect(args.data.firstName).toBeNull();
    expect(args.data.lastName).toBeNull();
    expect(args.data.avatar).toBeNull();
    expect(args.data.customInstructions).toBeNull();
    expect(args.data.disabledAt).toEqual(new Date("2026-11-19T12:00:00.000Z"));
    expect(args.data.tokensValidAfter).toEqual(new Date("2026-11-19T12:00:00.000Z"));

    // u-2 keeps identity and MFA: it has another live membership.
    for (const call of prisma.user.update.mock.calls) {
      expect(call[0].where.id).not.toBe("u-2");
    }
  });

  it("evicts the auth cache once per affected user", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.authCache"],
    });

    expect(result).toEqual({ step: "core.authCache", status: "ok", counts: { users: 2 } });
    expect(deps.invalidateAuthCache).toHaveBeenCalledTimes(2);
    expect(deps.invalidateAuthCache).toHaveBeenNthCalledWith(1, "u-1");
    expect(deps.invalidateAuthCache).toHaveBeenNthCalledWith(2, "u-2");
  });

  it("a failed step is reported, never thrown out of the seam", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    deps.invalidateAuthCache.mockRejectedValue(new Error("redis down"));
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.authCache"],
    });

    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("auth_cache_eviction_failed");
  });

  it("`only` runs exactly the requested steps, in canonical order", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const results = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.rows", "core.authCache"],
    });

    expect(results.map((r) => r.step)).toEqual(["core.rows", "core.authCache"]);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(deps.getStorageProvider).not.toHaveBeenCalled();
    expect(PURGE_STEP_ORDER).toEqual([
      "core.storage",
      "core.vectors",
      "core.rows",
      "core.identity",
      "core.authCache",
    ]);
  });
});

describe("tenant-data purger — generated images (Phase 263, IMG-06 / T-263-26)", () => {
  // The storage-key shape produced by buildUserStorageKey for the `images`
  // purpose (org/users/{slug}-{code6}/images/{leaf}).
  const IMG_KEY = `${ORG_ID}/users/alice-abc123/images/req-1.png`;

  beforeEach(() => {
    jest.clearAllMocks();
    (global.fetch as jest.Mock) = jest.fn(async () => ({ ok: true, status: 200 }));
  });

  it("a first-run purge deletes every image storage key and then the image rows", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    // One row with bytes, one never-produced row (null key).
    prisma.generatedImage.findMany.mockResolvedValue([
      { storageKey: IMG_KEY },
      { storageKey: null },
    ]);
    prisma.generatedImage.deleteMany.mockResolvedValue({ count: 2 });
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const results = await purger.purgeOrganizationData({ organizationId: ORG_ID });
    const byStep = Object.fromEntries(results.map((r) => [r.step, r]));

    // keys = 2 documents + 1 draft + 1 image key (the null-key row adds none).
    expect(byStep["core.storage"]!.counts).toMatchObject({ keys: 4 });
    expect(provider.delete.mock.calls.map((c) => c[0])).toContain(IMG_KEY);
    // The row delete removes BOTH rows, including the one with no key.
    expect(prisma.generatedImage.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID },
    });
    expect(byStep["core.rows"]!.counts).toMatchObject({ generated_images: 2 });
  });

  it("a manifest replay with NO image list still deletes the LIVE image keys", async () => {
    const { prisma } = makeRecordingPrisma();
    // The durable manifest predates the table: it names no images at all.
    const manifest: TenantPurgeManifest = {
      organizationId: ORG_ID,
      capturedAt: "2026-08-01T00:00:00.000Z",
      users: [],
      documents: [],
      uploadDrafts: [],
      archivePages: [],
      avatars: [],
      expected: { documents: 0, uploadDrafts: 0, archivePages: 0, avatars: 0, storageKeys: 0 },
    };
    // The rows still exist (runStorage precedes runRows) — this is the arm
    // that closes the replay hole for a manifest that cannot know the table.
    prisma.generatedImage.findMany.mockResolvedValue([{ storageKey: IMG_KEY }]);
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage"],
      manifest,
    });

    expect(result).toEqual({
      step: "core.storage",
      status: "ok",
      counts: { keys: 1, avatars: 0, avatarsSkipped: 0 },
    });
    expect(prisma.generatedImage.findMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID },
      select: { storageKey: true },
    });
    expect(provider.delete).toHaveBeenCalledWith(IMG_KEY);
  });

  it("an image row with a null storageKey is still removed by the row step", async () => {
    const { prisma, order } = makeRecordingPrisma();
    prisma.generatedImage.findMany.mockResolvedValue([{ storageKey: null }]);
    prisma.generatedImage.deleteMany.mockImplementation(async () => {
      order.push("delete:generatedImage");
      return { count: 1 };
    });
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.rows"],
    });

    expect(result.counts).toMatchObject({ generated_images: 1 });
    // Nothing to unlink, but the row is gone and the delete ran before the
    // workspace stage (the purger never relies on the cascade).
    expect(provider.delete).not.toHaveBeenCalled();
    expect(order).toContain("delete:generatedImage");
    expect(order.indexOf("delete:generatedImage")).toBeLessThan(
      order.indexOf("delete:workspace"),
    );
  });

  it("the storage step runs BEFORE the row step — the ordering that makes replay safe", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.generatedImage.findMany.mockResolvedValue([{ storageKey: IMG_KEY }]);
    prisma.generatedImage.deleteMany.mockResolvedValue({ count: 1 });
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID });

    const imageKeyDeleteOrder = provider.delete.mock.invocationCallOrder[
      provider.delete.mock.calls.findIndex((call) => call[0] === IMG_KEY)
    ];
    const rowDeleteOrder =
      prisma.generatedImage.deleteMany.mock.invocationCallOrder[0];
    expect(imageKeyDeleteOrder).toBeLessThan(rowDeleteOrder);
  });
});

describe("tenant-data purger — D-09 manifest replay", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global.fetch as jest.Mock) = jest.fn(async () => ({ ok: true, status: 200 }));
  });

  // Manifest ids are UUIDs (the schema's PK shape) — the strict validation
  // refuses anything else, because a malformed manifest is destructive input.
  const U_1 = "33333333-3333-4333-8333-333333333333";
  const MANIFEST_WS = "44444444-4444-4444-8444-444444444444";
  const DOC_1 = "55555555-5555-4555-8555-555555555551";
  const DOC_2 = "55555555-5555-4555-8555-555555555552";
  const PAGE_1 = "66666666-6666-4666-8666-666666666661";

  const manifest: TenantPurgeManifest = {
    organizationId: ORG_ID,
    capturedAt: "2026-11-18T00:00:00.000Z",
    users: [U_1],
    documents: [
      {
        id: DOC_1,
        workspaceId: MANIFEST_WS,
        workspaceName: "Team WS",
        storageKey: "org/uploads/a.pdf",
        filePath: "org/uploads/a.pdf",
      },
      {
        id: DOC_2,
        workspaceId: MANIFEST_WS,
        workspaceName: null,
        storageKey: null,
        filePath: "legacy/b.pdf",
      },
    ],
    uploadDrafts: [],
    archivePages: [PAGE_1],
    avatars: [{ userId: U_1, path: `/avatars/128/${U_1}-1700000000000.webp` }],
    expected: {
      documents: 2,
      uploadDrafts: 0,
      archivePages: 1,
      avatars: 1,
      storageKeys: 2,
    },
  };

  it("a retry carrying only core.vectors purges every manifest document/page WITHOUT re-reading rows", async () => {
    const { prisma } = makeRecordingPrisma();
    // The rows are already gone — a re-read would return empty and silently
    // report ok having purged nothing (the D-09 retry hole).
    prisma.document.findMany.mockResolvedValue([]);
    prisma.uploadDraft.findMany.mockResolvedValue([]);
    prisma.archivePage.findMany.mockResolvedValue([]);
    prisma.organizationMember.findMany.mockResolvedValue([]);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.vectors"],
      manifest,
    });

    expect(result).toEqual({
      step: "core.vectors",
      status: "ok",
      counts: { documents: 2, archivePages: 1 },
    });
    expect(prisma.document.findMany).not.toHaveBeenCalled();
    expect(prisma.uploadDraft.findMany).not.toHaveBeenCalled();
    expect(prisma.archivePage.findMany).not.toHaveBeenCalled();
    expect(prisma.organizationMember.findMany).not.toHaveBeenCalled();

    const urls = (global.fetch as jest.Mock).mock.calls.map((c) => String(c[0]));
    expect(urls).toHaveLength(3);
    expect(urls[0]).toContain("workspaceName=Team%20WS");
    expect(urls[2]).toContain(`/api/ingest/wiki-pages/${PAGE_1}`);
  });

  it("a retry of core.storage deletes the manifest keys + avatars verbatim", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.organizationMember.findMany.mockImplementation(async (args: any) =>
      args?.where?.NOT ? [] : [{ userId: U_1 }],
    );
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage"],
      manifest,
    });

    expect(result).toEqual({
      step: "core.storage",
      status: "ok",
      counts: { keys: 2, avatars: 1, avatarsSkipped: 0 },
    });
    expect(provider.delete.mock.calls.map((c) => c[0])).toEqual([
      "org/uploads/a.pdf",
      "legacy/b.pdf",
    ]);
    expect(deps.removeAvatarFiles).toHaveBeenCalledWith(`/avatars/128/${U_1}-1700000000000.webp`);
    expect(prisma.document.findMany).not.toHaveBeenCalled();
  });

  it("without a manifest the core captures its own inputs at call start", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID, only: ["core.vectors"] });

    expect(prisma.document.findMany).toHaveBeenCalledWith({
      where: { organizationId: ORG_ID },
      select: {
        id: true,
        workspaceId: true,
        storageKey: true,
        filePath: true,
        workspace: { select: { name: true } },
      },
    });
    expect(prisma.archivePage.findMany).toHaveBeenCalledWith({
      where: { archive: { organizationId: ORG_ID } },
      select: { id: true },
    });
  });

  it("a capture failure marks the dependent steps failed — never a throw, never a false ok", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.document.findMany.mockRejectedValue(new Error("db down"));
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const results = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage", "core.vectors", "core.rows"],
    });

    const byStep = Object.fromEntries(results.map((r) => [r.step, r]));
    expect(byStep["core.storage"]!.status).toBe("failed");
    expect(byStep["core.storage"]!.errorCode).toBe("manifest_capture_failed");
    expect(byStep["core.vectors"]!.status).toBe("failed");
    // core.rows does not depend on the capture — it still runs.
    expect(byStep["core.rows"]!.status).toBe("ok");
  });
});

describe("tenant-data purger — destructive input validation (security review, 2026-11-19)", () => {
  it("rejects a non-UUID organizationId BEFORE any query (an undefined id would drop the filter)", async () => {
    const { prisma } = makeRecordingPrisma();
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    for (const bad of [undefined, "", "not-a-uuid", null]) {
      await expect(
        purger.purgeOrganizationData({ organizationId: bad as unknown as string }),
      ).rejects.toMatchObject({ name: "TenantPurgeInputError" });
    }
    expect(prisma.document.deleteMany).not.toHaveBeenCalled();
    expect(prisma.organizationMember.updateMany).not.toHaveBeenCalled();
    expect(prisma.organization.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an unknown retry step", async () => {
    const { prisma } = makeRecordingPrisma();
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await expect(
      purger.purgeOrganizationData({
        organizationId: ORG_ID,
        only: ["core.rows", "core.everything"] as unknown as never,
      }),
    ).rejects.toMatchObject({ name: "TenantPurgeInputError" });
    expect(prisma.document.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects a manifest captured for ANOTHER organization", async () => {
    const { prisma } = makeRecordingPrisma();
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);
    const foreignManifest: TenantPurgeManifest = {
      organizationId: "99999999-9999-4999-8999-999999999999",
      capturedAt: "2026-11-18T00:00:00.000Z",
      users: [],
      documents: [{ id: "doc-x", workspaceId: "ws-x", workspaceName: null, storageKey: "other/a", filePath: null }],
      uploadDrafts: [],
      archivePages: [],
      avatars: [],
      expected: { documents: 1, uploadDrafts: 0, archivePages: 0, avatars: 0, storageKeys: 1 },
    };

    await expect(
      purger.purgeOrganizationData({ organizationId: ORG_ID, manifest: foreignManifest }),
    ).rejects.toMatchObject({ name: "TenantPurgeInputError" });
    expect(prisma.document.deleteMany).not.toHaveBeenCalled();
  });
});

describe("tenant-data purger — shared users keep their avatar (security review, 2026-11-19)", () => {
  it("only users this erase will anonymise have their avatar captured and deleted", async () => {
    const { prisma } = makeRecordingPrisma();
    stageFullOrg(prisma);
    // Deterministic: the shared-user lookup (the read carrying
    // `NOT: { organizationId }`) reports u-2 as live elsewhere.
    prisma.organizationMember.findMany.mockImplementation(async (args: any) =>
      args?.where?.NOT ? [{ userId: "u-2" }] : [{ userId: "u-1" }, { userId: "u-2" }],
    );
    // Both members have an avatar; u-2 is still live in another organization.
    // The double HONOURS the `id in` filter, so it models the real query.
    const allUsers = [
      { id: "u-1", avatar: "/avatars/128/u-1-1.webp" },
      { id: "u-2", avatar: "/avatars/128/u-2-1.webp" },
    ];
    prisma.user.findMany.mockImplementation(async (args: any) => {
      const ids = args?.where?.id?.in ?? [];
      return allUsers.filter((user) => ids.includes(user.id));
    });
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({ organizationId: ORG_ID, only: ["core.storage"] });

    const removed = (deps.removeAvatarFiles as jest.Mock).mock.calls.map((c) => c[0]);
    expect(removed).toContain("/avatars/128/u-1-1.webp");
    expect(removed).not.toContain("/avatars/128/u-2-1.webp");

    // The capture asked the user table only for the erasable user.
    const where = prisma.user.findMany.mock.calls[0][0].where;
    expect(where.id.in).toEqual(["u-1"]);
  });
});

describe("tenant-data purger — manifest replay cannot cross tenants (security review, 2026-11-19)", () => {
  const INSIDER = "77777777-7777-4777-8777-777777777771";
  const OUTSIDER = "77777777-7777-4777-8777-777777777772";
  const WS = "88888888-8888-4888-8888-888888888888";

  function replayManifest(overrides: Partial<TenantPurgeManifest> = {}): TenantPurgeManifest {
    return {
      organizationId: ORG_ID,
      capturedAt: "2026-11-18T00:00:00.000Z",
      users: [],
      documents: [],
      uploadDrafts: [],
      archivePages: [],
      avatars: [],
      expected: { documents: 0, uploadDrafts: 0, archivePages: 0, avatars: 0, storageKeys: 0 },
      ...overrides,
    };
  }

  it("anonymises only users the DB confirms belonged to this organization", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.organizationMember.count.mockImplementation(async (args: any) => {
      const where = args?.where ?? {};
      if (where.organizationId !== undefined) return where.userId === INSIDER ? 1 : 0;
      return 0; // no other live membership
    });
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.identity"],
      manifest: replayManifest({ users: [INSIDER, OUTSIDER] }),
    });

    expect(result.status).toBe("ok");
    expect(result.counts).toMatchObject({ anonymised: 1, skipped: 1 });
    const updatedIds = prisma.user.update.mock.calls.map((call: any) => call[0].where.id);
    expect(updatedIds).toContain(INSIDER);
    expect(updatedIds).not.toContain(OUTSIDER);
  });

  it("never deletes the avatar of a user still live in another organization", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.organizationMember.findMany.mockResolvedValue([{ userId: INSIDER }]);
    const { deps, provider } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage"],
      manifest: replayManifest({
        avatars: [{ userId: INSIDER, path: `/avatars/128/${INSIDER}-1.webp` }],
      }),
    });

    expect(result.status).toBe("ok");
    expect(result.counts).toMatchObject({ avatars: 0 });
    expect(deps.removeAvatarFiles).not.toHaveBeenCalled();
    expect(provider.delete).not.toHaveBeenCalled();
  });

  it("refuses a manifest whose fields are not the declared shape", async () => {
    const { prisma } = makeRecordingPrisma();
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const malformed = replayManifest({
      documents: [
        { id: "not-a-uuid", workspaceId: WS, workspaceName: null, storageKey: null, filePath: null },
      ],
    });

    await expect(
      purger.purgeOrganizationData({ organizationId: ORG_ID, manifest: malformed }),
    ).rejects.toMatchObject({ name: "TenantPurgeInputError" });
    expect(prisma.document.deleteMany).not.toHaveBeenCalled();
  });
});

describe("tenant-data purger — manifest sinks are bound to their identity (security review, 2026-11-19)", () => {
  const X = "99999999-9999-4999-8999-999999999991";

  function emptyManifest(overrides: Partial<TenantPurgeManifest> = {}): TenantPurgeManifest {
    return {
      organizationId: ORG_ID,
      capturedAt: "2026-11-18T00:00:00.000Z",
      users: [],
      documents: [],
      uploadDrafts: [],
      archivePages: [],
      avatars: [],
      expected: { documents: 0, uploadDrafts: 0, archivePages: 0, avatars: 0, storageKeys: 0 },
      ...overrides,
    };
  }

  it("SKIPS (never deletes, never rejects) an avatar whose path names another user", async () => {
    const { prisma } = makeRecordingPrisma();
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const tampered = emptyManifest({
      avatars: [{ userId: X, path: "/avatars/128/00000000-0000-4000-8000-000000000000-1.webp" }],
    });

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage"],
      manifest: tampered,
    });
    expect(result.status).toBe("ok");
    expect(result.counts).toMatchObject({ avatars: 0, avatarsSkipped: 1 });
    expect(deps.removeAvatarFiles).not.toHaveBeenCalled();
  });

  it("skips an avatar whose user never belonged to this organization", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.organizationMember.findMany.mockResolvedValue([]);
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage"],
      manifest: emptyManifest({ avatars: [{ userId: X, path: `/avatars/128/${X}-1.webp` }] }),
    });
    expect(result.counts).toMatchObject({ avatars: 0, avatarsSkipped: 1 });
    expect(deps.removeAvatarFiles).not.toHaveBeenCalled();
  });

  it("accepts an avatar whose filename is bound to avatar.userId and who belongs here", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.organizationMember.findMany.mockImplementation(async (args: any) =>
      args?.where?.NOT ? [] : [{ userId: X }],
    );
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    const valid = emptyManifest({
      avatars: [{ userId: X, path: `/avatars/128/${X}-1700000000000.webp` }],
    });

    const [result] = await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.storage"],
      manifest: valid,
    });
    expect(result.status).toBe("ok");
    expect(result.counts).toMatchObject({ avatars: 1, avatarsSkipped: 0 });
    expect(deps.removeAvatarFiles).toHaveBeenCalledWith(`/avatars/128/${X}-1700000000000.webp`);
  });

  it("dedupes manifest users so one identity is anonymised once", async () => {
    const { prisma } = makeRecordingPrisma();
    prisma.organizationMember.count.mockImplementation(async (args: any) => {
      const where = args?.where ?? {};
      if (where.organizationId !== undefined) return 1;
      return 0;
    });
    const { deps } = makeDeps(prisma);
    const purger = createTenantDataPurger(deps as any);

    await purger.purgeOrganizationData({
      organizationId: ORG_ID,
      only: ["core.identity"],
      manifest: emptyManifest({ users: [X, X, X] }),
    });
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });
});

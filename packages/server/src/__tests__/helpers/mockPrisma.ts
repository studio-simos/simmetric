// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Prisma mock factory — creates a deep-mocked Prisma client for unit tests.
 * Usage: const { prisma, resetAll } = createMockPrisma();
 */

export function createMockPrisma() {
  const prisma = {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      // quick 261001-wgv: register()'s license seat arm reads count
      // (checkUserSeatLimit); 0 = under the Community default of 5.
      count: jest.fn(async () => 0),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
      delete: jest.fn(),
    },
    project: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),

    },
    workspace: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    projectAccess: {
      findFirst: jest.fn(),
      // Phase 190 (SKIL-03): the skills list resolves the caller's
      // ProjectAccess-implied editor workspaces via findMany — the factory
      // needs the delegate or the routes suite crashes on the missing mock.
      findMany: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
      // Phase 215 gap closure (CR-03): the projects grant route upserts
      // ProjectAccess — the factory needs the delegate so the access suites
      // mock it.
      upsert: jest.fn(),
    },
    workspaceAccess: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      // Phase 189 (WSIS-03): grant/bulk endpoints upsert WorkspaceAccess —
      // the factory needs the delegate so workspaceAccess suites mock it.
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    // Phase 189 (WSIS-01): the personal-workspace service issues a
    // workspaceAgentConfig.upsert (POST /workspaces parity) inside its
    // transaction — the factory needs the delegate so personalWorkspace
    // suites mock it.
    workspaceAgentConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    apiKey: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    role: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    roleSectionVisibility: {
      // Phase 219 (SETP-01): the modify-flag upsert — resolver/visibility-PUT
      // route tests drive it through the factory.
      upsert: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      deleteMany: jest.fn(),
      delete: jest.fn(),
    },
    permission: {
      upsert: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    rolePermission: {
      upsert: jest.fn(),
      findMany: jest.fn(),
    },
    roleMenuSection: {
      upsert: jest.fn(),
      findMany: jest.fn(),
    },
    userRole: {
      create: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
      // 182-REVIEW WR-01 fix: seed.ts's exists-path admin heal now probes the
      // user's actual admin-role holding via userRole.findFirst — unit tests
      // that drive prisma/seed.ts (seed.test.ts) go through this factory, so
      // the delegate must exist (bare jest.fn() → undefined findFirst result
      // → heals as "member", the conservative branch).
      findFirst: jest.fn(),
      // Phase 279 (D-16): MFA policy role membership reads userRole.findMany.
      findMany: jest.fn().mockResolvedValue([]),
    },
    // Phase 279 (D-01/D-02): core-owned TOTP MFA delegates. All suites that
    // load the MFA service reach these; tests stub the arms they need.
    totpCredential: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      count: jest.fn(),
    },
    totpRecoveryCode: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      count: jest.fn(),
    },
    totpChallenge: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      count: jest.fn(),
    },
    systemConfig: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    // Phase 182 (182-04 Task 2, Rule 1): ensureDefaultOrgMembership is wired
    // into all 6 core user-creation sites (182-03); unit tests that exercise
    // seed/seedService/auth paths hit db.organizationMember via the shared
    // mock factory — without these delegates the deep mock hands back
    // undefined and every such suite throws (TypeError reading 'findFirst').
    organization: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      count: jest.fn(),
    },
    organizationMember: {
      findUnique: jest.fn(),
      // Phase 185 (185-02): routes now mount tenantContextMiddleware in the
      // chain (D-09) — the JWT arm resolves the org via findFirst here.
      // Default: a live default-org membership so single-org suites keep
      // their pre-tenant responses byte-identical ("1 org ⇒ behavior
      // unchanged" equivalence). Suites probing org-b override per-test.
      findFirst: jest.fn().mockResolvedValue({ organizationId: "org-default" }),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    // Phase 215 (VIS-06): the widened gates (rbac.ts requireProjectAccess /
    // requireWorkspaceAccess / resolveWorkspaceRole arm (c), projects list,
    // mcpPins, archiveImportService) resolve getVisibilityScope on EVERY
    // non-admin request — every createMockPrisma-based pin suite
    // (workspaceAccess.routes, documents*, uploads-adjacent, archive*,
    // skills.routes, resolveWorkspaceRole) reaches the userSponsorship
    // delegate; without it the deep mock hands back undefined and the
    // sponsorship query TypeErrors (missing-delegate class, server AGENTS.md).
    // Default [] ⇒ visibleSet [self] — byte-identical to the pre-215 literal
    // arms for plain users (D-01 regression floor). Suites needing sponsor
    // rollup (contentVisibilityMatrix) override per-test; NO default ROW —
    // [] is the correct no-sponsorships default.
    userSponsorship: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
    },
    widget: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),

    },
    widgetWorkspace: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    widgetSession: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    // Phase 185 (185-05): the widgetLead.create CR-01 probe (internalWidget
    // suite) drives the POST /lead handler — the factory needs the delegate.
    widgetLead: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    // Phase 221 (PRIVLOG): the ledger delegate — create default-resolves so
    // fire-and-forget record arms never reject in unmocked suites.
    privacyLedger: {
      create: jest.fn().mockResolvedValue({ id: "pl-1", kind: "local", pipeline: "other" }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    mCPConnection: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      // quick 260918-qts (T-QTS-02): the DELETE /:entryId in-use guard probes
      // mCPConnection.count — the delegate must exist or the route crashes
      // with "count is not a function".
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      // Phase 195 (WR-01): the CAS pending→authorized transition rides
      // updateMany — default resolves { count: 1 } (CAS won).
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
      delete: jest.fn(),
    },
    mcpCatalogEntry: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    providerPreset: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    provider: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    providerModel: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      // Phase 218 (218-01-01): refreshModels upserts discovered models —
      // the mock must expose the upsert arm (idempotent discovery pins).
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    // Phase 263 (IMG-02): the image request lifecycle — route suites create
    // rows, poll them, resolve one for streaming and flip cancelRequestedAt
    // through this delegate. Without it the deep mock hands back undefined
    // and the images route suite crashes (missing-delegate class).
    generatedImage: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),
      // Security review (2026-12-08): DELETE /api/users/:id purges the user's
      // image rows explicitly before the hard delete — the delegate needs the
      // deleteMany arm or the users route suite crashes (missing-delegate class).
      deleteMany: jest.fn(async () => ({ count: 0 })),
      count: jest.fn(),
      delete: jest.fn(),
      // Phase 264 (IMG-03/D-12): resolveImageQuota aggregates sizeBytes.
      aggregate: jest.fn(async () => ({ _sum: { sizeBytes: 0 } })),
    },
    ocrJob: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    chat: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      // Phase 274 (D-02): chatCreatedByBackfill counts remaining NULL owners
      // via chat.count — the delegate must exist (missing-delegate class).
      // Phase 274 (plan 04): the chat list's non-enumerating 404 counts the
      // caller's visible chats — default 0 (no visible chats) so unrelated
      // suites that do not stub count stay conservative.
      count: jest.fn().mockResolvedValue(0),
    },
    chatFolder: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    chatPin: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    chatMCPPin: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
      // quick 20261007-mcp-pin-fk: connection hard-deletes (generic route +
      // marketplace uninstall) delete the connection's pins BEFORE the row —
      // the ChatMCPPin.connection FK is onDelete: NoAction, so leaving them
      // trips P2003 (the quick-mcp-delete-500 blind 500).
      deleteMany: jest.fn(() => Promise.resolve({ count: 0 })),
    },
    chatMessage: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      // Phase 274 (plan 05): chatCrud DELETE /messages/:messageId removes the
      // message row — the delegate must exist or the route suite crashes on
      // the missing-delegate class documented in server AGENTS.md.
      delete: jest.fn(),
    },
    workspaceTokenUsage: {
      aggregate: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
    },
    // Phase 232 (COST-02): the CONNECTOR sessions (the cost-per-connector
    // driver drives findMany on them) — the suites stub per need.
    connectorSession: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      count: jest.fn(),
    },
    // quick 261015-gou: the SaaS markup singleton — suites stub
    // findUnique/upsert per the settle-arm contract above.
    saasMarkupConfig: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    // Phase 216 (D-03): cost-quota state tables — the hold-and-settle gate
    // arms (find/create/update/aggregate/deleteMany); suites stub what they
    // assert. quotaBalance default (create-if-missing) + holds pending Σ 0.
    quotaBalance: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async () => ({ id: "bal-mock", userId: "u", kind: "cost", limitCents: 0, spentCents: 0 })),
      update: jest.fn(async () => ({ id: "bal-upd" })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    quotaHold: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async () => ({ id: "hold-mock" })),
      update: jest.fn(async () => ({ id: "hold-upd" })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      aggregate: jest.fn(async () => ({ _sum: { estimateCents: 0 } })),
    },
    // Phase 207 (D-02): quota reset ledger delegate — suites stub the arms
    // they need; jest.fn() default keeps non-quota suites unchanged.
    quotaReset: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async () => ({})),
    },
    archive: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),

    },
    archivePage: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    // Phase 215 plan 05 (VIS-06, D-04): the wiki run arms widen on
    // wikiEditRun (wikiChat approve/reject/undo findFirst, history findMany,
    // reject update) — the contentVisibilityMatrix wiki describes stub these
    // arms where-respecting; the factory delegate keeps every other suite's
    // bare-jest.fn() behavior (undefined) unchanged.
    wikiEditRun: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),

    },
    archiveConfig: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    archiveSchemaTemplate: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    archiveImportJob: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    eventLog: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
    },
    backupLog: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    backupDestination: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(async () => ({ count: 0 })),

    },
    // users.ts DELETE ownership-transfer arms (chatConnector/htmlSnippet/
    // synthesisRun) — updateMany-only delegates (the route never reads them).
    chatConnector: {
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    htmlSnippet: {
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    synthesisRun: {
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    backupJob: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    document: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      // quick 260918-p3h (T-P3H-04 arm a): forwardToCollector's guarded
      // processing claim issues document.updateMany — the delegate must
      // exist or the route crashes with "updateMany is not a function".
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    documentChunk: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    // Phase 278 (D-01): the per-role document ACL delegate — accessService's
    // assertDocumentAccess reads rows in `roles` mode; the ACL route replaces
    // rows transactionally.
    documentRoleAccess: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(async () => ({ count: 0 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    uploadDraft: {
      // Phase 211 (DOCS-01, D-02): draft-arm pins — dispatchRagLeg persists
      // the soft FK via uploadDraft.update; stage/rename suites mock deeper.
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      // SAFE default: computeStorageUsage maps findMany rows (draft-chain
      // attribution) — an empty default keeps the upload suites 201/200
      // without per-suite stubs (the byte accounting sums NOTHING).
      findMany: jest.fn(async () => []),
      aggregate: jest.fn(() => Promise.resolve({ _sum: { fileSize: null } })),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      // users-delete ownership-transfer arm (2026-10-06)
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    ssoConfig: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    identityProvider: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    scimGroup: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    // Quick 260829-ony — DlpPattern CRUD (routes + pattern service unit tests).
    dlpPattern: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
      // Phase 192 (Rule 1/2): seedBuiltinDlpPatterns (seed.ts + boot
      // seedService) upserts the built-in rows keyed (organizationId, name).
      upsert: jest.fn(),
    },
    // Phase 204 (DEBT-SW-05): the DlpEntity delegate — the document text-edit
    // route's re-scan arm calls dlpEntityService.deleteEntityMap
    // (prisma.dlpEntity.deleteMany) to refresh stale entity rows; without the
    // delegate the deep mock hands back undefined and the documentsTextEdit
    // suite crashes with "deleteMany is not a function" (the missing-delegate
    // class documented in server AGENTS.md).
    dlpEntity: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    // Phase 281 (DLP-02, D-03): the ChatSecret vault delegate — the vault
    // service and the tenant purger's Stage 1 chat_secrets delete drive
    // prisma.chatSecret.* through this factory.
    chatSecret: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    // Phase 248 plan 04 (UNMASK-03): the three unmask arms call the
    // recordUnmaskEvent seam, whose fail-open try/catch would swallow a
    // missing-delegate TypeError as a "failed audit write" — leaving every
    // row assertion silently green-for-the-wrong-reason. The delegate must
    // exist so the create spy is real.
    dlpUnmaskEvent: {
      create: jest.fn(),
    },
    // Phase 190 (SKIL-01, Pitfall 7): the AgentSkill delegate — Plan 02
    // (skillService/skills.routes/registry suites) and Plan 03
    // (chatStreamSkillDlp) drive prisma.agentSkill.* through this factory;
    // without it the deep mock hands back undefined and those suites crash
    // (the "Cannot read properties of undefined" class documented in
    // server AGENTS.md for missing delegates).
    agentSkill: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    // Phase 202 (PLGM-01/02): the PluginInstall delegate — the 202-01 tracer
    // battery (pluginManager.test.ts: installFromZip + loadManagedPlugins)
    // and the 202-02+ route/loader suites drive prisma.pluginInstall.*
    // through this factory; without it the deep mock hands back undefined
    // and those suites crash (the missing-delegate class above).
    pluginInstall: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    // DEFAULT: EXECUTE the interactive/arrays form against the mock itself —
    // the documents/upload GAP-1 create-pair (checkStorageQuota + document +
    // attribution draft) rides a transaction; a passthrough keeps every
    // suite green without per-suite stubs (suites with SPECIFIC $transaction
    // pins override this impl AFTER — their impl wins).
    $transaction: jest.fn(async (fn: unknown) => {
      if (Array.isArray(fn)) return Promise.all(fn.map((op) => (op as () => Promise<unknown>)()));
      if (typeof fn === "function") return (fn as (tx: unknown) => Promise<unknown>)(prisma);
      return undefined;
    }),
    $queryRaw: jest.fn(),
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ "?column?": 1 }]),
    $executeRaw: jest.fn(),
    $executeRawUnsafe: jest.fn().mockResolvedValue(1),
  } as any;

  function resetAll() {
    for (const model of Object.values(prisma)) {
      if (typeof model === "object" && model !== null) {
        for (const fn of Object.values(model)) {
          if (jest.isMockFunction(fn)) {
            fn.mockReset();
          }
        }
      }
    }
  }

  return { prisma, resetAll };
}
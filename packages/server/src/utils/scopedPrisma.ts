// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * tenantScope — Prisma $extends query component: defense-in-depth read scoping
 * over the direct non-null-org models (Phase 185, SAAS-04b / D-03).
 *
 * Contract (pinned by scopedPrisma.test.ts + the tenantScopeSpike integration
 * suite — the mandatory prisma#3398 empirical verdict):
 *  - Top-level READ `where` on TENANT_READ_MODELS is AND-merged with the ALS
 *    store's organizationId. AND-merge composes — caller filters (incl.
 *    deletedAt) survive; a caller-supplied organizationId coexists inside the
 *    AND, it is never overwritten or dropped.
 *  - Relation-filter queries (where: { project: {...} }) are protected BY THE
 *    TOP-LEVEL AND: the extension cannot rewrite nested include/select
 *    subtrees (Prisma docs constraint, prisma#3398), but the injected
 *    top-level organizationId already excludes cross-org rows — demonstrated
 *    empirically on real PG in tenantScopeSpike.integration.test.ts.
 *  - findUnique / findUniqueOrThrow get the org as an EXTRA SCALAR filter
 *    beside the unique key (Prisma extendedWhereUnique, GA since 5.0). A
 *    WhereUniqueInput has no top-level AND, so the org is spread into the
 *    where rather than AND-merged; a cross-org row then matches nothing, the
 *    same fail-closed outcome the AND-merge gives the read ops. The store's org
 *    always wins over a caller-supplied one (forcing it is equivalent to
 *    AND-ing two different orgs: no row matches). upsert stays SKIPPED BY
 *    DESIGN (D-04 write semantics; its create arm would still need an explicit
 *    org at the call site).
 *  - create / createMany stay out per D-04 (schema @default + explicit set at
 *    the ~250 call sites — no extension-side org injection on writes).
 *  - Bypass store ({ bypass: true }) or ABSENT store (jobs/boot/seeds run
 *    outside ALS) → args pass through unmodified. The absent-store skip is
 *    what keeps global retention/reaper semantics intact (Pitfall-8-safe).
 *  - DEFAULT_ORG_ID fallback for an empty-string org is EXTENSION-ONLY
 *    (single-tenant air-gap equivalence) — never legal in the auth path
 *    (RESEARCH Anti-Patterns: fail-open org resolution).
 */

import { Prisma } from "@prisma/client";
import { DEFAULT_ORG_ID } from "@simmetric-chat/shared";
import { getTenantContext, type TenantStore } from "./tenantContext";

/**
 * Models carrying a DIRECT non-null organizationId column (schema.prisma
 * verified this session — 31 models). EXCLUDED: User/Role (global identity,
 * 182 D-01), SystemConfig (nullable-org geometry — Phase 183 owns it),
 * WidgetSession (no org column), Memory/DocumentChunk (Tier-B transitive
 * scoping via workspace/document), DlpPattern (CR-02, 185-05: the
 * extension's outer AND would exclude the DEFAULT-org built-in rows from
 * every non-default org's scan — DLP would fail open for PHI. Built-ins are
 * GLOBAL safety rails; dlpPatternService.getActivePatterns/listPatterns now
 * carry the org-explicit contract themselves
 * (isEnabled AND (organizationId = org OR isBuiltIn)) and the
 * mutation-route org assertions stay fail-closed — the explicit service
 * filter is the D-03 primary mechanism here, mirroring the
 * ProviderPreset/McpCatalogEntry documented class exemption).
 */
export const TENANT_READ_MODELS = new Set<string>([
  "ApiKey",
  "Archive",
  "ArchiveImportJob",
  "Chat",
  "ChatFolder",
  "ChatMessage",
  "Document",
  // Phase 248 (CORE-02 / UNMASK-06): the unmask audit table carries a direct
  // non-null organizationId column (like Widget / ChatConnector), so the
  // AND-merge is meaningful for every non-admin reader. The plugin mount is
  // admin-gated, and the admin bypass skips this extension — that read arm
  // therefore adds an explicit organizationId filter of its own (plan 07).
  "DlpUnmaskEvent",
  "MCPConnection",
  "OcrJob",
  "OrganizationMember",
  "Project",
  "ProjectAccess",
  "Provider",
  "ProviderModel",
  "PushSubscription",
  "SynthesisRun",
  "UploadDraft",
  // Web Studio models (WebStudio*) are plugin-owned: their delegates are not
  // queried by core code, so they are NOT tenant-scoped here (models moved to
  // schema-webstudio.prisma for the license boundary).
  "Webhook",
  "Widget",
  "WidgetWorkspace",
  "Workspace",
  "WorkspaceAccess",
  "WorkspaceAgentConfig",
  "WorkspaceTemplate",
  "WorkspaceTokenUsage",
  // Phase 190 (SKIL-01 A1): AgentSkill joins the AND-merge — custom skills are
  // org-created at the route (organizationId set explicitly on create) and
  // seeded builtin rows carry the default org, so no DlpPattern-class exemption
  // entry is needed. Cross-org custom reads fail closed via the AND-merge.
  "AgentSkill",
  // Phase 198 (ECCO-01, D-01): chat-inbound connectors are org-owned rows
  // (direct non-null organizationId sentinel like Widget) — the webhook tenant
  // slot (198-01b) runs inside runInTenant, so tenant reads AND-merge org.
  // ConnectorSession and ConnectorMessage stay OUT: neither has an
  // organizationId COLUMN, so the extension cannot inject one (a findUnique
  // with a nonexistent scalar is rejected by Prisma at runtime). Both are
  // Tier-B, scoped transitively through their org-owned ChatConnector row,
  // mirroring the WidgetSession exclusion note above.
  "ChatConnector",
  // Phase 263 (IMG-01/D-01): generated-image rows carry a direct non-null
  // organizationId; the request-path reads (status, serving, cancel) AND-merge
  // the caller's org. The worker runs outside ALS and asserts org explicitly.
  "GeneratedImage",
  // Phase 281 (DLP-02, WR-06): encrypted chat-secret vault rows carry a direct
  // non-null organizationId (plus workspaceId/chatId); tenant reads AND-merge
  // the active org in addition to the explicit scope filters in
  // chatSecretService.
  "ChatSecret",
  // Phase 202 (research Open Q 1): PluginInstall stays OUT — instance-scoped
  // admin surface (nullable org seam column, null = instance-scoped),
  // mirroring the ProviderPreset/McpCatalogEntry documented class exemption.
  // Managed by the admin who uploaded the zip (D6 trust model).
]);

/** Read + org-pinnable write ops (updateMany/deleteMany carry where). */
const TENANT_SCOPED_OPERATIONS = new Set<string>([
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
  "updateMany",
  "deleteMany",
]);

/**
 * PK-keyed operations: reads AND single-row writes. They take a
 * WhereUniqueInput (no top-level AND), so the org is spread beside the unique
 * key instead of AND-merged — see the contract bullet above. `update`/`delete`
 * fail closed the same way: a cross-org PK matches nothing (P2025), so neither
 * can touch another tenant's row. Kept in a separate set so the AND-merge path
 * stays untouched.
 */
const TENANT_UNIQUE_OPERATIONS = new Set<string>([
  "findUnique",
  "findUniqueOrThrow",
  "update",
  "delete",
]);

/**
 * Pure decision helper — the single source of the extension's semantics so the
 * unit matrix (scopedPrisma.test.ts) can pin the exact contract without a
 * client. Returns the args to pass downstream, or null to signal "skip".
 */
export function applyTenantReadScope({
  model,
  operation,
  args,
  store,
}: {
  model?: string;
  operation: string;
  args: { where?: unknown } & Record<string, unknown>;
  store?: TenantStore;
}): Record<string, unknown> | null {
  if (
    !model ||
    !TENANT_READ_MODELS.has(model) ||
    !store ||
    store.bypass
  ) {
    return null; // skip — pass args through unmodified
  }

  // PK-keyed ops (reads and single-row writes): spread the org beside the
  // unique key. A WhereUniqueInput cannot carry a top-level AND;
  // extendedWhereUnique accepts extra scalar filters, and the store's org wins
  // over a caller-supplied one so a cross-org row matches nothing — for update
  // and delete that is P2025, not a cross-tenant write.
  if (TENANT_UNIQUE_OPERATIONS.has(operation)) {
    const where = (args.where ?? {}) as Record<string, unknown>;
    return {
      ...args,
      where: {
        ...where,
        organizationId: store.organizationId || DEFAULT_ORG_ID,
      },
    };
  }

  if (!TENANT_SCOPED_OPERATIONS.has(operation)) {
    return null; // skip — pass args through unmodified
  }

  // AND-merge (compose, never replace): caller where incl. deletedAt survives;
  // a caller-supplied organizationId coexists inside the AND — never dropped.
  const orgFilter = { organizationId: store.organizationId || DEFAULT_ORG_ID };
  return {
    ...args,
    where: { AND: [orgFilter, args.where ?? {}] },
  };
}

/**
 * The $extends factory. Composed ONCE on the singleton (utils/prisma.ts) so
 * every existing `import prisma from "../utils/prisma"` call site flows
 * through the scoped extension.
 */
export function tenantScope() {
  return Prisma.defineExtension((client) =>
    client.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }) {
            const scoped = applyTenantReadScope({
              model,
              operation,
              args: args as { where?: unknown } & Record<string, unknown>,
              store: getTenantContext(),
            });
            if (scoped === null) {
              return query(args);
            }
            return query(scoped as typeof args);
          },
        },
      },
    }),
  );
}
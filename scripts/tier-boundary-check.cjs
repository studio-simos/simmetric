#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Tier boundary gate (quick 261026-1ib).
 *
 * The community (AGPL) tree must not grow new enterprise / SaaS / web-studio
 * surface without a conscious, reviewable boundary decision. The existing
 * `scripts/repo-boundary-check.cjs` gates private PACKAGE names; this gate
 * gates TIER IDENTIFIERS — the symbols, feature flags, path names and config
 * prefixes that make a file tier-specific even when it never imports the
 * private package.
 *
 * Why this exists: the public snapshot is tree-based (`git ls-files` minus
 * the `scripts/prepare-public-release.cjs` EXCLUDE list). Any tracked tier
 * file is published verbatim unless the exclusion list explicitly names it.
 * A reviewer must therefore be forced to decide, per file, whether tier code
 * belongs in the community tree (see the audit:
 * .planning/quick/261026-1ib-…/261026-1ib-AUDIT.md).
 *
 * Detection (two independent arms):
 *   1. TOKEN arm — a tier literal in a tracked text file (line-level).
 *   2. PATH arm  — a tier-named path (case-insensitive `web[-_]?studio`,
 *                  `saas`, `enterprise`) on a tracked file, even when the
 *                  body is empty. A new `saasThing.ts` is a boundary event
 *                  even before it has content.
 *
 * Structural skips (not runtime surface):
 *   - `.planning/`             private GSD artifacts, stripped from every public copy
 *   - `packages/shared/dist/`  tracked GENERATED mirror of packages/shared/src
 *   - `packages/frontend/docs/superpowers/`  the porting's plans, specs and
 *     acceptance records — documentation of past decisions, not runtime tier
 *   - any path containing `/__tests__/`, any basename matching `*.test.*`
 *     Tests are not runtime surface, and package-name leaks inside them are
 *     already covered by `scripts/repo-boundary-check.cjs`. The audit (§2)
 *     still inventories them where relevant.
 *   - this gate and its self-test (they carry the pattern literals by design)
 *
 * Allowlist: exact repo-relative path → `{ tier, reason, disposition, moveId }`.
 * The ONE prefix zone is `packages/frontend/src/i18n/` (the eight locale files
 * carry gated UI strings across tiers; they cannot move before the panels do).
 * `docs/` and `packages/server/prisma/migrations/` are allowlisted file-by-file,
 * never by prefix. Every entry carries a non-empty reason. A stale entry
 * (allowlisted path absent from the scanned tree) fails the gate — drift in
 * the other direction is a boundary decision left behind.
 *
 * `disposition` records what happens to the file: `stays-community` (the
 * default) or `pending-move` (Phase 241 moves it to the plugin). A
 * `pending-move` entry must name the `moveId` of a `surfaces[]` entry in
 * `packages/frontend/docs/boundary/pending-move.json`; the manifest is
 * mandatory and validated by `verifyManifest` in this same gate.
 *
 * Usage:
 *   node scripts/tier-boundary-check.cjs
 *   node scripts/tier-boundary-check.cjs --tree <dir>   # scan an assembled publication tree
 *
 * Exit code: 0 = no violations and no stale entries; 1 = violations printed
 * as `file:line: tier/pattern → snippet` (capped at 60) or the stale list.
 * Extending the allowlist is a conscious boundary decision: add the exact
 * path WITH A REASON, or fail CI.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/** Tier token groups — exact literals. First matching tier per line wins. */
const TIER_PATTERNS = {
  enterprise: [
    '@simmetric-chat/enterprise',
    'EnterprisePlugin',
    'registerAuditLogWriter',
    'registerConfigKeyValidator',
    'audit_log_immutable',
    'sso_enabled',
    'white_label',
    'backup_enabled',
  ],
  saas: [
    '@simmetric-chat/saas',
    'SaaSPlugin',
    'saas_pricing_markup',
    'schema-saas',
    'saasPricing',
    'saasMarkup',
    'registerQuotaEnforcer',
    'registerBillingProvider',
    'registerTenantProvisioner',
    'issueTenantLicense',
  ],
  webstudio: [
    '@simmetric-chat/web-studio',
    'WEBSTUDIO_',
    'WebStudioProject',
    'WebStudioAuditReport',
    'WebStudioSetting',
    'WebStudioPlugin',
    'registerUpgradeHandler',
    'webstudio:',
    'web_studio_',
  ],
};

/** Tier path signatures — applied to the repo-relative path, case-insensitive. */
const TIER_PATH_PATTERNS = {
  webstudio: /web[-_]?studio/i,
  saas: /saas/i,
  enterprise: /enterprise/i,
};

/** Structural skips — not violations by definition. */
const SKIP_PREFIXES = [
  '.planning/',
  'packages/shared/dist/',
  // The porting's plans, specs and acceptance records. They are documentation
  // of past decisions, not runtime tier surface: excluding the zone keeps the
  // allowlist a per-file boundary inventory instead of a documentation sweep.
  'packages/frontend/docs/superpowers/',
];

/** Basenames that are test files by convention (never runtime surface). */
const SKIP_BASENAME = /\.test\.[^/]+$/i;

/** This gate and its self-test (they carry the pattern literals by design). */
const SKIP_EXACT = ['scripts/tier-boundary-check.cjs', 'scripts/tier-boundary-check.test.cjs'];

/**
 * Documented prefix zones — the ONLY prefix allowlist. The eight frontend
 * locale files carry gated UI strings for every tier; they cannot move before
 * the panels do, and listing them one by one would hide that they are one
 * surface. `docs/` and `packages/server/prisma/migrations/` are NEVER prefix
 * allowlisted.
 */
const ALLOWLIST_PREFIXES = {
  'packages/frontend/src/i18n/':
    'the 8 locale files carry gated enterprise/SaaS UI strings in parity — one surface, moves with the panels (audit §5 L-6)',
};

/**
 * Exact-path allowlist, built from the live `git ls-files` + `git grep` scan
 * on 2026-10-26. Every entry names the boundary decision from the quick
 * 261026-1ib audit (§2 inventory classification). Add entries ONLY with a
 * specific reason; a stale entry fails the gate.
 */
const ALLOWLIST_RAW = {
  // ── Manifests, legal and agent-facing docs (contract level) ──────────────
  'AGENTS.md': 'monorepo/plugin architecture + boot order documentation (contract level, public-safe)',
  'CHANGELOG.md': 'records the boundary/extraction history — release artefact',
  'CONTRIBUTING.md': 'dual-license + plugin model contributor docs (contract level)',
  'LICENSE_EE.md': 'enterprise license terms (Phase 168 decision)',
  'LICENSE-COMMERCIAL.md': 'root symlink to packages/shared/LICENSE-COMMERCIAL.md — dual-license grant, names the plugin repos as licensees (contract level)',
  'NOTICE': 'dual-license NOTICE (AGPL + enterprise terms)',
  'packages/shared/LICENSE-COMMERCIAL.md': 'dual-license grant for the shared import kernel — names the three proprietary plugin repos as licensees',
  'package.json': '"@simmetric-chat/enterprise": link:../simmetric-enterprise — local dev link; siblings stripped from public copies',
  'knip.json': 'knip ignores sibling-consumed contract exports',
  'pnpm-lock.yaml': 'lockfile mirror of the workspace links (generated)',
  'pnpm-workspace.yaml': 'catalog/link entries for the private packages (Phase 142 D-04)',
  'scripts/repo-boundary-check.cjs': 'the sibling gate owns the private-package pattern literals by design',
  'scripts/tauri/spike-matrix.cjs':
    'phase-265 desktop harness writes throwaway private-package stubs in the build container to prove the community artifact boots without them (TAURI-01, 265-04)',
  'scripts/coolify-template-check.cjs':
    'negative-pattern gate: names the plugin package names its Community template must reject (contract level)',
  'scripts/prepare-public-release.cjs':
    'publication assembler strips the private sibling link deps from the published tree — it names the tier packages by design (2026-12-03 Coolify build fix)',
  '.env.example': 'the single exhaustive env template documents the WEBSTUDIO_* plugin keys (deployment contract)',
  'packages/frontend/docs/boundary/pending-move.json':
    'machine-readable Phase 241 contract — names the tier token per surface by design; validated by verifyManifest in this gate',

  // ── Deployment topology (contract level) ─────────────────────────────────
  'docker/docker-compose.yml': 'compose comments describe the enterprise/SaaS plugin posture',
  'docker/docker-compose.coolify.yml': 'Coolify deployment: /simmetric-web-studio mount + WEBSTUDIO_* env (plugin-absent on customer hosts)',

  // ── E2E helpers/specs that exercise gated surfaces ───────────────────────
  'e2e/lib/licenseGate.ts':
    'connectivity/license-gate e2e helper — the only remaining gate is widget_enabled (the connectors gate was removed with the Phase 247 community restore)',
  'e2e/marketplace-lifecycle.spec.ts': 'e2e spec exercising the enterprise-gated marketplace panel (audit_log_immutable)',
  'e2e/plugin-real-ui.spec.ts': 'contract spec asserting the plugin manifest carries each panel\'s licence filter input (backup_enabled, audit_log_immutable) — the flag is a render hint, never the gate',
  'e2e/widget-embed.spec.ts': 'e2e fixture for white-label branding (enterprise-gated)',

  // ── Docs — public-safe contract prose (doctrine rule 5), exact files only ─
  'docs/ADMIN.md': 'admin docs describe the gated enterprise surfaces (contract level)',
  'docs/API.md': 'contractual endpoint references (/api/system/saas-pricing, /api/enterprise/*)',
  'docs/ARCHITECTURE.md': 'plugin architecture + IoC registry prose',
  'docs/CONFIGURATION.md':
    'env reference for the single exhaustive .env.example template — documents the WEBSTUDIO_* plugin keys (deployment contract, same basis as .env.example)',
  'docs/COOLIFY.md': 'deployment runbook: plugin mount contracts + tenant-license minting',
  'docs/DEPLOYMENT.md': 'deployment prose naming the plugin topology',
  'docs/ENTERPRISE_LAUNCH.md': 'launch/delivery runbook naming the private repo',
  'docs/ENTERPRISE_LICENSE_TERMS.md': 'enterprise license terms (Phase 168 decision)',
  'docs/ENTERPRISE_PLUGIN.md': 'integration contract (only-seam invariant)',
  'docs/LDAP.md': 'enterprise LDAP plugin documentation',
  'docs/MIGRATION_AUDIT.md': 'generated migration audit lists the additive web_studio and saas migrations',
  'docs/PLUGINS.md':
    'public-safe contract prose: §5 documents the Phase 10 agent actor seam — the agentActorSeam capability flag and the X-WS-Actor claim, derived from the core-declared WEBSTUDIO_AGENT_CLAIM_SECRET env key (deployment/contract level, same basis as docs/CONFIGURATION.md)',
  'docs/REPO_BOUNDARIES.md': 'the Phase 220 boundary matrix (prior art for this audit)',
  // docs/REPO_SPLIT_HANDOFF.md (the split handoff) moved to .planning/handoffs/
  // — internal process doc, outside the publication tree and this scan.
  'docs/SERVICES.md': 'service docs naming plugin-owned services',
  'docs/WIDGET.md': 'widget docs describe the white-label (enterprise-gated) attributes',
  'docs/operations/sso-verification-runbook.md': 'SSO verification runbook (enterprise-gated surface)',

  // ── Prisma by-design fragments + additive migrations (exact files) ───────
  'packages/server/prisma/schema-enterprise.prisma': 'SSO model fragment in the community prisma dir BY DESIGN (Phase 141/143)',
  'packages/server/prisma/schema-saas.prisma': 'SaaS billing fragment in the community prisma dir BY DESIGN (schema-enterprise precedent)',
  'packages/server/prisma/schema-webstudio.prisma': 'Web Studio model fragment in the community prisma dir BY DESIGN (schema-enterprise/schema-saas precedent) — commercial-plugin physical tables live in fragments, never in schema.prisma',
  'packages/server/prisma/schema.prisma': 'core schema WITHOUT commercial-plugin models (web-studio moved to schema-webstudio.prisma); remaining allowlist: saas markup columns — audit §5 L-2, extraction deferred',
  'packages/server/prisma/migrations/20260928095328_saas_billing_models_additive/migration.sql': 'additive SaaS billing migration — historical record, additive-only discipline',
  'packages/server/prisma/migrations/20260929140000_saas_invitations_additive/migration.sql': 'additive SaaS invitations migration — historical record',
  'packages/server/prisma/migrations/20260929230000_saas_overage_invoiced_at_additive/migration.sql': 'additive SaaS overage migration — historical record',
  'packages/server/prisma/migrations/20261015120000_saas_pricing_markup/migration.sql': 'additive billedCost/markup migration — historical record',
  'packages/server/prisma/migrations/20261024190627_web_studio_models/migration.sql': 'additive web-studio tables migration — historical record (audit §5 L-1)',
  'packages/server/prisma/migrations/20261118120000_saas_tenant_selection/migration.sql': 'additive tenant-selection migration (Phase 11) — historical record, additive discipline',
  'packages/server/prisma/migrations/20261119120000_saas_auth_lifecycle/migration.sql': 'additive auth-lifecycle migration (Phase 12) — historical record, additive discipline',
  'packages/server/prisma/migrations/20261119140000_saas_invitation_delivery/migration.sql': 'additive invitation-delivery migration (Phase 12) — historical record, additive discipline',
  'packages/server/prisma/migrations/20261119150000_saas_privacy_ledger/migration.sql': 'additive tenant privacy-ledger migration (Phase 13) — historical record, additive discipline',
  'packages/server/prisma/migrations/20261126120000_saas_email_unique_lower/migration.sql': 'additive HARDEN-04/05/06 schema-integrity migration (sibling phase 19) — historical record, additive discipline',
  'packages/server/prisma/seed.ts': 'seeds webstudio:read/write permissions + role grants (audit §5 L-7)',

  // ── Plugin seams + shared machinery (THE require.resolve points) ─────────
  'packages/server/src/services/enterpriseLoader.ts': 'the enterprise require.resolve seam itself',
  'packages/server/src/services/saasLoader.ts': 'the SaaS require.resolve seam itself',
  'packages/server/src/services/webstudioLoader.ts': 'the web-studio require.resolve seam itself (v3 ctx)',
  'packages/server/src/services/pluginLoaderCore.ts': 'shared loader machinery: ctx factories, audit/config/limit IoC forwards',
  'packages/server/src/services/shutdownSequence.ts': 'reverse plugin teardown order (managed → webstudio → saas → enterprise)',
  'packages/server/src/services/upgradeDispatcher.ts': 'the v3 registerUpgradeHandler dispatcher — plugin-seam contract',
  'packages/server/src/services/managedLoader.ts': 'native-wins managed-loader resolver naming the plugin contract',
  'packages/server/src/services/pluginManagerService.ts': 'protected native packages list (:383-384) — private package NAMES only',
  'packages/server/src/index.ts': 'boot order calls loadEnterprisePlugin/loadSaaSPlugin/loadWebStudioPlugin',
  'packages/server/src/services/bootServer.ts': 'boot order calls loadEnterprisePlugin/loadSaaSPlugin/loadWebStudioPlugin (Phase 31 extraction of the index.ts mount chain — same basis as the index.ts entry)',
  'packages/server/src/services/bootDefaults.ts': 'defines the default loader bindings for the boot chain (Phase 31 extraction; loader call sites, same basis as the index.ts entry)',

  // ── Server package docs/manifest (contract level) ────────────────────────
  'packages/server/README.md': 'air-gap install prose documenting the plugin seams and gated surfaces (contract level)',
  'packages/server/package.json': 'declares the private packages as optional peer dependencies (contract level)',

  // ── License / tier enforcement + IoC slots ───────────────────────────────
  'packages/server/src/middleware/license.ts': 'requireFeature/requireFeatureLimit + the quota-enforcer IoC slot',
  'packages/server/src/services/licenseService.ts': 'license VERIFY side + tier overlay (public key by design)',
  'packages/server/src/services/pluginLicenseService.ts': 'per-plugin license resolution (contract level)',
  'packages/server/src/services/eventLogService.ts': 'registerAuditLogWriter IoC shim — community never imports enterprise',
  'packages/server/src/services/systemConfigService.ts': 'registerConfigKeyValidator + registerAuditLogWriter shims',
  'packages/server/src/services/billingProviderRegistry.ts': 'registerBillingProvider single-slot IoC (SaaS plugin sets it)',
  'packages/server/src/services/tenantProvisionerRegistry.ts': 'registerTenantProvisioner single-slot IoC (SaaS plugin sets it)',
  'packages/server/src/services/tenantResolverRegistry.ts': 'registerTenantResolver single-slot IoC (SaaS plugin sets it; core consumer resolveOrgFor — Phase 11 TEAM-06)',
  'packages/server/src/services/loginGuardRegistry.ts': 'registerLoginGuard single-slot IoC (SaaS plugin sets it; core consumer authService.login — Phase 12 AUTH-04)',
  'packages/server/src/services/tenantDataPurgerRegistry.ts': 'registerTenantDataPurger single-slot IoC (SaaS plugin sets it at context build — Phase 13 D-12)',
  'packages/server/src/services/tenantDataPurger.ts': 'core-owned GDPR tenant-data purger the plugin registers; its delete order is core knowledge, so stage 14 removes the commercial plugins\' rows (backup_destinations, web_studio_*) — Phase 13 D-12/D-28',

  // ── Enterprise gated server routes (402/UpgradePrompt, never crash) ──────
  'packages/server/src/routes/auth.ts': 'sso_enabled gate on the SSO status/initiation arm',
  'packages/server/src/routes/authLdapComposite.ts': 'community composite login fallback AFTER the plugins BY DESIGN (Phase 193)',
  'packages/server/src/routes/chat.ts': 'audit_log_immutable gate context on the admin event-log arm (:1268)',
  'packages/server/src/routes/internalWidget.ts': 'white_label gate on the internal widget branding arm',
  'packages/server/src/routes/mcp.ts': 'audit_log_immutable audit hook (:383) — gated, not extracted',

  // ── SaaS-specific implementation (audit §5 L-2 — move-to-plugin later) ───
  'packages/server/src/routes/chatCost.ts': 'community cost reporting; reads the frozen billed/original pair',

  // ── Web-studio product residue on main (audit §5 L-1) ────────────────────
  'packages/server/src/config/env.ts': 'WEBSTUDIO_* env schema keys (:483-508) — move-to-plugin candidate TB-07',
  'packages/server/src/services/seedService.ts': 'webstudio:read/write permission descriptions (:62-63)',
  'packages/server/src/utils/scopedPrisma.ts': 'WebStudioProject/AuditReport/Setting in the tenant-scope model list (:76-78)',

  // ── Phase 10 actor seam — core-owned signing machinery, no product code ──
  'packages/server/src/agent/actorClaim.ts':
    'core-owned HMAC signing of the X-WS-Actor claim; the JSDoc @param names WEBSTUDIO_AGENT_CLAIM_SECRET, the core-declared env key (config/env.ts), not web-studio product code',
  'packages/server/src/agent/mcpClient.ts':
    'core signs X-WS-Actor for source === "plugin" MCP calls (:90 signing, :800 abort) from the same core-declared env key; no web-studio import or product surface',

  // ── Shared contract kernel + catalog ─────────────────────────────────────
  'packages/shared/README.md': 'shared-package docs referencing the sibling consumers (contract level)',
  'packages/shared/src/constants/license.ts': 'the tier catalog: FEATURE_FLAGS + community/enterprise defaults',
  'packages/shared/src/constants/permissions.ts': 'permission + menu catalog (incl. webstudio:read/write and webStudio — TB-08)',
  'packages/shared/src/schemas/index.ts': 'knip-barrel notes naming the plugin contract consumers',
  'packages/shared/src/schemas/envEditor.schema.ts':
    'env key classification table must cover the WEBSTUDIO_* keys documented in .env.example (deployment contract)',
  'packages/shared/src/schemas/plugin.schema.ts': 'THE plugin contract: PluginContext, EnterprisePlugin/SaaSPlugin/WebStudioPlugin',
  'packages/shared/src/schemas/widget.schema.ts': 'white_label field on the widget settings schema (enterprise-gated)',

  // ── Enterprise gated frontend surfaces — MOVED to the plugin ─────────────
  // Phase 241 completed the move: the SSO, event-log, connectors, backup,
  // dlp-audit and SaaS pricing bodies were deleted from the community tree and
  // now live in the plugin chunks. The `pending-move.json` manifest is empty
  // (`surfaces: []`), so no `pending-move` allowlist entry may remain — the
  // gate rejects any entry that no surface references.

  // ── Frontend shared catalogs — stay community (the host keeps them) ──────
  'packages/frontend/src/components/settings/settings-section-body.tsx': {
    reason:
      'PLUGIN_HOSTS names the licence flags feeding LicenseFeatureNotice plus the community connectors notice — the upgrade copy, not product code; the panel bodies belong to the plugin',
    disposition: 'stays-community',
  },
  'packages/frontend/src/lib/query-keys.ts': {
    reason: 'shared query-key catalog incl. saasPricing.probe — consumer set spans community and plugin panels',
    disposition: 'stays-community',
  },
  'packages/frontend/src/lib/permission-groups.ts': {
    reason: 'shared permission/menu catalog incl. webstudio:read and webstudio:write — closed list mirrored from the server (moved verbatim from role-types.ts by Phase 240)',
    disposition: 'stays-community',
  },
  'packages/frontend/src/lib/visibility-types.ts': {
    reason: 'settings visibility lattice incl. the saasPricing entry — the host resolves visibility for every section',
    disposition: 'stays-community',
  },

  // ── Widget package ───────────────────────────────────────────────────────
  'packages/widget/src/widget/hooks/useWidgetConfig.ts': 'white_label gated branding attribute on the embeddable widget',
};

/**
 * Normalize the allowlist into the ONE entry shape:
 * `{ tier, reason, disposition, moveId }`.
 *
 * An entry may be a legacy string (valid outside `packages/frontend/src/**`)
 * or an object `{ reason, disposition?, moveId?, tier? }`. Tier is inferred
 * from the path signature when omitted; a file whose path carries no tier name
 * (a manifest, a doc, a cross-tier catalog) is classified `cross-tier`.
 * `disposition` defaults to `stays-community` so legacy entries stay valid.
 */
const ALLOWLIST = Object.fromEntries(
  Object.entries(ALLOWLIST_RAW).map(([rel, raw]) => {
    const entry = typeof raw === 'string' ? { reason: raw } : raw;
    if (!entry || typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
      throw new Error(`tier-boundary-check: allowlist entry ${rel} must carry a non-empty reason`);
    }
    return [
      rel,
      {
        tier: entry.tier ?? tierForPath(rel) ?? 'cross-tier',
        reason: entry.reason,
        disposition: entry.disposition ?? 'stays-community',
        moveId: entry.moveId,
      },
    ];
  })
);

const TEXT_EXT =
  /\.(c|m|j|t)sx?$|\.md$|\.ya?ml$|\.json$|\.cjs$|\.sql$|\.txt$|\.snap$|\.html$|\.css$|\.svg$|\.toml$|\.prisma$|\.env$|\.example$/i;

function normalize(rel) {
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isSkipped(rel) {
  if (SKIP_EXACT.includes(rel)) return true;
  if (SKIP_PREFIXES.some((p) => rel.startsWith(p))) return true;
  if (rel.includes('/__tests__/')) return true;
  if (SKIP_BASENAME.test(rel)) return true;
  return false;
}

function tierForPath(rel) {
  for (const [tier, re] of Object.entries(TIER_PATH_PATTERNS)) {
    if (re.test(rel)) return tier;
  }
  return null;
}

function isAllowlisted(rel) {
  if (Object.prototype.hasOwnProperty.call(ALLOWLIST, rel)) return true;
  return Object.keys(ALLOWLIST_PREFIXES).some((prefix) => rel.startsWith(prefix));
}

/**
 * Pure scan (self-testable): counts as a violation any tier token in a tracked
 * text file, or any tier-named path, that is neither structurally skipped nor
 * allowlisted.
 * @returns {{violations: Array<{file, line, tier, pattern, text}>, scanned: number}}
 */
function scanFiles(rootDir, files) {
  const violations = [];
  let scanned = 0;
  for (const raw of files) {
    const rel = normalize(raw);
    if (!rel) continue;
    if (isSkipped(rel)) continue;
    if (isAllowlisted(rel)) continue;
    if (!TEXT_EXT.test(rel)) continue;

    // PATH arm — a tier-named path is a boundary event even with an empty body.
    const pathTier = tierForPath(rel);
    if (pathTier) {
      violations.push({ file: rel, line: 0, tier: pathTier, pattern: `${pathTier} (path)`, text: rel });
    }

    let content;
    try {
      content = fs.readFileSync(path.resolve(rootDir, raw), 'utf8');
    } catch {
      continue;
    }
    scanned++;
    content.split('\n').forEach((lineText, idx) => {
      for (const [tier, patterns] of Object.entries(TIER_PATTERNS)) {
        const hit = patterns.find((pat) => lineText.includes(pat));
        if (hit) {
          violations.push({
            file: rel,
            line: idx + 1,
            tier,
            pattern: hit,
            text: lineText.trim().slice(0, 200),
          });
          break; // first tier per line is enough
        }
      }
    });
  }
  return { violations, scanned };
}

/**
 * Stale allowlist entries: an exact allowlisted path missing from the scanned
 * file list means the boundary decision outlived its file (drift in the other
 * direction). Prefix zones are exempt by construction.
 * @returns {string[]}
 */
function findStaleEntries(files) {
  const present = new Set(files.map(normalize));
  return Object.keys(ALLOWLIST).filter((rel) => !present.has(rel));
}

/** Recursively list files under `dir` (for `--tree` publication-tree scans). */
function walkTree(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.public-release') continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTree(abs, base, out);
    } else if (entry.isFile()) {
      out.push(path.relative(base, abs));
    }
  }
  return out;
}

/** The Phase 241 contract — mandatory in this tree, validated by this gate. */
const PENDING_MOVE_MANIFEST = 'packages/frontend/docs/boundary/pending-move.json';

/**
 * Validate the pending-move manifest against the allowlist and the scanned
 * file list. Collects errors instead of throwing, so `main` can print all of
 * them and the self-test can assert on each failure mode.
 *
 * The manifest is untrusted input: it names arbitrary paths and tier tokens.
 * Every path must be a normalized repo-relative path (no `..`, no absolute
 * path), must exist in the scanned tree, and must be an allowlist entry with
 * `disposition: "pending-move"` and the matching `moveId`. The token must
 * really occur in at least one of the surface's files. Every pending-move
 * allowlist entry must be referenced by exactly one surface.
 *
 * @param {object} opts
 * @param {object} opts.manifest parsed pending-move.json
 * @param {object} opts.allowlist normalized allowlist (`rel -> entry`)
 * @param {string[]} opts.files repo-relative paths present in the scanned tree
 * @param {(rel: string) => string} opts.readFile reads a repo-relative file
 * @returns {string[]} errors (empty array = valid)
 */
function verifyManifest({ manifest, allowlist, files, readFile }) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['must be a JSON object'];
  }
  if (manifest.version !== 1) errors.push(`version must be 1 (found ${JSON.stringify(manifest.version)})`);
  if (manifest.targetPhase !== 241) {
    errors.push(`targetPhase must be 241 (found ${JSON.stringify(manifest.targetPhase)})`);
  }
  if (!Array.isArray(manifest.surfaces)) {
    errors.push('surfaces must be an array');
    return errors;
  }

  const present = new Set(files.map(normalize));
  const seenIds = new Set();
  const fileReferences = new Map();

  for (const [index, surface] of manifest.surfaces.entries()) {
    const where = `surfaces[${index}]`;
    if (!surface || typeof surface !== 'object' || Array.isArray(surface)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    const id = surface.id;
    if (typeof id !== 'string' || id.trim() === '') {
      errors.push(`${where}.id must be a non-empty string`);
    } else if (seenIds.has(id)) {
      errors.push(`${where}.id "${id}" is duplicated`);
    } else {
      seenIds.add(id);
    }
    for (const field of ['panel', 'tier', 'token', 'slot', 'route']) {
      if (typeof surface[field] !== 'string' || surface[field].trim() === '') {
        errors.push(`${where}.${field} must be a non-empty string`);
      }
    }
    // Code review WR-10: `tier` was only checked for being a non-empty string,
    // so `tier: "banana"` passed against an `enterprise` allowlist entry. The
    // manifest is the contract Phase 241 consumes — a tier nobody can resolve
    // is a contract that reads as satisfied.
    if (typeof surface.tier === 'string' && surface.tier !== '' && !Object.hasOwn(TIER_PATTERNS, surface.tier)) {
      errors.push(
        `${where}.tier ${JSON.stringify(surface.tier)} is not a known tier (${Object.keys(TIER_PATTERNS).join(' | ')})`,
      );
    }
    if (!Array.isArray(surface.files) || surface.files.length === 0) {
      errors.push(`${where}.files must be a non-empty array`);
      continue;
    }

    let tokenSeen = false;
    for (const raw of surface.files) {
      if (typeof raw !== 'string' || raw.trim() === '') {
        errors.push(`${where}.files[] must be a non-empty string`);
        continue;
      }
      const rel = normalize(raw);
      if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(raw) || raw.includes('\\')) {
        errors.push(`${where}: ${raw} must be a normalized repo-relative path (absolute path or backslashes rejected)`);
        continue;
      }
      if (rel.split('/').includes('..')) {
        errors.push(`${where}: ${raw} must not contain '..'`);
        continue;
      }
      if (!present.has(rel)) {
        errors.push(`${where}: ${rel} is not in the scanned file list (untracked or outside the repo)`);
        continue;
      }
      fileReferences.set(rel, (fileReferences.get(rel) || 0) + 1);

      const entry = allowlist[rel];
      if (!entry) {
        errors.push(`${where}: ${rel} is not allowlisted`);
      } else {
        if (entry.disposition !== 'pending-move') {
          errors.push(`${where}: ${rel} must have disposition "pending-move" (found ${JSON.stringify(entry.disposition)})`);
        }
        if (entry.moveId !== id) {
          errors.push(`${where}: ${rel} must have moveId ${JSON.stringify(id)} (found ${JSON.stringify(entry.moveId)})`);
        }
        // WR-10: the surface's declared tier and the allowlist entry's tier are
        // two statements of the same fact; a manifest that disagrees with the
        // allowlist moves the file into the wrong tier in Phase 241.
        if (typeof surface.tier === 'string' && surface.tier !== '' && entry.tier !== surface.tier) {
          errors.push(`${where}: ${rel} is allowlisted as tier ${JSON.stringify(entry.tier)} but the surface declares ${JSON.stringify(surface.tier)}`);
        }
      }

      if (typeof surface.token === 'string' && surface.token !== '' && typeof readFile === 'function') {
        try {
          if (readFile(rel).includes(surface.token)) tokenSeen = true;
        } catch {
          // Unreadable content is reported by the token check below.
        }
      }
    }
    if (typeof surface.token === 'string' && surface.token !== '' && !tokenSeen) {
      errors.push(`${where}: token "${surface.token}" does not appear in any of its files`);
    }
  }

  for (const [rel, entry] of Object.entries(allowlist)) {
    if (!entry || entry.disposition !== 'pending-move') continue;
    const count = fileReferences.get(rel) || 0;
    if (count !== 1) {
      errors.push(`allowlist entry ${rel} is "pending-move" but referenced by ${count} surfaces (must be exactly 1)`);
    }
  }

  return errors;
}

function main() {
  const repoRoot = path.resolve(__dirname, '..');
  const treeIdx = process.argv.indexOf('--tree');
  let scanRoot = repoRoot;
  let files;

  if (treeIdx !== -1) {
    const target = process.argv[treeIdx + 1];
    if (!target) {
      console.error('✗ tier-boundary-check: --tree requires a directory argument');
      process.exit(1);
    }
    scanRoot = path.resolve(target);
    files = walkTree(scanRoot);
  } else {
    try {
      files = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      console.error('✗ tier-boundary-check: `git ls-files` failed — run inside the repo work tree');
      process.exit(1);
    }
  }

  // The manifest is mandatory: the Phase 241 contract must not be skipped in
  // silence. Validate it on every run (including `--tree`) before the scan.
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.resolve(scanRoot, PENDING_MOVE_MANIFEST), 'utf8'));
  } catch (err) {
    console.error(`✗ tier boundary manifest: pending-move.json: cannot read/parse — ${err.message}`);
    process.exit(1);
  }
  const manifestErrors = verifyManifest({
    manifest,
    allowlist: ALLOWLIST,
    files,
    readFile: (rel) => fs.readFileSync(path.resolve(scanRoot, rel), 'utf8'),
  });
  if (manifestErrors.length > 0) {
    console.error(`✗ tier boundary manifest: pending-move.json: ${manifestErrors.length} invalid entr${manifestErrors.length === 1 ? 'y' : 'ies'}`);
    for (const msg of manifestErrors) console.error(`   pending-move.json: ${msg}`);
    process.exit(1);
  }

  const { violations, scanned } = scanFiles(scanRoot, files);
  const stale = findStaleEntries(files);

  // Commercial-plugin Prisma models must NEVER be defined in the core
  // schema.prisma — they belong in the plugin's schema-*.prisma fragment
  // (schema-enterprise/schema-saas/schema-webstudio precedent). Physical
  // tables are core-repo assets, but the core file is the public AGPL
  // surface, so a `model WebStudio*` here is a boundary violation.
  const coreSchemaPath = path.resolve(scanRoot, 'packages/server/prisma/schema.prisma');
  try {
    const coreSchema = fs.readFileSync(coreSchemaPath, 'utf8');
    const commercialCoreModels = coreSchema
      .split('\n')
      .map((line, i) => ({ line, i: i + 1 }))
      .filter(({ line }) => /^model\s+WebStudio/.test(line.trimStart()))
      .map(({ i }) => i);
    if (commercialCoreModels.length > 0) {
      console.error(`✗ core schema boundary: packages/server/prisma/schema.prisma defines commercial-plugin models at line(s) ${commercialCoreModels.join(', ')}`);
      console.error('   Move them to packages/server/prisma/schema-webstudio.prisma (fragment merge is a no-op for the physical tables — no migration needed).');
      process.exit(1);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  if (violations.length > 0) {
    console.error(`✗ tier boundary violation(s): ${violations.length} (scanned ${scanned} tracked text files)`);
    for (const v of violations.slice(0, 60)) {
      const where = v.line === 0 ? `${v.file}: path-signature` : `${v.file}:${v.line}`;
      console.error(`   ${where}: ${v.tier}/${v.pattern} → ${v.text.slice(0, 140)}`);
    }
    if (violations.length > 60) console.error(`   … and ${violations.length - 60} more`);
    console.error('   Intentional? → extend ALLOWLIST in scripts/tier-boundary-check.cjs WITH A REASON.');
    console.error('   Otherwise move the surface to its plugin repo (see the quick 261026-1ib audit).');
    process.exit(1);
  }

  if (stale.length > 0) {
    console.error(`✗ tier boundary allowlist drift: ${stale.length} stale entr${stale.length === 1 ? 'y' : 'ies'}`);
    for (const rel of stale) console.error(`   ${rel} — allowlisted but absent from the scanned tree`);
    console.error('   Remove the stale entry (the boundary decision no longer has a file).');
    process.exit(1);
  }

  console.log(
    `✓ tier boundary gate: ${scanned} tracked files scanned, 0 tier violations outside the allowlist ` +
      `(${Object.keys(ALLOWLIST).length} allowlisted files, ${Object.keys(ALLOWLIST_PREFIXES).length} prefix zone; ` +
      `skip-prefixes: ${SKIP_PREFIXES.join(' ')})`
  );
}

module.exports = {
  TIER_PATTERNS,
  TIER_PATH_PATTERNS,
  ALLOWLIST,
  ALLOWLIST_PREFIXES,
  SKIP_PREFIXES,
  PENDING_MOVE_MANIFEST,
  verifyManifest,
  scanFiles,
  findStaleEntries,
};

if (require.main === module) main();

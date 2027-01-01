// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

// ===== Permission Definitions =====
// Stored as an enum table in Prisma.

export const PERMISSION_NAMES = [
  // Workspace permissions
  "workspace:read",
  "workspace:write",
  "workspace:delete",
  // Project permissions
  "project:read",
  "project:write",
  "project:delete",
  // Chat permissions
  "chat:read",
  "chat:write",
  "chat:delete",
  // Document permissions
  "document:read",
  "document:write",
  "document:delete",
  // Admin permissions
  "admin:users",
  "admin:settings",
  "admin:roles",
  // Creation permissions
  "project:create",
  "workspace:create",
  // Provider permissions
  "provider:read",
  "provider:write",
  // Archive permissions
  "archive:read",
  "archive:write",
  "archive:delete",
  // Backup permissions
  "backup:destination:read",
  "backup:destination:write",
  "backup:job:read",
  "backup:job:write",
  "backup:log:read",
  "backup:restore:write",
  // Phase 97 (MEM-01 D-02): memory permissions — 29th/30th. User manages their own
  // per-user-per-workspace memories (read + write); the auto-extraction (MEM-03)
  // uses `memory:write` server-side. `permissionNameSchema` (Zod enum) widens from
  // 28 to 30 values automatically. `DEFAULT_ADMIN_ROLE.permissions` spreads
  // `[...PERMISSION_NAMES]` so it auto-gains both.
  "memory:read",
  "memory:write",
  // Phase 100 (PLG-01 D-09): filter management permission — 31st. Admin +
  // superuser only (DEFAULT_ADMIN_ROLE spreads [...PERMISSION_NAMES] so it
  // auto-gains; DEFAULT_USER_ROLE intentionally does NOT include it). Gates
  // GET /api/filters + PATCH /api/filters/:name. No new menu section — Filters
  // is a sub-tab of Settings (handled in Plan 03 frontend).
  "filters:manage",
  // Phase 190 (SKIL-01 D-07): skills CRUD permission surface — 32nd–35th.
  // Admin role spreads [...PERMISSION_NAMES] so it auto-gains all four.
  // DEFAULT_USER_ROLE gains create/read/write/delete (users manage their own
  // personal skills, mirroring the memory:read/write Phase 97 pattern);
  // WR-04: skill:delete IS granted — the DELETE route still enforces
  // owner(createdBy)-or-admin server-side, and self-service deletion keeps
  // the max_skills count-at-provision limit escapable (a user who hits the
  // community limit can free headroom without an admin). Gates the /api/skills
  // CRUD routes (Plan 02) + the /skills management page (Plan 04).
  "skill:create",
  "skill:read",
  "skill:write",
  "skill:delete",
  // Phase 192 (DLP-04 D-10): document-PII unmask permission — 36th. Gates the
  // document-preview unmask variant (GET /:documentId/text?unmask=true) and
  // the chat stream-end re-composition (placeholders [PERSON_1] → decrypted
  // originals). Admin role spreads [...PERMISSION_NAMES] so it auto-gains;
  // DEFAULT_USER_ROLE intentionally does NOT include it — unmask is an
  // elevated capability, not a default user ability. Resolved per-request via
  // the Phase 189 resolveWorkspaceRole() machinery (never a parallel check).
  "dlp:unmask",
  // Phase 195 (MCPO-01 D-15): MCP OAuth management permission — 37th. Gates the
  // oauth start/revoke routes (POST /:id/oauth/start, DELETE /:id/oauth) via
  // requirePermission — deliberately separate from the router's default
  // requireAdmin so "configure but not authorize" delegations become possible.
  // Colon-separated supersedes the dotted mcp.connection.oauth.manage label in
  // ROADMAP SC-2 / spec §3.7 (Phase 198 D-04 precedent: colon wins, cosmetic).
  // Admin role spreads [...PERMISSION_NAMES] so it auto-gains;
  // DEFAULT_USER_ROLE intentionally does NOT include it — authorizing
  // connections toward external providers is an elevated admin capability.
  "mcp:oauth:manage",
  // Phase 198 (ECCO-01 D-04): external chat-connector permissions — 38th/39th.
  // Gates the connector CRUD + validate/webhook-setup/test-message routes
  // (connector:manage) and the list/detail/status reads (connector:view).
  // Colon-separated supersedes the dotted mcp.connection.oauth.manage
  // placeholder label in the v0.25-ROADMAP doc (Phase 195 D-04 precedent:
  // colon wins, cosmetic). Admin role spreads [...PERMISSION_NAMES] so both
  // auto-gain; DEFAULT_USER_ROLE intentionally does NOT include either —
  // configuring external chat channels is an elevated admin capability.
  "connector:manage",
  "connector:view",
  // Phase 202 (PLGM-05 D-08): plugin-manager permission — 40th. Gates the
  // /api/plugins CRUD/license/restart routes via requirePermission (202-04).
  // The spec's "32nd" count is STALE — PERMISSION_NAMES.length is 39 today
  // (skill:create..delete 32-35th, dlp:unmask 36th, mcp:oauth:manage 37th,
  // connector:manage/view 38-39th), so this lands as the 40th entry.
  // Admin role spreads [...PERMISSION_NAMES] so it auto-gains;
  // DEFAULT_USER_ROLE intentionally does NOT include it — installing
  // server-side plugins executes their code in-process (D6 trust model:
  // the admin who uploads the zip is the trust boundary), an elevated
  // admin capability by construction.
  "plugins:manage",
  // Phase 206 (AGENCY-01..03 D-07): web-agency sub-user management — 41st.
  // Gates the /api/agency CRUD routes via requirePermission — deliberately
  // NOT requireAdmin (that would exclude the exact audience this phase
  // creates). Admin role spreads [...PERMISSION_NAMES] so it auto-gains;
  // DEFAULT_USER_ROLE does NOT include it. DELEGATION_DENYLIST marks it
  // non-delegable — an agency holding it must not be able to re-grant it
  // (2-level hierarchy, D-03).
  "agency:users:manage",
  // Phase 209 (COSTS-02/03, D-09): per-user model-pricing configuration — 42nd.
  // Gates the per-user pricing PUT/DELETE/copy routes via requirePermission.
  // Admin role spreads [...PERMISSION_NAMES] so it auto-gains; deliberately
  // NOT in DELEGATION_DENYLIST — a Web Agency holding it may configure pricing
  // for its OWN sub-users (sponsor-scoped routes, 206 D-04 idiom). NOT
  // self-service: the routes never accept a non-scoped target (analytics
  // integrity, 209 CONTEXT D-09).
  "user:costs:manage",
  // Phase 213 (VIS-01/03, D-01): event-log read access — 43rd. Gates the
  // enterprise /api/event-logs route (license flag audit_log_immutable STAYS).
  // Admin auto-gains via [...PERMISSION_NAMES]; deliberately NOT in
  // DELEGATION_DENYLIST — delegated through the 206 lattice (reading generated
  // events is not elevated, 209 precedent). Web Agency default gains it + the
  // eventLog menu section (updates 206 D-19).
  "eventlog:read",
  // Phase 214 (VIS-04/05, D-01): analytics read access — 44th. Replaces the
  // requireAdmin monolith on /api/system/analytics/* and /api/widgets/analytics/*
  // (scoped per-role reads ride the SAME endpoints, 213 D-10 idiom). Admin
  // auto-gains via [...PERMISSION_NAMES]; deliberately NOT in
  // DELEGATION_DENYLIST — reading one's own/sponsored-usage statistics is not
  // elevated (eventlog:read precedent). Web Agency default gains it + the
  // analytics menu section (updates 206 D-19/213 D-19).
  "analytics:read",
  // Quick 261005-scn (WOWN-01, D-02): widget-ownership management — 45th,
  // APPEND-ONLY (the seed_rbac() static twin list is order-pinned — Pitfall 8
  // ledger). Gates the NON-admin arm of the widget lifecycle: POST /api/widgets
  // (create-within-ceiling) + the per-widget user-grant surface. NOT
  // requireAdmin — the exact audience is the non-admin OWNER whose ceiling
  // an admin assigns (NULL resolves 0 fail-closed, so the permission alone
  // grants nothing until a ceiling exists). Admin role spreads
  // [...PERMISSION_NAMES] so it auto-gains; DEFAULT_USER_ROLE includes it
  // (own-widget lifecycle is the default user's widget-area capability,
  // quota-gated); Utente Cloud does NOT (least-privilege D-18).
  "widget:manage",
  // Phase 221 (PRIVLOG-03/04): privacy-ledger read — 46th, APPEND-ONLY.
  // Gates GET /api/privacy-ledger (the online/local request ledger, its OWN
  // route — NOT the enterprise event-logs). Admin auto-gains via
  // [...PERMISSION_NAMES]; deliberately NOT in DELEGATION_DENYLIST — a Web
  // Agency holding it reads only the filtered visibility granted (the route
  // rides the org/visible-set contract like eventlog:read, Phase 213).
  "privacy:ledger:read",
  // Phase 2 (CORE-04): Web Studio read — 47th, APPEND-ONLY (the seed_rbac()
  // static twin list is order-pinned — Pitfall 8 ledger). Gates the IDE shell
  // and read-only project views. Admin auto-gains via [...PERMISSION_NAMES];
  // granted to DEFAULT_USER_ROLE and DEFAULT_WEB_AGENCY_ROLE. Deliberately
  // NOT in DELEGATION_DENYLIST (see the decision note beneath the list).
  "webstudio:read",
  // Phase 2 (CORE-04): Web Studio write — 48th, APPEND-ONLY. Gates project
  // create/modify. Admin auto-gains via the spread; granted to
  // DEFAULT_USER_ROLE and DEFAULT_WEB_AGENCY_ROLE. The per-project access
  // check and the freemium count are Phase 3 — this permission opens the
  // surface, it does not bound it (T-2-06, accepted).
  "webstudio:write",
  // Phase 263 (IMG-01, D-12): image generation — 49th, APPEND-ONLY (the
  // seed_rbac() static twin list is order-pinned — Pitfall 8 ledger). Gates
  // the image generate/cancel routes; the endpoints additionally pass the
  // `image_generation` licence flag (402). Admin auto-gains via the spread;
  // granted to DEFAULT_USER_ROLE and DEFAULT_WEB_AGENCY_ROLE, NOT to the
  // least-privilege Utente Cloud (see the role grants below).
  "image:generate",
] as const;

export type PermissionName = (typeof PERMISSION_NAMES)[number];

export const permissionNameSchema = z.enum(PERMISSION_NAMES);

// ===== Phase 206 (AGENCY-03 D-08): delegation denylist =====
// THE lattice guard rail: permissions a Web Agency can NEVER grant to its
// sub-users, on top of the subset-of-own rule (granted ⊆ own effective).
// THE LANDMINE: isAdmin() (server utils/auth.ts) is keyed on admin:settings
// — ANY role carrying it IS an admin to every middleware. The admin:* prefix
// rule keeps admin terminal (AGENCY-03 "admin ruolo terminale"); the exact
// set covers the other elevated/terminal capabilities. New elevated
// permissions added in later phases MUST be appended here.
export const DELEGATION_DENYLIST: {
  prefixRules: readonly string[];
  exact: readonly PermissionName[];
} = {
  prefixRules: ["admin:"],
  exact: [
    "plugins:manage",
    "backup:destination:read",
    "backup:destination:write",
    "backup:job:read",
    "backup:job:write",
    "backup:log:read",
    "backup:restore:write",
    "dlp:unmask",
    "mcp:oauth:manage",
    "connector:manage",
    "agency:users:manage",
  ],
} as const;

// Phase 2 (CORE-04) design decision, recorded deliberately: `webstudio:write`
// is NOT in DELEGATION_DENYLIST. The audience for this capability is the Web
// Agency itself (it builds and edits client sites), so a sponsor must be able
// to delegate it. The real gate is the Phase 3 per-project access check plus
// the freemium count, not the permission name. Revisit only if a future phase
// attaches a tenant-wide destructive action to this name.

/** Phase 206 (D-08): a permission is delegable when it is neither an exact
 * denylist member nor under a denylist prefix rule. Failure mode is
 * deny-by-default for unknown-shaped names (fail-closed). */
export function isDelegatable(permission: PermissionName): boolean {
  if (DELEGATION_DENYLIST.exact.includes(permission)) return false;
  return !DELEGATION_DENYLIST.prefixRules.some((prefix) => permission.startsWith(prefix));
}

// ===== users-badge quick (2026-10-06 "subsection-visibility-lattice") =====
// Phase 219 extension: the visibility/modify lattice descends to EVERY
// settings SUB-SECTION (the 34 <SubSection> mounts of SettingsPage).
//
// SETTINGS_SUBSECTION_PERMISSIONS — the per-sub permission-OR fallback,
// mirroring VERBATIM the hard-coded `show={has(...)}` gates that rendered
// these panels before the lattice (the fallback = the previous behavior:
// zero behavior change without override rows). Empty list = visible to every
// authenticated user. An override row (visible=false) SUBTRACTS; a row
// visible=true is meaningful ONLY within the permission reality (the
// anti-mismatch rule 219: the flag cannot open a route the write-permission
// closes — the panels' mutations remain requireAdmin/admin:*-gated).
//
// SETTINGS_SUBSECTION_PARENT — the tab each sub-section belongs to (the
// resolver gates sub-visibility behind the parent tab; the roles editor
// groups the rows under their parent; the readOnly expressions' modify
// domain rides this parent too).
export const SETTINGS_SUBSECTION_PERMISSIONS: Record<string, PermissionName[]> = {
  // profile
  personalInfo: [],
  customInstructions: [],
  languages: ["admin:settings"],
  providerKeys: [], // COSTS-01 self-service BYO keys
  // llm
  providers: ["provider:read", "provider:write"],
  llmEmbedding: ["admin:settings"],
  // security
  roles: ["admin:roles"],
  users: ["admin:users", "agency:users:manage"],
  workspaceAccess: ["admin:settings"],
  license: ["admin:settings"],
  nonAdminUpload: ["admin:settings"],
  notifications: ["admin:settings"],
  mailRegistration: ["admin:settings"],
  // advanced
  vectorDB: ["admin:settings"],
  ocrEngine: ["admin:settings"],
  apiKeys: ["admin:settings"],
  quotaUsage: [],
  mcpConnections: ["admin:settings"],
  connectors: ["connector:view"],
  htmlSnippets: ["admin:settings"],
  maintenance: ["admin:settings"],
  backups: ["backup:destination:read", "backup:job:read", "backup:log:read"],
  dlp: ["admin:settings"],
  quotaPresets: ["admin:settings"],
  webSearch: ["admin:settings"],
  agentWatchdog: ["admin:settings"],
  reranker: ["admin:settings"],
  vapid: ["admin:settings"],
  filters: ["filters:manage"],
  dlpAudit: ["admin:settings"],
  // Phase 221 (PRIVLOG-03): the privacy ledger — gated by the DEDICATED
  // permission (NOT the admin:settings monolith): it rides the 46° grant.
  privacyLedger: ["privacy:ledger:read"],
  dlpPatterns: ["admin:settings"],
  // quick 261015-gou: the SaaS pricing markup panel — admin:settings.
  saasPricing: ["admin:settings"],
  // quick 261020-gf1: the per-widget cost-attribution switch — admin:settings
  // (the billing family — the saasPricing precedent: a spend redirect is a
  // BILLING decision, never a widget-settings write; the panel rides the
  // admin widget-list + the PUT /:id admin gate).
  widgetCostAttribution: ["admin:settings"],
  // Quick 261020-x8b: the widget embed snippet generator — admin:settings (the
  // panel picks a widget and pastes data-widget-id=<widgetId>; the legacy
  // workspace-keyed panel was orphaned by the 180-01 sweep and remounted here).
  embed: ["admin:settings"],
  templates: ["admin:settings"],
  chatData: [],
  // Phase 264 (IMG-03): the admin Images panel (retention + quota).
  images: ["admin:settings"],
  // Phase 282 (D-09): the admin env editor and runtime-parameters panels.
  "configurazione-env": ["admin:settings"],
  "parametri-runtime": ["admin:settings"],
  // Phase 290 (DIAG-01, D-02): the admin diagnostics settings panel.
  diagnostica: ["admin:settings"],
  resetDb: ["admin:settings"],
  // team
  agencyUsers: ["agency:users:manage"],
} as const;

export const SETTINGS_SUBSECTION_PARENT: Record<string, string> = {
  personalInfo: "profile",
  customInstructions: "profile",
  languages: "profile",
  // Phase 233 (D-06): providerKeys moved profile -> llm in the page; the map
  // still said "profile", so the server graded the sub behind the WRONG tab.
  providerKeys: "llm",
  providers: "llm",
  llmEmbedding: "llm",
  roles: "security",
  users: "security",
  workspaceAccess: "security",
  license: "security",
  nonAdminUpload: "security",
  notifications: "security",
  mailRegistration: "security",
  // Quick 261020-wqz: BOTH OCR voices + the vector DB moved under the LLM
  // tab (Provider LLM family — the operator view: one engine block).
  vectorDB: "llm",
  ocrEngine: "llm",
  apiKeys: "advanced",
  quotaUsage: "advanced",
  mcpConnections: "advanced",
  connectors: "advanced",
  htmlSnippets: "advanced",
  maintenance: "advanced",
  backups: "advanced",
  dlp: "advanced",
  quotaPresets: "advanced",
  webSearch: "advanced",
  agentWatchdog: "advanced",
  reranker: "advanced",
  vapid: "advanced",
  filters: "advanced",
  dlpAudit: "advanced",
  privacyLedger: "advanced",
  dlpPatterns: "advanced",
  widgetCostAttribution: "advanced", // 261020-gf1: the spend/billing voice (menu/page parity)
  embed: "advanced", // 261020-x8b: the site-embed snippet voice (widget family)
  saasPricing: "advanced",
  templates: "advanced",
  chatData: "advanced",
  images: "advanced",
  "configurazione-env": "advanced",
  "parametri-runtime": "advanced",
  diagnostica: "advanced",
  resetDb: "advanced",
  agencyUsers: "team",
  // The appearance tab IS its own section (single-component tab). It was the
  // one id missing from this map, so a tab-derivation would have found none.
  appearance: "appearance",
} as const;

export const SETTINGS_SUBSECTION_KEYS = Object.keys(SETTINGS_SUBSECTION_PERMISSIONS);

/**
 * The MODIFY-DOMAIN per sub-section (users-badge quick 2026-10-06): the readOnly
 * expression's argument VERBATIM as it exists today on the mounts — the
 * sub's no-override modify fallback = the resolution of THAT domain (the
 * readOnly={ !modifyFor("X") } expressions are byte-preserved). EMPTY string
 * = the mounts WITHOUT a readOnly attribute (apiKeys/apiKeys-style panels,
 * self-service quotaUsage/chatData/etc.): always modifiable when shown
 * (their internal permission gating governs; the deny-wins rows still lock).
 */
export const SETTINGS_SUBSECTION_MODIFY_DOMAIN: Record<string, string> = {
  personalInfo: "",
  customInstructions: "",
  languages: "security",
  providerKeys: "",
  providers: "llm",
  llmEmbedding: "advanced",
  roles: "security",
  users: "",
  workspaceAccess: "security",
  license: "security",
  nonAdminUpload: "security",
  notifications: "security",
  mailRegistration: "advanced",
  vectorDB: "advanced",
  ocrEngine: "advanced",
  apiKeys: "",
  quotaUsage: "",
  mcpConnections: "advanced",
  connectors: "",
  htmlSnippets: "advanced",
  maintenance: "advanced",
  backups: "",
  dlp: "advanced",
  quotaPresets: "advanced",
  webSearch: "advanced",
  agentWatchdog: "advanced",
  reranker: "advanced",
  vapid: "advanced",
  filters: "advanced",
  dlpAudit: "advanced",
  privacyLedger: "advanced",
  dlpPatterns: "advanced",
  // quick 261020-gf1: the attribution WRITE rides the admin PUT — the modify
  // domain is the advanced/advanced parent (the billing family idiom).
  widgetCostAttribution: "advanced",
  embed: "advanced", // 261020-x8b: snippet generation is an admin write
  saasPricing: "advanced",
  templates: "advanced",
  chatData: "",
  images: "advanced",
  "configurazione-env": "advanced",
  "parametri-runtime": "advanced",
  diagnostica: "advanced",
  resetDb: "advanced",
  agencyUsers: "",
} as const;

// ===== Default Role Definitions =====
// These are seeded on first boot via prisma/seed.ts

const DEFAULT_ADMIN_ROLE = {
  name: "admin",
  description: "Full access to all features and settings",
  isDefault: true,
  permissions: [...PERMISSION_NAMES] as PermissionName[],
} as const;

const DEFAULT_USER_ROLE = {
  name: "user",
  description: "Standard user with limited access",
  isDefault: true,
  permissions: [
    "workspace:read",
    "chat:read",
    "chat:write",
    "document:read",
    "document:write",
    "archive:read",
    "provider:read",
    "project:create",
    "workspace:create",
    // Phase 97 (MEM-01 D-02): user manages their own memories (read + write).
    // The auto-extraction (MEM-03) uses `memory:write` server-side, not user-facing.
    "memory:read",
    "memory:write",
    // Phase 190 (SKIL-01 D-07): users manage their own personal skills —
    // create/read/write/delete (WR-04: the DELETE route still enforces
    // owner-or-admin server-side; self-service deletion keeps max_skills
    // escapable without admin intervention).
    "skill:create",
    "skill:read",
    "skill:write",
    "skill:delete",
    // Quick 261005-scn (WOWN-01, D-02): own-widget lifecycle (POST within
    // the admin-assigned ceiling; PUT settings; grant users to own widgets).
    // Fail-closed: ceiling NULL resolves 0 — the permission alone creates
    // nothing until an admin assigns a quota.
    "widget:manage",
    // Phase 2 (CORE-04): Web Studio — the default user edits their own site.
    // The per-project access gate and the freemium limit stay in Phase 3.
    "webstudio:read",
    "webstudio:write",
    // Phase 263 (IMG-01, D-12): the default user may generate images. The
    // v0.39 image composer ships to the community web chat; the cost gate is
    // the per-request hold/settle, not the role. Owner ratification pending.
    "image:generate",
  ] as PermissionName[],
} as const;

// Phase 206 (CLOUD-01 D-18): least-privilege cloud-user role — chat +
// knowledge/RAG + own memories; NO project/workspace creation, NO uploads,
// NO admin anything. Landing role for Phase 208 self-registration (CLOUD-05).
const DEFAULT_CLOUD_USER_ROLE = {
  name: "Utente Cloud",
  description: "Cloud user — widget, knowledge/RAG and own memories (least privilege)",
  isDefault: true,
  permissions: [
    "workspace:read",
    "chat:read",
    "chat:write",
    "document:read",
    "document:write",
    "archive:read",
    "provider:read",
    "memory:read",
    "memory:write",
    "skill:read",
  ] as PermissionName[],
} as const;

// Phase 206 (AGENCY-01..03 D-19): delegation-capable agency role. User-level
// set + agency:users:manage; NEVER admin:* (isAdmin() flips on admin:settings
// — the Web Agency must remain a non-admin role). Menu omits admin-only
// sections (marketplace, mcpConnections, plugins) — Phase 213 (D-01/D-02)
// ADDS eventlog:read + the eventLog menu section, and Phase 214 (VIS-04/05,
// D-10) ADDS analytics:read + the analytics menu section: agencies read the
// event log and the analytics dashboard scoped to self + sub-users (reading
// own/sponsored statistics is not elevated, 209 user:costs:manage precedent).
const DEFAULT_WEB_AGENCY_ROLE = {
  name: "Web Agency",
  description: "Web agency — manages its own sub-users within its permission subset",
  isDefault: false,
  permissions: [
    "workspace:read",
    "workspace:write",
    "chat:read",
    "chat:write",
    "document:read",
    "document:write",
    "archive:read",
    "archive:write",
    "provider:read",
    "project:create",
    "workspace:create",
    "memory:read",
    "memory:write",
    "skill:create",
    "skill:read",
    "skill:write",
    "skill:delete",
    "agency:users:manage",
    "eventlog:read",
    // Phase 214 (VIS-04, D-10): the analytics dashboard rollup (self +
    // sub-users) IS the agency use case — delegable (not elevated).
    "analytics:read",
    // Phase 2 (CORE-04): building and editing client sites IS the agency use
    // case — both grants ride the role, delegable (not denylisted). The
    // per-project gate and the freemium count are Phase 3.
    "webstudio:read",
    "webstudio:write",
    // Phase 263 (IMG-01, D-12): an agency building client sites must be able
    // to generate their images; the least-privilege Utente Cloud stays out.
    "image:generate",
  ] as PermissionName[],
} as const;

// Feature 3.4a — Settings reorganized into 5 top-level tabs (General / LLM
// Providers / Appearance / Security / Advanced). Each top-level tab nests the
// pre-existing sub-section components. Visibility = OR on the permissions of
// the sub-sections it contains (SettingsPage.tsx uses `.some()`, so a
// multi-element array means OR). An empty array = visible to all authenticated
// users (e.g. General contains SettingsProfile which is always visible).
//
// Deep-link (`?tab=<legacy>`) and localStorage `lastSettingsSection` back-compat
// is handled entirely frontend-side by SettingsPage's `LEGACY_TAB_MAP`, which
// maps any old sub-section key (profile, providers, roles, vectordb, backups,
// widgets, …) onto one of the 5 canonical keys below. The server never inspects
// these keys, so only the 5 canonical entries need to live here.
export const SETTINGS_TAB_PERMISSIONS: Record<string, PermissionName[]> = {
  profile: [],  // Personal info + custom instructions (always) + languages (admin:settings) → OR ⇒ always visible
  llm: ["provider:read", "provider:write", "admin:settings"], // Providers + LLM/Embedding
  appearance: [],  // Theme/accent/font/density — visible to all authenticated users
  // Phase 70 Pitfall 6: admin:settings added so a settings-only admin sees the
  // Security tab where the ALLOW_NON_ADMIN_UPLOAD toggle lives (OR semantics).
  // Phase 213 (VIS-07, D-10): agencies read the scheda utenti scoped to self
  // + sub-users (SettingsUsers renders read-only; mutations stay requireAdmin
  // server-side).
  security: ["admin:roles", "admin:users", "admin:settings", "agency:users:manage"], // Roles + Users + non-admin upload toggle
  advanced: [],  // Chat Data (always visible) keeps the tab open to all; admin-only
                // sub-sections (VectorDB, ApiKeys, Mcp, Maintenance, DLP, ResetDB,
                // Backups) are gated individually via per-sub-section `show`.
  // Phase 206 (AGENCY-01 D-10/UI-SPEC): agency team-management tab — visible
  // to agency:users:manage holders (admin auto-gains). The component renders
  // server-derived data only (D-10: the client never computes the lattice).
  team: ["agency:users:manage"],
};

// Phase 219 (SETP-01, D-03) — settings-section MODIFY fallback constants.
// Companion of SETTINGS_TAB_PERMISSIONS for the second visibility domain: the
// per-role `canModify` flag (RoleSectionVisibility.canModify, D-02) SUBTRACTS
// from this fallback — it NEVER grants (D-04 subtract-only lattice: a flag
// cannot open a route the write-permission closes; admin:settings holders are
// terminal and bypass the gate entirely).
// ANTI-MISMATCH RULE (219-RESEARCH finding 2): a listed permission MUST carry
// a real write-path for non-admins (route reachable without requireAdmin).
// `connector:manage` / `mcp:oauth:manage` are deliberately EXCLUDED — their
// routers are requireAdmin at the router level (mcp.ts:33 / connectors.ts:161),
// so claiming modify there would enable forms the server 403s (client-only
// gate — the exact forbidden pattern). Effective enforcement targets:
// providers (llm) and agency users (team).
export const SETTINGS_SECTION_MODIFY_PERMISSIONS: Record<
  string,
  PermissionName[]
> = {
  profile: [], // self-data only (D-07 exempt surfaces)
  llm: ["provider:write"],
  appearance: ["admin:settings"], // accent/branding; self controls are client-only (D-07)
  security: ["admin:users", "admin:roles", "admin:settings"], // self-arm exempt (D-07)
  advanced: ["admin:settings"], // admin-only router; non-admins have no write-path
  team: ["agency:users:manage"],
};

// ===== Non-admin settings READ subset (settings-panel logout fix) ==========
// The GET /api/system/settings payload is PERMISSION-AWARE (settings.ts):
// admins (admin:settings holders — the isAdmin() semantic) get the full
// console payload (secrets, infra knobs); every OTHER authenticated user
// gets ONLY the keys below — the non-sensitive whitelist consumed by
// non-admin-reachable surfaces:
//
//   BRANDING_*            — SettingsAppearance (appearance tab is visible
//                           to ALL authenticated users; SETTINGS_TAB_PERMISSIONS
//                           .appearance = []), the ChatPanel header and the
//                           App.tsx fetchBranding probe. Public by design: the
//                           login page renders branding pre-auth.
//   ALLOW_NON_ADMIN_UPLOAD — UnifiedUploadPage (the "uploads" menu section is
//                           held by the default user role) reads it for the
//                           SC-5 admin-disabled empty-state gate.
//
// ANTI-MISMATCH twin rule (companion of SETTINGS_SECTION_MODIFY_PERMISSIONS):
// a key NOT on this list must NOT be consumed by a non-admin-reachable
// component (the client reads "" — the pre-fix 403-arm semantics); a key ON
// this list must be non-sensitive. Every subset entry is served with
// readOnly: true forced — non-admins hold no settings write-path (the MODIFY
// lattice grants nothing below admin:settings for appearance), so the UI
// renders those surfaces disabled instead of enabling forms the server 403s.
export const NON_ADMIN_SETTINGS_READ_KEYS = [
  "BRANDING_PRIMARY_COLOR",
  "BRANDING_APP_NAME",
  "BRANDING_APP_SUBTITLE",
  "BRANDING_APP_ICON_URL",
  "ALLOW_NON_ADMIN_UPLOAD",
] as const;

export const DEFAULT_ROLES = [DEFAULT_ADMIN_ROLE, DEFAULT_USER_ROLE, DEFAULT_CLOUD_USER_ROLE, DEFAULT_WEB_AGENCY_ROLE] as const;

// ===== Menu Sections =====
// Controls which sidebar navigation items are visible per role.

// Order is canonical only — the visible sidebar order is controlled by the
// frontend (App.tsx inline Sidebar). Stored as strings in RoleMenuSection so
// adding sections is additive and requires no Prisma migration.
export const MENU_SECTIONS = [
  "dashboard",
  "chat",
  "documents",
  "knowledgeBase",
  "workspaces",
  "projects",
  "marketplace",
  "mcpConnections",
  "eventLog",
  "analytics",
  "widget",
  "settings",
  // Phase 71-03: 'uploads' is the 13th section (additive, D-01 menu placement).
  // User role has document:write (SC-1 visibility); admin spreads [...MENU_SECTIONS].
  "uploads",
  // Phase 190 (SKIL-01 D-19): 'skills' is the 14th section (additive — stored
  // as strings in RoleMenuSection, no migration; seedMenuSections upserts it
  // for both default roles at next boot so existing installs gain the nav
  // entry on restart). Dedicated /skills management page (D-19).
  "skills",
  // Phase 202 (PLGM-05 D-08): 'plugins' is the 15th section (additive —
  // stored as strings in RoleMenuSection, no migration; seedMenuSections
  // upserts it for both default roles at next boot). Dedicated /plugins
  // management page (202-05); menuSectionSchema widens automatically.
  "plugins",
  // Phase 2 (CORE-04): 'webStudio' is the 16th section (additive — stored as
  // strings in RoleMenuSection, no migration; seedMenuSections upserts it for
  // both default roles at next boot). The visible sidebar entry and the route
  // land in Phase 3; here only the RBAC data matrix moves.
  "webStudio",
] as const;

export type MenuSection = (typeof MENU_SECTIONS)[number];

export const menuSectionSchema = z.enum(MENU_SECTIONS);

export const DEFAULT_ROLE_MENU_SECTIONS: Record<string, MenuSection[]> = {
  admin: [...MENU_SECTIONS],
  // Phase 190 (SKIL-01 D-19): user gains the skills management entry.
  // Phase 2 (CORE-04): user gains the Web Studio entry (16th section).
  user: ["dashboard", "chat", "documents", "knowledgeBase", "workspaces", "widget", "uploads", "skills", "webStudio"],
  // Phase 206 (CLOUD-01 D-18): Utente Cloud — widget + knowledge/RAG focus.
  "Utente Cloud": ["dashboard", "chat", "knowledgeBase", "documents", "widget"],
  // Phase 206 (D-19): Web Agency — user-level surfaces + settings (own
  // profile); admin-only sections excluded. Phase 213 (D-01/D-02): eventLog
  // added — the scoped event-log panel (self + sub-users) is an agency
  // surface now. Phase 214 (VIS-04, D-10): analytics added — the scoped
  // dashboard rollup (self + sub-users) is an agency surface now.
  "Web Agency": ["dashboard", "chat", "documents", "knowledgeBase", "workspaces", "projects", "widget", "uploads", "skills", "settings", "eventLog", "analytics", "webStudio"],
};

// ===== Config Defaults =====

export const CONFIG_DEFAULTS: Record<string, string> = {
  LLM_PROVIDER: "ollama",
  LLM_MODEL: "gemma4:latest",
  LLM_TEMPERATURE: "0.7",
  LLM_MAX_TOKENS: "4096",
  EMBEDDING_PROVIDER: "local",
  EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
  VECTOR_DB_PROVIDER: "lancedb",
  // Phase 184 (SAAS-03) — storage provider config. STORAGE_PROVIDER selects
  // the StorageProvider strategy: "localfs" (default, byte-compatible with
  // the pre-184 fs behavior) or "s3" (S3-compatible: AWS/MinIO/R2/Wasabi).
  // The S3_* keys ride getSetting's generic ENV tier (NOT env.ts Zod — same
  // doctrine as upload_draft_reaper_*); S3_ENDPOINT empty = AWS-native
  // signing (no forcePathStyle). All resolve per-org via the Phase 183
  // cascade (getSetting(key, organizationId?) — tenant > global > ENV > default).
  STORAGE_PROVIDER: "localfs",
  S3_ENDPOINT: "",
  S3_BUCKET: "",
  S3_REGION: "",
  S3_ACCESS_KEY_ID: "",
  S3_SECRET_ACCESS_KEY: "",
  SERVER_PORT: "3000",
  COLLECTOR_PORT: "3210",
  SESSION_EXPIRY: "86400000", // 24h in ms
  // Phase 288 (REG-01, D-01/D-02): default closed. The authoritative policy is
  // the shared server resolver (env presence incl. "" wins via parseEnvBoolean,
  // else the global SystemConfig row, else this default). Existing DB rows are
  // intentionally NOT backfilled (D-02).
  ALLOW_REGISTRATION: "false",
  DISABLE_TELEMETRY: "true",
  DLP_ENABLED: "true",
  // 260829-n95 — DLP_FEATURES_SPEC §2.2: JSON array of role NAMES whose
  // members bypass ALL DLP scanning/redaction (dlpPlugin inlet/outlet + the
  // handleChatStream inline progressive-flush block). Default "[]" = no
  // bypass (every request is scanned). The seedConfigDefaults loop
  // auto-seeds this row; admin-editable via PUT /api/system/settings.
  DLP_BYPASS_ROLES: "[]",
  // Phase 248 (CORE-02, D-18/D-20) — DLP unmask-history retention. The empty
  // string is the chat_message_retention_days sentinel, and it is load-bearing:
  // getSetting's global path evaluates `dbValue || (hasEnvOverride ? envValue! :
  // "")` over `getDbValue(key) = entry?.value ?? CONFIG_DEFAULTS[key] ?? ""`, so
  // a non-empty default (or a seeded non-empty row) would shadow every
  // process.env override. seedConfigDefaults therefore seeds an empty global row,
  // not "365"; resolveUnmaskRetentionDays and the settings panel both map "" to
  // the 365-day effective default (floor 90, no off-switch).
  DLP_UNMASK_RETENTION_DAYS: "",
  // Phase 255 (LANG-01/LANG-03, D-05) — instance UI-language policy. The empty
  // string is the same load-bearing sentinel: getSetting's global path evaluates
  // `dbValue || (hasEnvOverride ? envValue! : "")`, so a non-empty default (or a
  // seeded non-empty row) would shadow every process.env override. Both keys
  // therefore seed "", and the fail-open resolver (resolveUiLanguagePolicy)
  // maps "" to all 8 codes with "it" as the effective default.
  UI_LANGUAGES_ENABLED: "",
  UI_DEFAULT_LANGUAGE: "",
  // Phase 259 (PROF-01) — profile-image size cap (KB). The empty string is the
  // same load-bearing sentinel: getSetting's global path evaluates
  // `dbValue || (hasEnvOverride ? envValue! : "")`, so a non-empty default (or a
  // seeded non-empty row) would shadow every process.env override. The shared
  // resolver (resolveAvatarMaxSizeKb) maps "" to the 512 KB effective default
  // (floor 64, ceiling 5120).
  AVATAR_MAX_SIZE_KB: "",
  // Phase 189 (WSIS-04, D-13): workspace role-graded enforcement — FLIPPED
  // "false"→"true" on 2026-09-16 (Plan 189-04 Task 2) after the checkpoint
  // approved it on the three parity-evidence classes: (1) Plan 02 route-matrix
  // unit pins (workspaceAccess.routes.test.ts enforced+shadow arms green),
  // (2) the E2E parity probes (e2e/workspace-access.spec.ts green in a real
  // browser against the rebuilt 189 stack), (3) the shadow-log spot-check
  // (78 [workspace-access] shadow decision lines across admin/editor/viewer,
  // zero drift). The FRESH-INSTALL half: new installs seed "true" directly.
  // The UPGRADED-INSTALL half: scripts/set-workspace-role-enforcement.cjs
  // overwrites the persisted global row + invalidates the config cache — a
  // constants-only flip is a runtime no-op on upgraded installs (getDbValue
  // resolves DB-row-first; seedConfigDefaults persists this value with
  // overwrite:false at every boot). Rollback: re-run the script with "false"
  // or PUT the key via the settings UI.
  WORKSPACE_ROLE_ENFORCEMENT: "true",
  // Phase 217 (OCR-01/02/03, D-02/D-03/D-04): the air-gapped tesseract is
  // the DEFAULT engine (unset = tesseract, fail-open); "ollama" = the
  // quality opt-in. OCR_LANGS = the runtime language set (default "eng";
  // the BUNDLE ships deu/eng/fra/ita/por/rus/spa traineddata — the owner
  // extended the set 2026-09-29). Both ride DB > ENV > default.
  OCR_ENGINE: "tesseract",
  OCR_LANGS: "eng",
  OCR_DEFAULT_MODEL: "",
  OCR_DEFAULT_MODE: "text",
  OCR_DEFAULT_CUSTOM_INSTRUCTIONS: "",
  OCR_ENABLED: "true",
  OCR_PRECHECK_CHARS: "200",
  // Phase 205 D-11 (OCR-04) — standardized glm-ocr system prompt. The
  // seedConfigDefaults loop auto-seeds this row (overwrite:false — fresh
  // installs get it immediately, upgraded installs get it on next boot;
  // user edits preserved). Empty string resolves to the legacy per-mode
  // prompts in buildGlmOcrPrompt (byte-identical fallback).
  OCR_PROMPT: "Text recognition:",
  SYNTHESIS_LLM_PROVIDER_ID: "",
  SYNTHESIS_LLM_MODEL: "",
  // Phase 68 — UploadDraft retention + non-admin upload toggle defaults
  upload_draft_retention_days: "30",
  ALLOW_NON_ADMIN_UPLOAD: "true",
  // 260829-kkn — Upload-draft reaper configurability. `enabled` is fail-closed:
  // only the literal "true" enables (mirrors ALLOW_NON_ADMIN_UPLOAD parse in
  // uploadGate.ts); "false" or "" disables the schedule. `cron` is the pg-boss
  // cadence, validated at schedule() time by pg-boss's cron-parser; invalid
  // values fall back to this default with a warn (never crash boot).
  upload_draft_reaper_enabled: "true",
  upload_draft_reaper_cron: "0 3 * * *",
  // Phase 84 — Chat message retention default OFF ("" = OFF per Pitfall 4;
  // Record<string,string> cannot hold null; reaper treats "" as no-op per D-15).
  chat_message_retention_days: "",
  // Phase 264 (IMG-03, D-12/D-13) — generated-image retention and quota.
  // `image_retention_days` defaults "" = OFF (keep indefinitely), the same
  // sentinel as chat retention. `image_quota_mb` defaults "1024" = the 1 GiB
  // per-workspace cap applied when no admin value is stored; an explicitly
  // stored ""/0 is unlimited and stays distinct from this default
  // (resolveImageQuota). Sole write path: PUT /api/system/settings/images.
  image_retention_days: "",
  image_quota_mb: "1024",
  // Phase 93 — CrossEncoder reranker (SC1 default OFF; D-03 over-fetch ratio).
  // `rag_reranker_enabled` default "false" → SC1 zero behavior change at rest;
  // `rag_reranker_candidate_pool` default "4" → over-fetch 4× final K (capped 100).
  rag_reranker_enabled: "false",
  rag_reranker_candidate_pool: "4",
  // 260815-i4s — rag_search relative score floor. Default "0.2" = keep results
  // whose score >= 20% of the top result's score (scoring-mode-agnostic: works
  // for RRF, rerank sigmoid, and vector-only fallback scores). "0" disables
  // the cutoff (backward-compat — all results pass through regardless of score).
  rag_min_score_ratio: "0.2",
  // Phase 98 (POST-01 D-05/D-06) — Async post-processing config defaults.
  // `auto_title_enabled` default "true" → feature ON by default (UX-critical).
  // `auto_title_model` default "" → resolves to workspace default or LLM_MODEL env.
  // `auto_tags_enabled` default "false" → opt-in (Plan 02; cost control).
  auto_title_enabled: "true",
  auto_title_model: "",
  auto_tags_enabled: "false",
  // Phase 99 (WEB-01 D-07) — Web search config defaults. web_search_provider
  // default "searxng" (air-gap primary); searxng_url default "" (falls back
  // to SEARXNG_URL env).
  web_search_provider: "searxng",
  searxng_url: "",
  // Phase 152 (WIZ-02, D-04) — Setup-wizard mode default unset. The boot
  // derivation (ensureSetupWizardMode) derives "active" (no admin) or
  // "completed" (admin exists) on first boot. Mirrors the
  // chat_message_retention_days: "" precedent — "" means "boot owns it".
  setup_wizard_mode: "",

  // Phase 207 (CLOUD-03/04, D-08) — quota presets. "0"/"" = NOT configured
  // (the D-08 resolution chain falls through to unlimited); a positive value
  // is the install-level default applied to users without a per-user
  // override. UI-editable via the system-config area (Plan 207-04); the
  // per-user override tier rides the User columns (207 schema, D-07).
  QUOTA_TOKEN_DEFAULT: "0",
  QUOTA_STORAGE_GB_DEFAULT: "",
  // Phase 216 (COST-01/02, D-06/D-08) — COST-quota preset + unpriced-model
  // fallback (SC-4). QUOTA_COST_EUR_DEFAULT "" = NOT configured (the D-08
  // chain falls through to unlimited — fail-open, zero behavior change for
  // existing installs). The fallback rates are cents PER 1 MILLION tokens;
  // they apply ONLY where pricing resolution is N/A (never over a priced
  // model — local $0.00 stays $0.00, 203 doctrine) and their built-in floor
  // is NON-ZERO ("gratis di fatto" P5 is prohibited on the quota path).
  QUOTA_COST_EUR_DEFAULT: "",
  QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M: "500",
  QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M: "1500",

  // Phase 208 (AUTH-01/02, D-02) — SMTP mail config. Empty string = NOT
  // configured: mailService degrades to the operator WARN-log carrier (D-03)
  // and forgot-password keeps its uniform non-enumerating contract (D-08).
  // Resolution DB > ENV > default via getSetting (systemConfigService).
  // SMTP_PASS is stored encrypted (encryptionService) and decrypted PER CALL
  // — never logged, never echoed in API responses (repo secret doctrine).
  SMTP_HOST: "",
  SMTP_PORT: "",
  SMTP_SECURE: "",
  SMTP_USER: "",
  SMTP_PASS: "",
  SMTP_FROM: "",

  // Phase 208 (AUTH-02, D-13) — policy toggles (admin-settable, DB-overridable).
  // "" default = the forgot/reset surface is ABSENT (the forgot-password
  // endpoint answers 404 and the login-page link is hidden — D-15; feature
  // dark-launches OFF per AUTH-02). The empty-chain sentinel is what lets the
  // ENV tier fill (repo doctrine: ENV only wins an empty chain) — the DB tier
  // (admin toggle) overrides it without reboot. ALLOW_REGISTRATION (Phase 288,
  // D-01/D-02) is the exception: it defaults to "false", env presence wins via
  // the shared server resolver, the DB row is second, and existing DB rows are
  // not backfilled. ORG_USER_CEILING:
  // "" = unlimited (D-14 fail-open for registration); a positive integer caps
  // the member count of the org a self-registered user joins (consumed by the
  // register() ceiling check, Plan 208-03). All three audited via logEvent.
  AUTH_RESET_VIA_EMAIL: "",
  ORG_USER_CEILING: "",

  // Phase 274 (D-07) — admin privacy mode ("full" | "explicit" | "none").
  // The empty string is the load-bearing sentinel (same rationale as
  // DLP_UNMASK_RETENTION_DAYS and UI_LANGUAGES_ENABLED): getSetting's global
  // path evaluates `dbValue || (hasEnvOverride ? envValue! : "")` over
  // `CONFIG_DEFAULTS[key] ?? ""`, so a non-empty default (or a seeded
  // non-empty row) would shadow every process.env override. The access-layer
  // resolver maps ""/missing/unknown/unreadable to the effective default
  // "explicit" with a warn log (fail-closed).
  ADMIN_PRIVACY_MODE: "",
  // Phase 279 (SEC-04, D-16/D-17) — global 2FA admin policy. The empty string
  // is the same load-bearing sentinel (ADMIN_PRIVACY_MODE / UI_LANGUAGES_ENABLED
  // precedent): getSetting's global path lets a process.env override through
  // until an admin writes a concrete policy row. The resolver maps "" to the
  // effective default { requirement: "optional", roleIds: [] }. Deliberately
  // NOT in NON_ADMIN_SETTINGS_READ_KEYS — admins only.
  MFA_POLICY: "",
  // Phase 290 (DIAG-01, D-01/D-02) — global-only, admin-only diagnostics flag.
  // Non-empty "false" default: the seeded/DB row is the source and it shadows
  // any process.env.SHOW_SERVER_ERRORS override (DB > ENV). Deliberately NOT
  // in NON_ADMIN_SETTINGS_READ_KEYS — admins only.
  SHOW_SERVER_ERRORS: "false",
  // Phase 280 (DLP-01, D-01) — global selectable DLP analysis model. The empty
  // string is the same load-bearing sentinel (MFA_POLICY / ADMIN_PRIVACY_MODE
  // precedent): getSetting's global path evaluates `dbValue || (hasEnvOverride
  // ? envValue! : "")`, so the empty default keeps the process.env.DLP_MODEL
  // tier reachable until an admin writes a concrete row; the resolver maps ""
  // to the automatic local Ollama selection. Global-only, written solely via
  // PUT /api/system/settings/dlp-model. Deliberately NOT in
  // NON_ADMIN_SETTINGS_READ_KEYS — admins only.
  DLP_MODEL: "",
  // Phase 282 (CFG-03, D-04) — 12 runtime-normal keys promoted from env-only
  // to SystemConfig. The empty string is the load-bearing sentinel
  // (DLP_UNMASK_RETENTION_DAYS / ADMIN_PRIVACY_MODE precedent): getSetting's
  // global path evaluates `dbValue || (hasEnvOverride ? envValue! : "")`, so
  // the empty default keeps the process.env tier reachable until an admin
  // writes a concrete row. Shared validators and resolvers live in
  // packages/shared/src/schemas/runtimeSettings.schema.ts.
  LLM_TIMEOUT: "",
  CHAT_MAX_CONCURRENT_PER_USER: "",
  OCR_TIMEOUT: "",
  OCR_NUM_PREDICT: "",
  OCR_NUM_CTX: "",
  PRIVACY_LEDGER_RETENTION_DAYS: "",
  COLLECTOR_INGEST_TIMEOUT_MS: "",
  WIKI_EMBED_TIMEOUT_MS: "",
  CONNECTOR_POLL_INTERVAL_MS: "",
  ALLOW_WEB_SEARCH: "",
  OPENROUTER_BASE_URL: "",
  OPENROUTER_MODEL: "",
} as const;
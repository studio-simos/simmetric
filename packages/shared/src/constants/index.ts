// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export { PERMISSION_NAMES, DEFAULT_ROLES, CONFIG_DEFAULTS, MENU_SECTIONS, menuSectionSchema, permissionNameSchema, DEFAULT_ROLE_MENU_SECTIONS, SETTINGS_TAB_PERMISSIONS, SETTINGS_SECTION_MODIFY_PERMISSIONS, NON_ADMIN_SETTINGS_READ_KEYS, DELEGATION_DENYLIST, isDelegatable, SETTINGS_SUBSECTION_PERMISSIONS, SETTINGS_SUBSECTION_PARENT, SETTINGS_SUBSECTION_KEYS, SETTINGS_SUBSECTION_MODIFY_DOMAIN } from "./permissions";
export type { PermissionName } from "./permissions";

export { COMMUNITY_FEATURE_DEFAULTS, ENTERPRISE_FEATURE_DEFAULTS } from "./license";
export type { FeatureFlag } from "./license";

// Phase 248 (CORE-02, D-18/D-20) — DLP unmask retention default/floor/ceiling
// and the single canonical parser shared by the server resolver, the settings
// write seam and the core settings panel.
export {
  DLP_UNMASK_RETENTION_DEFAULT_DAYS,
  DLP_UNMASK_RETENTION_MAX_DAYS,
  DLP_UNMASK_RETENTION_MIN_DAYS,
  parseCanonicalRetentionDays,
  parseUnmaskRetentionDays,
} from "./dlp";

// Phase 255 (LANG-01/LANG-03, D-04/D-13) — instance UI-language vocabulary:
// the canonical 8-code ordered tuple and the single fail-open resolver shared
// by the server policy seam and the core settings panel.
export {
  UI_LANGUAGE_CODES,
  resolveUiLanguagePolicy,
  normalizeUiLanguagePolicy,
  formatUiLanguageCsv,
} from "./uiLanguages";
export type { UiLanguageCode, ResolvedUiLanguagePolicy } from "./uiLanguages";

// Phase 259 (PROF-01) — profile-image cap default/floor/ceiling and the single
// canonical parse/clamp/resolve/bytes vocabulary shared by the server resolver
// (DB > ENV > 512 KB), the upload wall and the settings panel.
export {
  DEFAULT_AVATAR_MAX_SIZE_KB,
  AVATAR_MAX_SIZE_FLOOR_KB,
  AVATAR_MAX_SIZE_CEILING_KB,
  parseAvatarMaxSizeKb,
  clampAvatarMaxSizeKb,
  resolveAvatarMaxSizeKb,
  avatarMaxBytesFromKb,
} from "./avatar";

export { PROVIDER_PRESETS, PROVIDER_VERIFICATION_MAX_AGE_DAYS } from "./providerPresets";
export type { ProviderPresetCategory, ProviderPresetVerification } from "./providerPresets";

// Phase 263 (IMG-01/IMG-02/IMG-06) — image-generation vocabulary and caps:
// the closed engine/status/error-code families, the request/response caps and
// the MIME allowlist shared by the server adapters and the Phase 264 composer.
export {
  IMAGE_ENGINES,
  IMAGE_JOB_STATUSES,
  IMAGE_ERROR_CODES,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_PROMPT_CHARS,
  IMAGE_MAX_NEGATIVE_PROMPT_CHARS,
  IMAGE_MAX_RESPONSE_BYTES,
  IMAGE_MAX_DISCOVERED_MODELS,
  IMAGE_MAX_PIXELS,
  IMAGE_MIN_DIMENSION,
  IMAGE_MAX_DIMENSION,
  IMAGE_MAX_STEPS,
  IMAGE_MAX_CFG_SCALE,
  IMAGE_ALLOWED_FORMATS,
} from "./image";
export type {
  ImageEngine,
  ImageJobStatus,
  ImageErrorCode,
  ImageAllowedFormat,
} from "./image";
/**
 * @latentByDesign — Phase 263 (D-09) declares the moderation policy so the
 * Phase 264 docs and the composer gate can read it; no consumer exists in
 * this phase and none may be invented. The declared value IS the seam a
 * future classifier plugs into.
 */
export { IMAGE_MODERATION_POLICY } from "./image";
/**
 * @latentByDesign — paired inferred type of IMAGE_MODERATION_POLICY (see the
 * value tag above — 263 D-09, no consumer in this phase).
 */
export type { ImageModerationPolicy } from "./image";


// Phase 252 (SEC-06, S-251-09) — the single source of the scaffolding secrets
// the compose files and .env.example ship. Server and collector reject them at
// boot in production; neither package re-declares the set.
export { PLACEHOLDER_SECRETS, isPlaceholderSecret, allowsPlaceholderSecrets } from "./secrets";

// Phase 268 (SPEND-VERIFY-02, D-05/D-18) — the five-surface spend metric
// contract: surface names, equality groups, containment source, tolerance,
// null rule, Decision C display policy and report buckets. The server diag
// imports this vocabulary from the built barrel; docs/SPEND_METRICS.md is the
// human mirror pinned by spendMetricsContract.test.ts.
export {
  SPEND_SOURCES,
  SPEND_CONVERSATION_LINKED_GROUP,
  SPEND_ALL_PRICED_GROUP,
  SPEND_CONTAINMENT_SOURCE,
  SPEND_COMPARISON_POPULATION,
  SPEND_TOLERANCE_CENTS,
  SPEND_NULL_RULE,
  SPEND_DISPLAY_POLICY,
  SPEND_REPORT_BUCKETS,
  SPEND_ORPHAN_BUCKETS,
  SPEND_NON_CONVERSATION_NOTE,
} from "./spend";
export type {
  SpendSource,
  SpendConversationLinkedSource,
  SpendAllPricedSource,
  SpendContainmentSource,
  SpendComparisonPopulation,
  SpendDisplayPolicy,
  SpendReportBucket,
  SpendOrphanBucket,
} from "./spend";

// Phase 292 (SEARCH-03/SEARCH-05, D-08) — closed web-search error taxonomy
// shared by the server classifier and the frontend fail-closed mirror.
export { WEB_SEARCH_ERROR_CODES } from "./webSearch";
export type { WebSearchErrorCode } from "./webSearch";

// Phase 293 (MCP-03/MCP-04, D-11/D-15) — canonical marketplace category
// vocabulary and honest availability states shared by the seed and the UI.
export {
  MCP_CATEGORY_IDS,
  MCP_AVAILABILITY_STATUSES,
  isCanonicalMcpCategory,
  normalizeMcpCategory,
} from "./mcpCategories";
export type { McpCategoryId, McpAvailabilityStatus } from "./mcpCategories";

// DEFAULT_ORG_SLUG / ROLE_IN_ORG_VALUES are NOT re-exported here: knip
// (quick-260921-o5z) proved neither has a consumer through this barrel —
// the default-org slug contract is pinned by the M1 migration's SQL literal
// (`slug = 'default'`, migrations/20260904120000_m1_create_org) and
// DEFAULT_ORG_ID carries the runtime seam; ROLE_IN_ORG_VALUES is consumed
// only in-file by schemas/organization.schema.ts (z.enum). The source-file
// exports keep the schema's direct import path working.
export { DEFAULT_ORG_ID, DEFAULT_ORG_BUCKET, defaultOrgUsageBucket } from "./organization";
export type { RoleInOrg } from "./organization";
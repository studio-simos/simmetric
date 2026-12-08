// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** Feature flag keys — used in both server middleware and frontend gating.
 *
 * Phase 140 (EPA-02 / EPA-08 / EPA-10): commodity feature flags removed.
 * Only enterprise-only flags + numeric limits remain. The 8 commodity
 * features (web_search, webhooks, push_notifications, memory_enabled,
 * lead_export, widget_analytics, auto_title_enabled, synthesis_rate_limit)
 * are now always-ON in Community builds — the enterprise plugin will own
 * their enterprise-only behaviors via `ctx.overrideFeatureLimit` in
 * Phase 147. `priority_support` moved to a commercial/SLA contract (EPA-08).
 *
 * `licensePayloadSchema` (z.record(z.string(), ...)) and `LicenseInfo.features`
 * (Record<string, ...>) are NOT narrowed to this union — a v1.0 JWT carrying
 * a removed flag still parses (additive-only invariant, EPA-10). Removed
 * keys in a JWT payload are silently dropped by the override loop in
 * licenseService (the `key in tierFeatures` check).
 */
export const FEATURE_FLAGS = [
  "sso_enabled",
  "audit_log_immutable",
  "white_label",
  "max_workspaces",
  "max_projects",
  // quick 261001-wgv (max_users enforcement, server-side follow-up of the
  // license tool's 261001-lx3): numeric license seat limit — community 5,
  // enterprise Infinity. Enforced at USER CREATION via
  // checkUserSeatLimit() (authService.register + agencyUserService.createSubUser
  // TOCTOU tx arms); bootstrap seeding is NOT gated. Position after
  // max_projects mirrors the license tool's vendored FEATURE_FLAGS order.
  "max_users",
  "custom_agents",
  "widget_enabled",
  "max_widgets",
  "backup_enabled",
  "max_backup_destinations",
  "widget_credits_editing",
  // Phase 190 (SKIL-05 D-17): numeric limit for custom prompt skills —
  // community 3 / enterprise Infinity (mirrors custom_agents below).
  "max_skills",
  // quick 261015-gou (SaaS pricing markup): the admin-configurable client
  // markup (percent + fixed per-request fee) stamped onto model prices at
  // ledger-write time, with original prices preserved (D-3) and the
  // cost-billed-earnings dashboard. Community: flag false — routes 402,
  // UI UpgradePrompt arm, no billedCost stamped anywhere (D-1). Enterprise:
  // true — licenses issued without the flag inherit the tier default via
  // the tierFeatures overlay (max_users precedent, D-8).
  "saas_pricing_markup",
  // quick 261026-1yv (tier boundary audit 261026-1ib TB-09, decision 3A): the
  // explicit tier gate for the Web Studio fragment, which stays on main by
  // decision 2A. Before this flag the ONLY gate was module presence
  // (`MODULE_NOT_FOUND`), which made the tier implicit and unreviewable.
  // Community: false — the loader skips Web Studio and logs an info message
  // distinct from the shared loader's no-op. Enterprise: true — the loader
  // proceeds to load/register and its fail-loud arms are unchanged.
  "web_studio_enabled",
  // Phase 263 (IMG-01/IMG-06, D-12): image generation. APPEND-ONLY; the
  // licensePayloadSchema stays byte-identical. Community default TRUE by
  // explicit decision (owner ratification pending): the roadmap places IMG-*
  // in the community milestone v0.39 and Phase 264 ships the composer to the
  // community web chat, so a false default would ship a dead feature on every
  // fresh install. A Community install therefore passes
  // requireFeature("image_generation"); the 402 arm fires only on an
  // operator-disabled or degraded licence.
  "image_generation",
] as const;

export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

/** Community Edition defaults — boolean flags off (the one exception is
 * `image_generation`, true by the Phase 263 D-12 decision below), numeric
 * limits set low */
export const COMMUNITY_FEATURE_DEFAULTS: Record<FeatureFlag, boolean | number> = {
  sso_enabled: false,
  audit_log_immutable: false,
  white_label: false,
  max_workspaces: 3,
  max_projects: 3,
  // quick 261001-wgv: per-license user seat limit — community allows 5
  // user accounts; enforced at user creation (authService.register /
  // agencyUserService.createSubUser), NOT at bootstrap seeding. Old JWTs
  // without the flag inherit this default via the tierFeatures overlay in
  // licenseService rebuildLicenseFromEnv.
  max_users: 5,
  /**
   * Phase 148 (EPA-09) verdict: custom_agents is a NUMERIC LIMIT (config-only),
   * NOT an enterprise orchestration feature. Community: up to 3 custom agents;
   * Enterprise: unlimited. Evidence: zero isFeatureEnabled("custom_agents") call
   * sites in server/frontend (F-09); flag name parallels max_workspaces /
   * max_projects / max_widgets (numeric limits); REQUIREMENTS.md note
   * "community con limite numerico" hints at option (a). The custom-agents UI is
   * a future milestone — useFeatureLimit("custom_agents") is the consumer hook
   * (parallels max_workspaces, F-12). requireFeature("custom_agents") returns 402
   * because isFeatureEnabled treats numeric as false (F-14) — the boolean gate is
   * legacy; requireFeatureLimit is the correct gate for the future UI (F-15).
   * See Phase 148 SUMMARY for the verdict evidence.
   * @phase 148 D-09/D-10
   */
  custom_agents: 3,
  // Phase 190 (SKIL-05 D-17): max_skills mirrors the custom_agents row —
  // community up to 3 custom prompt skills, enforced at CREATE via
  // requireFeatureLimit("max_skills", "skill").
  max_skills: 3,
  widget_enabled: false,
  max_widgets: 1,
  backup_enabled: false,
  max_backup_destinations: 1,
  widget_credits_editing: false,
  // quick 261015-gou (D-1): the SaaS pricing markup is an enterprise-only
  // feature — community never stamps billedCost, the admin routes 402 and
  // the settings panel renders the UpgradePrompt arm.
  saas_pricing_markup: false,
  // quick 261026-1yv (decision 3A): the community build never loads Web
  // Studio — the loader skips it when the flag is off, before any
  // resolve/load/register attempt.
  web_studio_enabled: false,
  // Phase 263 (D-12): the deliberate community exception. The image composer
  // is a community feature in v0.39; a false default would make every fresh
  // community install 402 on the generation route (see the flag comment).
  image_generation: true,
};

/** Enterprise defaults — everything unlocked */
export const ENTERPRISE_FEATURE_DEFAULTS: Record<FeatureFlag, boolean | number> = {
  sso_enabled: true,
  audit_log_immutable: true,
  white_label: true,
  max_workspaces: Infinity,
  max_projects: Infinity,
  // quick 261001-wgv: enterprise licenses are seat-unlimited. The integer
  // 999999 a pre-flag enterprise JWT carries from the license tool's
  // Infinity serialization is practically the same; old JWTs lacking the
  // flag keep Infinity via the plugin's boot-time overrideFeatureLimit.
  max_users: Infinity,
  custom_agents: Infinity,
  // Phase 190 (SKIL-05 D-17): enterprise = unlimited custom skills
  // (mirror of custom_agents; raiseable further via overrideFeatureLimit).
  max_skills: Infinity,
  widget_enabled: true,
  max_widgets: Infinity,
  backup_enabled: true,
  max_backup_destinations: Infinity,
  widget_credits_editing: true,
  // quick 261015-gou (D-1/D-8): markup unlocked on every enterprise license —
  // old licenses lacking the flag pick this up through the tierFeatures
  // overlay (absent-flag → tier default).
  saas_pricing_markup: true,
  // quick 261026-1yv (decision 3A): an enterprise license unlocks the Web
  // Studio loader. Licenses issued without the flag inherit this tier default
  // through the tierFeatures overlay — the same absent-flag → tier-default
  // rule as `saas_pricing_markup` and `max_users`.
  web_studio_enabled: true,
  // Phase 263 (D-12): image generation is available on enterprise too.
  image_generation: true,
};
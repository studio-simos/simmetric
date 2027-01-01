// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";
import { vectorDbProviderSchema } from "./env.schema";
import { UI_LANGUAGE_CODES } from "../constants/uiLanguages";

// ===== System Config Schemas =====

/**
 * Phase 252 (S-251-14): org target for the settings routes (moved verbatim
 * from `routes/settings.ts`).
 */
export const orgIdQuerySchema = z.object({ organizationId: z.string().uuid() });

/**
 * Phase 252 (S-251-14): body of POST /api/system/settings/vector-db-test
 * (moved verbatim from `routes/settings.ts`). The provider vocabulary is the
 * shared one; url/apiKey are optional.
 */
export const vectorDbTestSchema = z.object({
  provider: vectorDbProviderSchema,
  url: z.string().optional(),
  apiKey: z.string().optional(),
});

/**
 * Phase 292 (SEARCH-03, D-06) — body of POST /api/system/settings/web-search-test.
 *
 * A present non-empty `url` is tested as a draft (test-before-save, the
 * vector-db-test/mail-test precedent); an absent or empty value resolves like
 * the runtime (SystemConfig searxng_url then env SEARXNG_URL). 400 is reserved
 * for schema-shape failures only; URL/scheme/credential/SSRF rejections answer
 * 200 `{ ok: false, code: "invalid_url" }` (Open Question 2, resolved).
 */
export const webSearchTestSchema = z.object({
  url: z.string().optional(),
});

/**
 * Phase 274 (D-07) — admin privacy mode skeleton. Semantics:
 *  - "full": admins keep the workspace bypass (legacy behavior).
 *  - "explicit" (default): admins access only workspaces they own or for which
 *    they hold an explicit grant (`skipAdminBypass: true`).
 *  - "none": identical to "explicit" in Phase 274; the break-glass/self-grant
 *    difference lands in Phase 277.
 * A missing, empty, unknown or unreadable value falls closed to "explicit".
 */
export const adminPrivacyModeSchema = z.enum(["full", "explicit", "none"]);
export type AdminPrivacyMode = z.infer<typeof adminPrivacyModeSchema>;

export const configKeySchema = z.enum([
  // LLM Configuration
  "LLM_PROVIDER",
  "LLM_MODEL",
  "LLM_API_KEY",
  "LLM_API_BASE_URL",
  "LLM_TEMPERATURE",
  "LLM_MAX_TOKENS",

  // Anthropic-specific
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",

  // OpenAI-specific
  "OPENAI_API_KEY",
  "OPENAI_MODEL",

  // Ollama-specific
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",

  // Embedding Configuration
  "EMBEDDING_PROVIDER",
  "EMBEDDING_MODEL",
  "EMBEDDING_API_KEY",

  // Vector DB Configuration
  "VECTOR_DB_PROVIDER",
  "VECTOR_DB_URL",
  "VECTOR_DB_API_KEY",

  // Storage Provider (Phase 184 SAAS-03 — per-org via 183 cascade)
  "STORAGE_PROVIDER",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_REGION",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",

  // Server Configuration
  "SERVER_PORT",
  "COLLECTOR_PORT",
  "SERVER_URL",
  "COLLECTOR_URL",

  // Database
  "DATABASE_URL",

  // Auth
  "JWT_SECRET",
  "SESSION_EXPIRY",
  "SCIM_BEARER_TOKEN",

  // Agent Watchdog (Phase 113+ — admin-editable budget/threshold knobs)
  "AGENT_WALLCLOCK_TIMEOUT_MS",
  "AGENT_MAX_TOTAL_TOKENS",
  "AGENT_MAX_CONTEXT_BYTES",
  "AGENT_MAX_TOOL_OUTPUT_LENGTH",
  "AGENT_MAX_SKILL_EXECUTION_MS",
  "AGENT_LOOP_DETECTION_WINDOW",
  "AGENT_MEMORY_CHAR_LIMIT",
  "AGENT_MEMORY_REVIEW_INTERVAL",
  "AGENT_MEMORY_DEDUP_THRESHOLD",

  // VAPID Web Push (push_notifications feature)
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",

  // Branding
  "BRANDING_APP_NAME",
  "BRANDING_PRIMARY_COLOR",
  "BRANDING_APP_SUBTITLE",
  "BRANDING_APP_ICON_URL",

  // Feature Flags
  "DISABLE_TELEMETRY",
  "ALLOW_REGISTRATION",
  "DLP_ENABLED",
  // 260829-n95 — DLP_FEATURES_SPEC §2.2: role-name JSON array ("[]") whose
  // members bypass DLP redaction. Admin-editable via PUT /api/system/settings
  // (NOT ALWAYS_READONLY). String VALUE carries a JSON array of role names.
  "DLP_BYPASS_ROLES",
  // Phase 248 (CORE-02, D-18/D-20) — DLP unmask-history retention (days).
  // Global scope, cascade DB > ENV > default via getSetting; the uppercase
  // name keeps the free `process.env[key]` override for air-gapped deploys
  // that configure without a UI. CONFIG_DEFAULTS seeds "" (the
  // chat_message_retention_days precedent): the empty sentinel lets the ENV
  // tier through, while resolveUnmaskRetentionDays applies the effective
  // 365-day default (floor 90, no off-switch — 0 is NOT "never prune").
  "DLP_UNMASK_RETENTION_DAYS",
  // Phase 280 (DLP-01, D-01/D-14) — selectable DLP analysis model
  // ({ providerId, model, allowCloud } JSON, "" sentinel = automatic local
  // Ollama). Global-only, written only through the dedicated admin route
  // PUT /api/system/settings/dlp-model (the generic bulk PUT rejects the key);
  // CONFIG_DEFAULTS seeds "" so the DB > ENV cascade stays reachable.
  "DLP_MODEL",
  // Phase 255 (LANG-01/LANG-03, D-04/D-06) — instance UI-language policy.
  // Global-only: both keys live on the global row and have no per-organization
  // override. CONFIG_DEFAULTS seeds "" (the chat_message_retention_days
  // sentinel): the empty default keeps the ENV tier alive (DB > ENV > default)
  // until an admin writes a non-empty row. The SOLE write path is the dedicated
  // route PUT /api/system/settings/languages — the generic bulk PUT rejects
  // both keys at the schema boundary (bulkSetConfigSchema).
  "UI_LANGUAGES_ENABLED",
  "UI_DEFAULT_LANGUAGE",
  // Phase 259 (PROF-01) — profile-image size cap (KB). Global-only config key
  // resolved DB > ENV > default via getSetting; CONFIG_DEFAULTS seeds "" so the
  // ENV tier stays live. The SOLE write path is the dedicated route
  // PUT /api/system/settings/avatar-cap — the generic bulk PUT rejects the key
  // at the schema boundary (bulkSetConfigSchema).
  "AVATAR_MAX_SIZE_KB",
  // Phase 189 (WSIS-04, D-13): workspace role-graded enforcement kill-switch.
  // FLIPPED "false"→"true" on 2026-09-16 (Plan 189-04 Task 2) after the
  // checkpoint approved it on the three parity-evidence classes: Plan 02
  // route-matrix unit pins green, the E2E parity probes green in a real
  // browser (rebuilt 189 stack), and the shadow-log spot-check clean (78
  // shadow decisions, zero drift). Admin-editable at runtime via
  // PUT /api/system/settings (NOT ALWAYS_READONLY); the persisted DB row is
  // the upgraded-install value (scripts/set-workspace-role-enforcement.cjs
  // overwrite:true + Phase 183 cache fan-out) — CONFIG_DEFAULTS is only the
  // fresh-install seed. Rollback: re-run the script with "false" or PUT the
  // key.
  "WORKSPACE_ROLE_ENFORCEMENT",

  // OCR Configuration
  "OCR_DEFAULT_MODEL",
  "OCR_DEFAULT_MODE",
  "OCR_DEFAULT_CUSTOM_INSTRUCTIONS",
  "OCR_ENABLED",
  "OCR_PRECHECK_CHARS",
  // Phase 205 D-11 (OCR-04) — standardized glm-ocr system prompt, default
  // "Text recognition:" (CONFIG_DEFAULTS). Admin-editable at runtime via
  // PUT /api/system/settings (NOT ALWAYS_READONLY — DB > ENV > default);
  // consumed by buildGlmOcrPrompt via ocrPage. Empty/whitespace value falls
  // back to the legacy per-mode prompts (byte-identical behavior).
  "OCR_PROMPT",

  // Synthesis Configuration
  "SYNTHESIS_LLM_PROVIDER_ID",
  "SYNTHESIS_LLM_MODEL",

  // Phase 68/84 — retention knobs + non-admin upload toggle (UI-editable)
  "upload_draft_retention_days",
  "ALLOW_NON_ADMIN_UPLOAD",
  // 260829-kkn — Upload-draft reaper configurability. Admin-editable via
  // PUT /api/system/settings (DB > ENV > Default; NOT ALWAYS_READONLY);
  // consumed by initUploadDraftReaperScheduler at boot.
  "upload_draft_reaper_enabled",
  "upload_draft_reaper_cron",
  // Phase 84 — Chat message retention (default "" = OFF; sole write path is
  // PUT /api/system/chat-retention, rejected by bulk updateSettings per D-09).
  "chat_message_retention_days",
  // Phase 264 (IMG-03, D-12/D-13) — generated-image retention and per-workspace
  // storage quota. Both are instance-global (D-11). CONFIG_DEFAULTS seeds ""
  // for image_retention_days (OFF = keep indefinitely) and "1024" for
  // image_quota_mb (the 1 GiB default); a stored ""/0 for the quota is an
  // explicit "unlimited" and stays distinct from the unset default. The SOLE
  // write path is the dedicated route PUT /api/system/settings/images — the
  // generic bulk PUT rejects both keys at the schema boundary
  // (bulkSetConfigSchema). See imageQuotaService.resolveImageQuota.
  "image_retention_days",
  "image_quota_mb",

  // Phase 93 — CrossEncoder reranker gate (SC1 default OFF; admin-editable).
  // `rag_reranker_enabled` gates the server→collector /ingest/rerank call;
  // `rag_reranker_candidate_pool` is the over-fetch ratio (D-03, default 4×).
  // Both are DB>ENV>Default (NOT ALWAYS_READONLY) — admin-editable at runtime.
  "rag_reranker_enabled",
  "rag_reranker_candidate_pool",
  // 260815-i4s — rag_search relative score floor (default 0.2 = keep results
  // >= 20% of top score; "0" disables). Admin-editable via PUT /api/system/settings.
  "rag_min_score_ratio",

  // Phase 98 (POST-01 D-05/D-06) — Async post-processing config (admin-editable).
  // `auto_title_enabled` gates fire-and-forget title gen (default ON — UX-critical).
  // `auto_title_model` is the cheap model for title gen (default "" → workspace default).
  // `auto_tags_enabled` gates tag + follow-up suggestions (default OFF — opt-in, Plan 02).
  "auto_title_enabled",
  "auto_title_model",
  "auto_tags_enabled",
  // Phase 157 (CSW-12 D-06) — Batched post-processing opt-in. When "true" AND
  // both auto_title_enabled + auto_tags_enabled are on, a single LLM call
  // returns {title, tags, followUps} JSON (halves first-exchange round-trips).
  // Default unset = "false" (existing two-call path preserved, no breaking change).
  "auto_batch_title_tags",
  // Phase 99 (WEB-01 D-07) — Web search config (admin-editable). web_search_provider
  // default "searxng"; searxng_url default "" (falls back to SEARXNG_URL env).
  "web_search_provider",
  "searxng_url",

  // Phase 152 (WIZ-02, D-04) — Setup-wizard state machine. Values: "active"
  // (fresh install, no admin — wizard owns admin creation) | "completed"
  // (admin exists OR initialize succeeded). Default "" so the boot-time
  // derivation (ensureSetupWizardMode) owns the initial value; mirrors the
  // chat_message_retention_days: "" precedent. NOT in ALWAYS_READONLY — the
  // initialize flow + boot derivation must be able to write it.
  "setup_wizard_mode",

  // Phase 207 (CLOUD-03/04, D-08) — quota presets. "0"/"" sentinel = NOT
  // configured (the D-08 resolution chain then falls through to unlimited);
  // a positive value is the install-level default applied to every user
  // without a per-user override. Admin-editable via PUT /api/system/settings
  // (NOT ALWAYS_READONLY). Per-user overrides live on User (tokenQuotaLimit /
  // storageQuotaGb — 207 schema); the preset is the middle tier of the chain:
  // per-user override > preset > unlimited (fail-open).
  "QUOTA_TOKEN_DEFAULT",
  "QUOTA_STORAGE_GB_DEFAULT",

  // Phase 216 (COST-01/02, D-06/D-08) — COST quota preset (EUR decimal
  // string, ""/"0" sentinel = unset → unlimited fail-open) + unpriced-model
  // fallback rates in integer cents per 1M tokens (SC-4: a model without
  // pricing NEVER bypasses the quota — non-zero built-in floor, warning log).
  // Admin-editable via PUT /api/system/settings (NOT ALWAYS_READONLY).
  // Phase 217 (OCR-01/02/03, D-03/D-04): OCR engine + runtime language set.
  //   OCR_ENGINE  "tesseract" | "ollama"  (unset/"tesseract" = air-gapped
  //               default per D-02; "ollama" = the quality opt-in; invalid →
  //               tesseract + warn, fail-open).
  //   OCR_LANGS   "+"-joined tesseract codes of the BUNDLE set (deu eng fra
  //               ita por rus spa); default "eng"; missing entries skipped
  //               with a warning (never a CDN fetch).
  "OCR_ENGINE",
  "OCR_LANGS",
  "QUOTA_COST_EUR_DEFAULT",
  "QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M",
  "QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M",
  // quick 20261006-quota-tiers (QT-3) — the named-plan catalog. A JSON object
  // string: { "tier-name": { "limitEur": N } } (1..50 tiers, name
  // [a-z0-9-]{1,30}, limitEur ≤2-fraction positive ≤ 1M€). "" = NO catalog
  // (no tier arm in the resolve chain). Admin-editable like the other preset
  // keys (NOT ALWAYS_READONLY); validated by quotaTierCatalogSchema —
  // resolveCostQuota resolves a user's costQuotaTier THROUGH it (source
  // "tier"), the quota dialog assigns a tier per user (admin-only), broken
  // JSON at READ time fails the TIER ARM only (fail-open to the preset,
  // D-08 doctrine).
  "QUOTA_COST_TIERS",

  // Phase 208 (AUTH-01/02, D-02) — SMTP mail config. "" default = NOT
  // configured: the mailer degrades to the operator WARN-log carrier (D-03)
  // and forgot-password keeps its uniform non-enumerating contract. SMTP_PASS
  // is stored encrypted (encryptionService, per-call decrypt — D-02). NOT
  // ALWAYS_READONLY: admin-editable via the Settings → Security panel (Plan
  // 208-04), with logEvent audit on every toggle/config write (D-16).
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_FROM",

  // Phase 208 (AUTH-02, D-13) — policy toggles (admin-settable, DB-overridable;
  // see CONFIG_DEFAULTS comment for the sentinel semantics).
  "AUTH_RESET_VIA_EMAIL",
  "ORG_USER_CEILING",

  // Phase 221 (INSTLIC-02) — instance license slot (no-.env enterprise
  // paste). Value = AES-256-GCM ciphertext of the license JWT
  // (encryptionService, write-seam — SMTP_PASS discipline); consumption
  // decrypts per resolution call. "" / missing row = unset → resolution
  // falls to the ENV LICENSE_KEY / verified-plugin-row fallback / Community
  // (boot + runtime parity via resolveInstanceLicenseFromDB). SOLE write
  // path is the dedicated admin route PUT /api/license/instance — bulk
  // updateSettings REJECTS the key (the chat_message_retention_days D-09
  // precedent: a plaintext JWT must never land unverified) and
  // getAllSettings NEVER lists the row (ciphertext discipline: its metadata
  // rides the admin GET /api/license/instance status route). NOT in
  // ALWAYS_READONLY by intent: DB wins over ENV, so a UI paste takes
  // precedence over a stale env LICENSE_KEY (the plugin-row fallback
  // already overrides the env-derived cached license at boot — the same
  // DB>ENV precedence doctrine).
  "INSTANCE_LICENSE",

  // Phase 274 (D-07) — admin privacy mode ("full" | "explicit" | "none",
  // default "explicit"). CONFIG_DEFAULTS seeds "" (the
  // DLP_UNMASK_RETENTION_DAYS / UI_LANGUAGES_ENABLED sentinel) so the ENV
  // override tier stays reachable (DB > ENV > default); the access-layer
  // resolver maps ""/missing/invalid/unreadable to "explicit" with a warn log.
  "ADMIN_PRIVACY_MODE",

  // Phase 279 (SEC-04, D-16/D-17) — global 2FA policy
  // ({ requirement: "optional" | "instance" | "roles", roleIds: string[] }).
  // CONFIG_DEFAULTS seeds "" (the ADMIN_PRIVACY_MODE sentinel) so the ENV
  // override tier stays reachable; the resolver maps ""/missing/malformed/
  // unknown/unreadable to "optional" with a warn. The SOLE write path is the
  // dedicated admin route PUT /api/system/settings/two-factor-policy — the
  // generic bulk PUT rejects the key at the schema boundary (bulkSetConfigSchema).
  "MFA_POLICY",

  // Phase 290 (DIAG-01, D-01/D-02) — global-only admin diagnostics flag for
  // showing classified/sanitized server errors in chat. The sole write path is
  // the dedicated admin route PUT /api/system/settings/server-errors (the
  // generic bulk PUT rejects the key); the non-empty "false" default makes the
  // persisted/seeded global row the source (DB > ENV) and the non-admin read
  // whitelist deliberately excludes it. Never a per-organization override and
  // never a client-provided flag.
  "SHOW_SERVER_ERRORS",

  // Phase 282 (CFG-03, D-04) — 12 runtime-normal keys promoted from env-only
  // to SystemConfig (DB > ENV > default). Admin-editable via the generic bulk
  // PUT /api/system/settings (no dedicated route, so NO bulkSetConfigSchema
  // rejection branch below). CONFIG_DEFAULTS seeds "" (the
  // DLP_UNMASK_RETENTION_DAYS sentinel) so the process.env tier stays
  // reachable until an admin writes a concrete row; shared validators and
  // typed resolvers live in runtimeSettings.schema.ts.
  "LLM_TIMEOUT",
  "CHAT_MAX_CONCURRENT_PER_USER",
  "OCR_TIMEOUT",
  "OCR_NUM_PREDICT",
  "OCR_NUM_CTX",
  "PRIVACY_LEDGER_RETENTION_DAYS",
  "COLLECTOR_INGEST_TIMEOUT_MS",
  "WIKI_EMBED_TIMEOUT_MS",
  "CONNECTOR_POLL_INTERVAL_MS",
  "ALLOW_WEB_SEARCH",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_MODEL",
]);

/**
 * Phase 255 (LANG-01, D-07/D-08) — the whole instance language policy body of
 * the dedicated admin route PUT /api/system/settings/languages.
 *
 * `strictObject` rejects unknown keys instead of silently stripping them, so an
 * `organizationId` in the body is an explicit 400 (the two keys are global-only)
 * and never a 200 with a `rejected[]` item. The superRefine rejects a duplicate
 * code and a default outside the enabled set — the write-time half of D-07; the
 * read-time resolver still clamps garbage fail-open as defence in depth.
 */
export const languagePolicySchema = z
  .strictObject({
    enabledLanguages: z
      .array(z.enum(UI_LANGUAGE_CODES))
      .min(1, "At least one language is required")
      .max(UI_LANGUAGE_CODES.length),
    defaultUiLanguage: z.enum(UI_LANGUAGE_CODES),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.enabledLanguages).size !== value.enabledLanguages.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["enabledLanguages"],
        message: "Duplicate language code",
      });
    }
    if (!value.enabledLanguages.includes(value.defaultUiLanguage)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultUiLanguage"],
        message: "Default language must be in the enabled set",
      });
    }
  });

export type LanguagePolicyInput = z.infer<typeof languagePolicySchema>;

/**
 * Phase 259 (PROF-01) — the whole instance profile-image size-cap body of the
 * dedicated admin route PUT /api/system/settings/avatar-cap.
 *
 * `maxSizeKb: null` is the RESET convention: the service writes the empty
 * sentinel (never deletes a row) and the next read falls back to ENV and then
 * the 512 KB default. A number is clamped by the SERVER into the
 * `[64, 5120]` KB window before it is persisted — the schema only guarantees
 * an integer within the safe-integer range, so a `0` or `999999` is a legal
 * request that the write seam bounds (the echo reports the stored bound).
 *
 * `strictObject` rejects unknown keys instead of silently stripping them, so an
 * `organizationId` in the body is an explicit 400 (the key is global-only).
 */
export const avatarCapSchema = z.strictObject({
  maxSizeKb: z
    .number()
    .int()
    .min(-Number.MAX_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .nullable(),
});

export type AvatarCapInput = z.infer<typeof avatarCapSchema>;

/**
 * Phase 277 (RBAC-03, D-03) — the whole instance admin-privacy mode body of the
 * dedicated admin route PUT /api/system/settings/admin-privacy.
 *
 * `strictObject` rejects unknown keys instead of silently stripping them, so an
 * `organizationId` in the body is an explicit 400 (the key is global-only and
 * the dedicated route is the sole write path). The mode enum is the entire
 * validation: the read-path resolver keeps mapping ""/missing/unknown to
 * "explicit" fail-closed.
 */
export const adminPrivacySettingSchema = z.strictObject({
  mode: adminPrivacyModeSchema,
});

export type AdminPrivacySettingInput = z.infer<typeof adminPrivacySettingSchema>;

/**
 * Phase 290 (DIAG-01, D-01/D-02) — the whole setting body of the dedicated
 * admin route PUT /api/system/settings/server-errors.
 *
 * `strictObject` rejects unknown keys instead of silently stripping them, so an
 * `organizationId` in the body is an explicit 400 (the key is global-only and
 * the dedicated route is the sole write path).
 */
export const showServerErrorsSettingSchema = z.strictObject({
  enabled: z.boolean(),
});

export type ShowServerErrorsSettingInput = z.infer<
  typeof showServerErrorsSettingSchema
>;

/**
 * Phase 290 (DIAG-01, D-02) — the ONE boolean truth table for
 * SHOW_SERVER_ERRORS, mirroring parseEnvBoolean / resolveAllowWebSearch: false
 * only for "false", "0", "no", "off", "" after trim+lowercase (absent/null is
 * also false); every other value is true.
 */
export function resolveShowServerErrors(
  raw: string | null | undefined,
): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  return !["false", "0", "no", "off", ""].includes(normalized);
}

/**
 * Phase 291 (DLP-02, D-07) — the ONE boolean truth table for DLP_ENABLED,
 * mirroring resolveShowServerErrors / parseEnvBoolean: false only for
 * "false", "0", "no", "off", "" after trim+lowercase (absent/null is also
 * false); every other value is true. Fail-safe toward masking: an unknown or
 * garbage non-empty spelling resolves enabled, never silently disabled.
 */
export function resolveDlpEnabledValue(
  raw: string | null | undefined,
): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  return !["false", "0", "no", "off", ""].includes(normalized);
}

export const setConfigSchema = z.object({
  key: configKeySchema,
  value: z.string(),
  // Phase 183 (SAAS-02, D-04): optional per-item org target — the override's
  // organization arrives explicitly in the body item (requireAdmin stays the
  // sole gate). Absent = global row (the pre-183 behavior, byte-identical).
  // uuid-validated (V5). ALWAYS_READONLY keys remain rejected on the write
  // path regardless of this field (D-11 — enforced in updateSettings).
  organizationId: z.string().uuid().optional(),
});

export const bulkSetConfigSchema = z
  .object({
    configs: z.array(setConfigSchema),
  })
  // Phase 252 plan 15 (S-251-06, T-252-33): the SAME key may not appear twice
  // in one request, whichever scope each item names. The route's audit block
  // used to resolve an entry's organization from a key→org map built on the
  // request, where the last duplicate won — a write could be attributed to a
  // scope that was never written. Rejecting the duplicate at the schema closes
  // the ambiguity before any write or audit row.
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.configs.forEach((config, index) => {
      // Phase 255 (LANG-01, D-06/D-08) — the two language keys have a DEDICATED
      // write surface (PUT /api/system/settings/languages). The generic bulk
      // path must reject them at the schema boundary, so an org-targeted or
      // malformed write can never be absorbed into a 200 `rejected[]` item
      // (the chat_message_retention_days / INSTANCE_LICENSE precedent).
      if (
        config.key === "UI_LANGUAGES_ENABLED" ||
        config.key === "UI_DEFAULT_LANGUAGE"
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "UI language keys are written only through PUT /api/system/settings/languages",
        });
      }
      // Phase 259 (PROF-01) — the profile-image size cap has a DEDICATED write
      // surface (PUT /api/system/settings/avatar-cap) whose strict schema and
      // server-side clamp own its contract. The generic bulk path must reject
      // the key at the schema boundary, so an org-targeted or unclamped write
      // can never be absorbed into a 200 `rejected[]` item (the
      // chat_message_retention_days / INSTANCE_LICENSE / UI-language precedent).
      if (config.key === "AVATAR_MAX_SIZE_KB") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "AVATAR_MAX_SIZE_KB is written only through PUT /api/system/settings/avatar-cap",
        });
      }
      // Phase 264 (IMG-03, D-11/D-12) — image retention/quota have a DEDICATED
      // write surface (PUT /api/system/settings/images). The generic bulk path
      // must reject both keys at the schema boundary so an org-targeted or
      // malformed write can never be absorbed into a 200 `rejected[]` item
      // (the chat_message_retention_days / AVATAR_MAX_SIZE_KB precedent).
      if (
        config.key === "image_retention_days" ||
        config.key === "image_quota_mb"
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "Image retention and quota are written only through PUT /api/system/settings/images",
        });
      }
      // Phase 277 (RBAC-03, D-03) — the admin privacy mode has a DEDICATED
      // write surface (PUT /api/system/settings/admin-privacy) whose strict
      // global-only schema owns its contract. The generic bulk path must reject
      // the key at the schema boundary, so an org-targeted or malformed write
      // can never become a second write path (the image / avatar-cap /
      // UI-language precedent).
      if (config.key === "ADMIN_PRIVACY_MODE") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "ADMIN_PRIVACY_MODE is written only through PUT /api/system/settings/admin-privacy",
        });
      }
      // Phase 279 (SEC-04, D-16/D-17) — the global 2FA policy has a DEDICATED
      // write surface (PUT /api/system/settings/two-factor-policy) whose strict
      // global-only schema owns its contract. The generic bulk path must reject
      // the key at the schema boundary (the admin-privacy / image / avatar-cap /
      // UI-language precedent).
      if (config.key === "MFA_POLICY") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "MFA_POLICY is written only through PUT /api/system/settings/two-factor-policy",
        });
      }
      // Phase 280 (DLP-01, D-01/D-14) — the global DLP analysis model has a
      // DEDICATED write surface (PUT /api/system/settings/dlp-model) whose
      // strict global-only schema owns its contract. The generic bulk path must
      // reject the key at the schema boundary so it can never become a second
      // write path (the MFA_POLICY / admin-privacy / image precedent).
      if (config.key === "DLP_MODEL") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "DLP_MODEL is written only through PUT /api/system/settings/dlp-model",
        });
      }
      // Phase 290 (DIAG-01, D-01/D-02) — the global server-error diagnostics
      // flag has a DEDICATED write surface (PUT /api/system/settings/server-errors)
      // whose strict global-only schema owns its contract. The generic bulk path
      // must reject the key at the schema boundary so it can never become a
      // second write path (the DLP_MODEL / MFA_POLICY / admin-privacy precedent).
      if (config.key === "SHOW_SERVER_ERRORS") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index, "key"],
          message:
            "SHOW_SERVER_ERRORS is written only through PUT /api/system/settings/server-errors",
        });
      }
      if (seen.has(config.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["configs", index],
          message: `Duplicate config key: ${config.key}`,
        });
        return;
      }
      seen.add(config.key);
    });
  });

export type ConfigKey = z.infer<typeof configKeySchema>;
export type SetConfigInput = z.infer<typeof setConfigSchema>;
type BulkSetConfigInput = z.infer<typeof bulkSetConfigSchema>;
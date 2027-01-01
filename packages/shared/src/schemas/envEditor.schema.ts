// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-03) — the SINGLE `.env` key classification contract.
 *
 * Every key documented in the root `.env.example` maps to exactly one class
 * with deterministic precedence:
 *   1. explicit `EDITABLE_ENV_KEYS` allowlist → "editable" (26 keys);
 *   2. `ENV_ALWAYS_READONLY_KEYS` → "readonly" (even though they sit in
 *      configKeySchema — ENV-only infra keys must not read "managed in Settings");
 *   3. `configKeySchema` membership → "system-config";
 *   4. anything else → "readonly".
 * Security invariant: ONLY class "editable" is writable by the env editor.
 * No second allowlist or runtime name heuristic may exist (pinned by parity
 * tests in shared/server/collector/widget).
 *
 * Pure data module: no IO, no side effects, zero deps beyond zod.
 */

import { z } from "zod";
import { configKeySchema } from "./config.schema";

export const ENV_EDITOR_CLASSES = [
  "system-config",
  "editable",
  "readonly",
] as const;
export type EnvEditorClass = (typeof ENV_EDITOR_CLASSES)[number];

/** D-03 initial allowlist — non-secret, env-only, requires restart. */
export const EDITABLE_ENV_KEYS = [
  "LOG_LEVEL",
  "OLLAMA_KEEP_ALIVE",
  "OCR_MODEL",
  "RERANKER_MODEL",
  "WEBSTUDIO_ROOT_DIR",
  "WEBSTUDIO_PREVIEW_PORT_RANGE",
  "WEBSTUDIO_MAX_CONCURRENT_PREVIEWS",
  "WEBSTUDIO_PREVIEW_IDLE_TTL_MS",
  "WEBSTUDIO_CHAT_LOCALE",
  "OLLAMA_CONTAINER_NAME",
  "GDRIVE_API_BASE_URL",
  "GRAPH_API_BASE_URL",
  "GMAIL_API_BASE_URL",
  "TELEGRAM_API_URL",
  "DISCORD_API_URL",
  "DISCORD_GATEWAY_URL",
  "SLACK_API_URL",
  "WHATSAPP_API_URL",
  "OAUTH_SLACK_AUTH_URL",
  "OAUTH_SLACK_TOKEN_URL",
  "OAUTH_GOOGLE_AUTH_URL",
  "OAUTH_GOOGLE_TOKEN_URL",
  "OAUTH_MICROSOFT_AUTH_URL",
  "OAUTH_MICROSOFT_TOKEN_URL",
  "OAUTH_MICROSOFT_TENANT",
  "MCP_OAUTH_REDIRECT_URI",
] as const;
export type EditableEnvKey = (typeof EDITABLE_ENV_KEYS)[number];

/**
 * ALWAYS_READONLY infra keys (mirrors server ALWAYS_READONLY): ENV-only,
 * never DB — classified "readonly" ahead of the configKeySchema arm.
 */
export const ENV_ALWAYS_READONLY_KEYS = [
  "JWT_SECRET",
  "DATABASE_URL",
  "SERVER_PORT",
  "COLLECTOR_PORT",
  "SERVER_URL",
  "COLLECTOR_URL",
] as const;

/** Every key documented in the root `.env.example` (162 keys, sorted). */
export const ENV_EDITOR_KEYS = [
  "AGENT_LOOP_DETECTION_WINDOW",
  "AGENT_MAX_CONTEXT_BYTES",
  "AGENT_MAX_SKILL_EXECUTION_MS",
  "AGENT_MAX_TOOL_OUTPUT_LENGTH",
  "AGENT_MAX_TOTAL_TOKENS",
  "AGENT_MEMORY_CHAR_LIMIT",
  "AGENT_MEMORY_DEDUP_THRESHOLD",
  "AGENT_MEMORY_REVIEW_INTERVAL",
  "AGENT_WALLCLOCK_TIMEOUT_MS",
  "ALLOWED_ORIGINS",
  "ALLOW_PLACEHOLDER_SECRETS",
  "ALLOW_REGISTRATION",
  "ALLOW_WEB_SEARCH",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "API_KEY_HMAC_SECRET",
  "APP_BASE_PATH",
  "AVATAR_MAX_SIZE_KB",
  "CANVA_CLIENT_ID",
  "CANVA_CLIENT_SECRET",
  "CHAT_MAX_CONCURRENT_PER_USER",
  "COLLECTOR_HOST",
  "COLLECTOR_INGEST_TIMEOUT_MS",
  "COLLECTOR_PORT",
  "COLLECTOR_SECRET",
  "COLLECTOR_URL",
  "CONNECTOR_POLL_INTERVAL_MS",
  "DATABASE_URL",
  "DISABLE_TELEMETRY",
  "DISCORD_API_URL",
  "DISCORD_GATEWAY_URL",
  "DROPBOX_CLIENT_ID",
  "DROPBOX_CLIENT_SECRET",
  "EMBEDDING_API_KEY",
  "EMBEDDING_MODEL",
  "EMBEDDING_PROVIDER",
  "ENCRYPTION_KEY",
  "GDRIVE_API_BASE_URL",
  "GMAIL_API_BASE_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GRAPH_API_BASE_URL",
  "HIGGSFIELD_CLIENT_ID",
  "HIGGSFIELD_CLIENT_SECRET",
  "INSTANCE_ID",
  "JWT_SECRET",
  "LDAP_ACCEPT_CERT",
  "LDAP_BIND_DN",
  "LDAP_BIND_PASSWORD",
  "LDAP_FALLBACK_TO_LOCAL",
  "LDAP_GROUP_SEARCH_BASE",
  "LDAP_GROUP_SEARCH_FILTER",
  "LDAP_SEARCH_BASE",
  "LDAP_SEARCH_FILTER",
  "LDAP_URL",
  "LDAP_USE_TLS",
  "LICENSE_KEY",
  "LLM_API_BASE_URL",
  "LLM_API_KEY",
  "LLM_MAX_TOKENS",
  "LLM_MODEL",
  "LLM_PROBE_ALLOW_PRIVATE",
  "LLM_PROVIDER",
  "LLM_TEMPERATURE",
  "LLM_TIMEOUT",
  "LOG_LEVEL",
  "LOVABLE_CLIENT_ID",
  "LOVABLE_CLIENT_SECRET",
  "MAX_UPLOAD_SIZE_MB",
  "MCP_API_KEY",
  "MCP_OAUTH_REDIRECT_URI",
  "MCP_PROBE_ALLOW_PRIVATE",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
  "MILVUS_URL",
  "NETWORK_EGRESS_BLOCKED",
  "NODE_ENV",
  "OAUTH_GOOGLE_AUTH_URL",
  "OAUTH_GOOGLE_TOKEN_URL",
  "OAUTH_MICROSOFT_AUTH_URL",
  "OAUTH_MICROSOFT_TENANT",
  "OAUTH_MICROSOFT_TOKEN_URL",
  "OAUTH_SLACK_AUTH_URL",
  "OAUTH_SLACK_TOKEN_URL",
  "OCR_MODEL",
  "OCR_NUM_CTX",
  "OCR_NUM_PREDICT",
  "OCR_TIMEOUT",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "OIDC_DISCOVERY_URL",
  "OIDC_ENABLED",
  "OIDC_PROVIDER",
  "OIDC_REDIRECT_URI",
  "OIDC_SCOPE",
  "OLLAMA_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_CONTAINER_NAME",
  "OLLAMA_KEEP_ALIVE",
  "OLLAMA_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "OPENROUTER_API_KEY",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_MODEL",
  "PRIVACY_LEDGER_RETENTION_DAYS",
  "PUPPETEER_EXECUTABLE_PATH",
  "REDIS_URL",
  "RERANKER_CACHE_DIR",
  "RERANKER_MODEL",
  "S3_ACCESS_KEY_ID",
  "S3_BUCKET",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_SECRET_ACCESS_KEY",
  "SCIM_BEARER_TOKEN",
  "SEARXNG_SECRET",
  "SEARXNG_URL",
  "SEED_ADMIN_EMAIL",
  "SEED_ADMIN_PASSWORD",
  "SEED_ADMIN_USERNAME",
  "SEED_BOOTSTRAP_ADMIN",
  "SERVER_HOST",
  "SERVER_PORT",
  "SERVER_URL",
  "SESSION_EXPIRY",
  "SLACK_API_URL",
  "SLACK_CLIENT_ID",
  "SLACK_CLIENT_SECRET",
  "SLACK_MCP_CLIENT_ID",
  "SLACK_MCP_CLIENT_SECRET",
  "SMTP_FROM",
  "SMTP_HOST",
  "SMTP_PASS",
  "SMTP_PORT",
  "SMTP_USER",
  "STORAGE_PATH",
  "STORAGE_PROVIDER",
  "SYNTHESIS_LLM_MODEL",
  "TAVILY_API_KEY",
  "TELEGRAM_API_URL",
  "VAPID_PRIVATE_KEY",
  "VAPID_PUBLIC_KEY",
  "VAPID_SUBJECT",
  "VECTOR_DB_API_KEY",
  "VECTOR_DB_PROVIDER",
  "VECTOR_DB_URL",
  "WEBSTUDIO_AGENT_CLAIM_SECRET",
  "WEBSTUDIO_CHAT_LOCALE",
  "WEBSTUDIO_LICENSE_KEY",
  "WEBSTUDIO_MAX_CONCURRENT_PREVIEWS",
  "WEBSTUDIO_PREVIEW_IDLE_TTL_MS",
  "WEBSTUDIO_PREVIEW_PORT_RANGE",
  "WEBSTUDIO_PREVIEW_TOKEN_SECRET",
  "WEBSTUDIO_ROOT_DIR",
  "WHATSAPP_API_URL",
  "WIDGET_API_KEY",
  "WIDGET_PORT",
  "WIDGET_SERVICE_URL",
  "WIKI_EMBED_TIMEOUT_MS",
  "ZOOM_CLIENT_ID",
  "ZOOM_CLIENT_SECRET",
] as const;
export type EnvEditorKey = (typeof ENV_EDITOR_KEYS)[number];

const EDITABLE_KEY_SET: ReadonlySet<string> = new Set(EDITABLE_ENV_KEYS);
const ALWAYS_READONLY_KEY_SET: ReadonlySet<string> = new Set(
  ENV_ALWAYS_READONLY_KEYS,
);
const CONFIG_KEY_SET: ReadonlySet<string> = new Set<string>(
  configKeySchema.options,
);

function classifyEnvKey(key: EnvEditorKey): EnvEditorClass {
  if (EDITABLE_KEY_SET.has(key)) return "editable";
  if (ALWAYS_READONLY_KEY_SET.has(key)) return "readonly";
  if (CONFIG_KEY_SET.has(key)) return "system-config";
  return "readonly";
}

/** Every documented key's single class (26 editable / 59 system-config / 77 readonly). */
export const ENV_EDITOR_CLASSIFICATION: Record<EnvEditorKey, EnvEditorClass> =
  Object.fromEntries(
    ENV_EDITOR_KEYS.map((key) => [key, classifyEnvKey(key)] as const),
  ) as Record<EnvEditorKey, EnvEditorClass>;

// ── Per-key validators for the editable allowlist ────────────────────────────

function integerAtLeast(min: number): z.ZodType<string> {
  return z.string().refine(
    (raw) => {
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) return false;
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && parsed >= min;
    },
    { message: `Expected an integer >= ${min}` },
  );
}

function validUrl(): z.ZodType<string> {
  return z.string().refine((raw) => z.string().url().safeParse(raw).success, {
    message: "Expected a valid URL",
  });
}

function httpUrl(): z.ZodType<string> {
  return z.string().refine(
    (raw) =>
      z.string().url().safeParse(raw).success && /^https?:\/\//i.test(raw),
    { message: "Expected an http(s) URL" },
  );
}

export const ENV_KEY_VALIDATORS: Record<EditableEnvKey, z.ZodType<string>> = {
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]),
  OLLAMA_KEEP_ALIVE: z.string().min(1),
  OCR_MODEL: z.string().min(1),
  RERANKER_MODEL: z.string().min(1),
  WEBSTUDIO_ROOT_DIR: z.string(),
  WEBSTUDIO_PREVIEW_PORT_RANGE: z.string().regex(/^\d{4,5}-\d{4,5}$/),
  WEBSTUDIO_MAX_CONCURRENT_PREVIEWS: integerAtLeast(1),
  WEBSTUDIO_PREVIEW_IDLE_TTL_MS: integerAtLeast(0),
  WEBSTUDIO_CHAT_LOCALE: z.enum(["it", "en"]),
  OLLAMA_CONTAINER_NAME: z.string().min(1),
  GDRIVE_API_BASE_URL: validUrl(),
  GRAPH_API_BASE_URL: validUrl(),
  GMAIL_API_BASE_URL: validUrl(),
  TELEGRAM_API_URL: z.string().min(1),
  DISCORD_API_URL: z.string().min(1),
  DISCORD_GATEWAY_URL: z.string().min(1),
  SLACK_API_URL: z.string().min(1),
  WHATSAPP_API_URL: z.string().min(1),
  OAUTH_SLACK_AUTH_URL: validUrl(),
  OAUTH_SLACK_TOKEN_URL: validUrl(),
  OAUTH_GOOGLE_AUTH_URL: validUrl(),
  OAUTH_GOOGLE_TOKEN_URL: validUrl(),
  OAUTH_MICROSOFT_AUTH_URL: validUrl(),
  OAUTH_MICROSOFT_TOKEN_URL: validUrl(),
  OAUTH_MICROSOFT_TENANT: z.string(),
  MCP_OAUTH_REDIRECT_URI: httpUrl(),
};

export const ENV_MASK = "********";

export const ENV_EDITOR_ERROR_CODES = {
  unavailable: "env_editor_unavailable",
  keyNotEditable: "env_key_not_editable",
  valueInvalid: "env_value_invalid",
  duplicateKey: "env_duplicate_key",
} as const;

/** Strict write body: `{ updates: Record<string, string> }`, at least one key. */
export const envUpdateBodySchema = z
  .strictObject({
    updates: z.record(z.string(), z.string()),
  })
  .refine((data) => Object.keys(data.updates).length > 0, {
    message: "updates must contain at least one key",
    path: ["updates"],
  });

export function isEditableEnvKey(key: string): key is EditableEnvKey {
  return EDITABLE_KEY_SET.has(key);
}

function containsForbiddenEnvValueChars(value: string): boolean {
  return (
    value.includes("\n") ||
    value.includes("\r") ||
    value.includes("\0") ||
    value.includes("${")
  );
}

/**
 * Reject newline, CR, NUL and the dollar-brace sequence for EVERY editable
 * key before running the per-key validator.
 */
export function validateEditableEnvValue(
  key: EditableEnvKey,
  value: string,
): boolean {
  if (containsForbiddenEnvValueChars(value)) return false;
  return ENV_KEY_VALIDATORS[key].safeParse(value).success;
}

/**
 * Validate a parsed update map and return sorted key-NAME lists only (no
 * values — safe to echo in an error envelope).
 */
export function validateEnvUpdateMap(updates: Record<string, string>): {
  nonEditableKeys: string[];
  invalidValueKeys: string[];
} {
  const nonEditableKeys: string[] = [];
  const invalidValueKeys: string[] = [];
  for (const [key, value] of Object.entries(updates)) {
    if (!isEditableEnvKey(key)) {
      nonEditableKeys.push(key);
      continue;
    }
    if (!validateEditableEnvValue(key, value)) {
      invalidValueKeys.push(key);
    }
  }
  return {
    nonEditableKeys: nonEditableKeys.sort(),
    invalidValueKeys: invalidValueKeys.sort(),
  };
}

// ── API response / error contracts (D-05 / D-06) ─────────────────────────────

const EDITOR_UNAVAILABLE_REASONS = [
  "no_root_marker",
  "no_env_file",
  "env_symlink",
  "not_writable",
  "container_deployment",
  "coolify_deployment",
  "desktop_packaged",
] as const;

export type EditorUnavailableReason =
  (typeof EDITOR_UNAVAILABLE_REASONS)[number];

export function isEditorUnavailableReason(
  value: unknown,
): value is EditorUnavailableReason {
  return (
    typeof value === "string" &&
    (EDITOR_UNAVAILABLE_REASONS as readonly string[]).includes(value)
  );
}

export interface SystemEnvEntry {
  key: EnvEditorKey;
  class: EnvEditorClass;
  configured: boolean;
  masked?: string;
}

export interface SystemEnvResponse {
  deployment: {
    mode: "host-native" | "docker" | "coolify" | "desktop";
    supervision: {
      supervised: boolean | null;
      restart: "available" | "disabled";
    };
  };
  editor: {
    writable: boolean;
    reason?: EditorUnavailableReason;
    fileName?: string;
  };
  entries: SystemEnvEntry[];
}

export interface EnvUpdateResponse {
  updated: string[];
  backupCreated: boolean;
  restartRequired: true;
}

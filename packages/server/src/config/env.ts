// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import path from "path";
import { z } from "zod";
import {
  embeddingProviderSchema,
  vectorDbProviderSchema,
  ollamaKeepAliveSchema,
  milvusUrlSchema,
  loadRootEnv,
  resolveRootEnvPath,
  setUploadSizeLimit,
  isPlaceholderSecret,
  allowsPlaceholderSecrets,
} from "@simmetric-chat/shared";
import { logger } from "../utils/logger";
import { parseEnvBoolean } from "../utils/envBoolean";

// OPS-05 (D-12) lineage: env paths resolve __dirname-relative, not
// process.cwd(). The per-package .env files were REMOVED (Phase 177
// cleanup) — the repo-root .env is THE single runtime config. ENV_PATH now
// points at the root file (marker-walk; cwd-adjacent fallback when no
// pnpm-workspace.yaml exists up-chain, e.g. the Tauri packaged layout) and
// stays exported because the fail-loud Zod diagnostics below print it as
// the `Expected .env at:` path.
export const ENV_PATH = resolveRootEnvPath(__dirname);

// Root-only loader: fills ONLY keys absent from process.env (never
// overridden), no values logged. ENV_PATH is the SAME resolved path the
// diagnostics print, keeping the contract byte-identical.
loadRootEnv(__dirname);

// Phase 2 (CORE-03, WR-01): "empty means unset" for the optional plugin
// security keys. `.min(1).optional()` rejects "" and whitespace-only values,
// which makes the WHOLE core fail its boot (`getEnv()` → `process.exit(1)`)
// over a key it does not itself require — inverted from D-02 ("a community
// install must keep booting; the plugin is the component that requires the
// keys"). Mapping empty/whitespace to `undefined` keeps that promise: the
// plugin's `requireSecurityEnv` is then the barrier that NAMES the key, on
// the fail-loud native path, before anything is mounted.
const optionalSecurityKey = z
  .string()
  .optional()
  .transform((value) =>
    value === undefined || value.trim().length === 0 ? undefined : value,
  );

// Phase 178.1 (CF-08): exported for the envExampleParity tripwire's shape
// introspection only — do not mutate (.shape is mutable in Zod).
/**
 * An environment boolean, parsed EXPLICITLY.
 *
 * Every value that comes from the environment is a string, and `Boolean("false")`
 * is `true` — so `z.coerce.boolean()` INVERTS every literal "false". That is not
 * academic: `ALLOW_REGISTRATION: z.coerce.boolean().default(false)` turned the
 * literal `ALLOW_REGISTRATION=false` shipped in `.env.example` into an OPEN public
 * registration, and the same inversion enabled `ALLOW_WEB_SEARCH` past its air-gap
 * gate (code review 249 CR-03). The four toggles that already used this transform
 * were right; the three that did not are the defect. One helper, so a new toggle
 * cannot pick the broken spelling by accident.
 */
const envBoolean = z
  .union([z.boolean(), z.string()])
  .transform(parseEnvBoolean);

export const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  SERVER_PORT: z.coerce.number().default(3000),
  // Phase 265 (TAURI-02, Pitfall 2): explicit listen host. NO default — an
  // unset value keeps Node's all-interfaces bind that Docker relies on; the
  // desktop shell passes 127.0.0.1 so the sidecar is loopback-only. ENV-only
  // infra key: NOT in ALWAYS_READONLY and NOT registered in
  // systemConfigService — read via getEnv() only, same posture as REDIS_URL.
  SERVER_HOST: z.string().optional(),
  COLLECTOR_PORT: z.coerce.number().default(3210),
  // Phase 267 (DEBT-04, D-02): SERVER_URL is ONE public apex truth in a web
  // deployment. It feeds browser-facing URLs (OAuth redirect URIs, password-
  // reset links, Telegram webhooks, the embed's public origin), so it must be
  // the reachable apex the operator registered — never an internal compose
  // host and never a `www.` host. Trailing slashes normalize away because
  // callers concatenate paths. `www.simmetric.chat` is ONLY the Resend email
  // link-tracking host, not the app origin; production boot rejects it.
  // Deliberately NOT https-only: the all-in-one image is a supported
  // production deployment and ships http://localhost:3000. The collector and
  // widget keep their own internal URL by design (server-to-server calls).
  SERVER_URL: z
    .string()
    .default("http://localhost:3000")
    .transform((value) => value.replace(/\/+$/, ""))
    .refine(
      (value) =>
        process.env.NODE_ENV !== "production" ||
        !/^https?:\/\/www\./i.test(value),
      {
        message:
          "SERVER_URL must be the public apex origin, never a www. host — " +
          "www.simmetric.chat is only the Resend email link-tracking host",
      },
    ),
  // Phase 270 (CONN-01, D-01): optional deployment sub-path prefix for
  // browser-facing redirects (e.g. a frontend served under /next). Normalized
  // to "" (root) or a leading-slash, no-trailing-slash prefix: trimmed,
  // trailing slashes dropped, "/" becomes "", and a non-empty value without a
  // leading slash gets one. Rejects protocol-relative ("//host"), backslashes,
  // whitespace, query/fragment and control characters: the value is prefixed
  // into a browser Location header and must stay a plain path prefix. Read via
  // getEnv() only (rawEnvReads gate).
  APP_BASE_PATH: z
    .string()
    .optional()
    .transform((value) => {
      const stripped = (value ?? "").trim().replace(/\/+$/, "");
      if (stripped === "") return "";
      const normalized = stripped.startsWith("/") ? stripped : `/${stripped}`;
      if (normalized.startsWith("//") || !/^\/[A-Za-z0-9._~\-/]+$/.test(normalized)) {
        throw new Error("APP_BASE_PATH must be a plain absolute path prefix");
      }
      return normalized;
    }),
  COLLECTOR_URL: z.string().default("http://localhost:3210"),
  // Server→collector POST /api/ingest wait cap (AbortController around the
  // multipart dispatch in forwardToCollector + the builtinSkills ingest tool).
  // quick 260918-p3h (D-1): UNSET means NO cap — ingestion is unbounded by
  // default (large local-CPU embeddings legitimately exceed any fixed limit;
  // the cancel endpoints are the relief valve). Operators MAY set the key (ms)
  // to restore a wait cap; 0 also disables the cap. When a cap IS configured,
  // the 260918-gxs operator-actionable timeout message and the 260918-k8n
  // connection-cause diagnostics stay intact. ENV-only infra key: NOT in
  // ALWAYS_READONLY and NOT registered in systemConfigService — read via
  // getEnv() only, same posture as REDIS_URL.
  COLLECTOR_INGEST_TIMEOUT_MS: z.coerce.number().int().min(0).optional(),
  // Server→collector POST /api/ingest/wiki-pages wait cap (axios timeout in
  // indexWikiPage — the hourly wiki-consistency reindex path). 2026-09-21
  // incident: the hardcoded 60s aborted large wiki pages mid-embedding
  // (local CPU Xenova is slow), so the drift healed only via manual
  // re-save. Default 30 min (mirrors OCR_TIMEOUT's 10-min posture —
  // local CPU embedding of a chunk batch is slow but bounded); 0 disables
  // the cap entirely. ENV-only infra key (never DB/UI).
  WIKI_EMBED_TIMEOUT_MS: z.coerce.number().int().min(0).default(1800000),
  // Upload size cap (MB) — runtime-configurable evolution of the historical
  // hardcoded 100 MB walls (multer D-04/D-02 cap, express.json D-09, nginx
  // client_max_body_size, CONNECTOR_INGEST_MAX_BYTES, shared
  // createUploadDraftSchema fileSize cap, nginx client_max_body_size).
  // Gated simultaneously by:
  //   - multer walls: documents.ts + uploads.ts + plugins.ts (here),
  //     collector ingest.ts (collector env schema — same key, same default);
  //   - express.json body limit (index.ts — coherence with multer per D-09);
  //   - the shared Zod cap — synced into packages/shared's uploadSizePolicy
  //     after THIS parse (setUploadSizeLimit below) so the Zod gate reads the
  //     CURRENT value at parse time;
  //   - CONNECTOR_INGEST_MAX_BYTES (connector ingest bridge pre-dispatch wall);
  //   - nginx client_max_body_size — docker compose passes the same key to the
  //     frontend image (envsubst template, NGINX_MAX_UPLOAD_SIZE) so the outer
  //     wall never under-trims the inner one;
  //   - the frontend client-cap: served live on GET /api/auth/auth-config as
  //     maxUploadBytes (no Vite rebuild needed to change it).
  // Upper bound 2048 (2 GB): multer buffers multipart in RAM (plugins route
  // memoryStorage) and nginx buffers the body — beyond that a streaming/
  // presigned flow is the right tool, not a bigger cap.
  // ENV-only infra key (NOT in ALWAYS_READONLY, not registered in
  // systemConfigService — same posture as REDIS_URL; restart re-seeded).
  MAX_UPLOAD_SIZE_MB: z.coerce
    .number()
    .int()
    .min(1)
    .max(2048)
    .default(100),
  // WID-04: widget service URL + shared secret for push HTTP cache-bust.
  // WIDGET_SERVICE_URL points at the widget Express service (default :3211).
  // WIDGET_API_KEY is the symmetric shared secret matching the widget
  // service's WIDGET_API_KEY (root .env); when unset, fireWidgetCacheBust is
  // a no-op (5-min TTL is safety net). Optional on the server side so the
  // admin can disable push.
  WIDGET_SERVICE_URL: z.string().default("http://localhost:3211"),
  WIDGET_API_KEY: z.string().min(1).optional(),
  DATABASE_URL: z
    .string()
    .default(
      "postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat",
    ),
  // Phase 252 (SEC-06 / S-251-09): a scaffolding placeholder shipped by the
  // compose (`${JWT_SECRET:-change-me-in-production}`) forges JWTs if the
  // service boots with it. Reject it in production; the explicit override is
  // honoured only outside production.
  JWT_SECRET: z
    .string()
    .min(1, "JWT_SECRET is required")
    .refine(
      (value) =>
        !isPlaceholderSecret(value) ||
        allowsPlaceholderSecrets(
          process.env.NODE_ENV,
          process.env.ALLOW_PLACEHOLDER_SECRETS,
        ),
      {
        message:
          "JWT_SECRET is set to a scaffolding placeholder; set a real secret. " +
          "ALLOW_PLACEHOLDER_SECRETS=1 only permits it outside production.",
      },
    ),
  // Data-at-rest encryption key (provider API keys, backup destination configs).
  // Optional: when set, encryptionService uses this base64 32-byte key directly,
  // decoupling encryption from JWT_SECRET. When unset, falls back to the legacy
  // scryptSync(JWT_SECRET) derivation so existing ciphertexts stay decryptable.
  // Strict base64/length validation lives in encryptionService.ts (consumption site).
  ENCRYPTION_KEY: z.string().optional(),
  // Phase 163 (SCALE-03): HMAC-SHA256 signing key for API keys. Optional base64
  // 32-byte key — strict base64/32-byte validation lives in apiKeyService.ts
  // (consumption site), mirroring the ENCRYPTION_KEY pattern above.
  API_KEY_HMAC_SECRET: z.string().optional(),
  SESSION_EXPIRY: z.coerce.number().default(86400000), // 24h in ms
  // D-08 (Phase 104): Redis connection URL — optional. When absent, Redis
  // features are disabled (graceful degradation per D-02: auth cache falls
  // through to DB, SSE stays single-instance, Bree mutex stays PostgreSQL,
  // rate limits stay in-memory). When set, enables horizontal scaling.
  // Env-only key (not in ALWAYS_READONLY, not UI-editable — follows the same
  // pattern as other infra keys like DATABASE_URL).
  REDIS_URL: z.string().optional(),
  // Phase 249 (LOCK-04 / D-09): this process's identity in distributed-lock
  // logs and connector lease values. Optional: when absent, one UUID is
  // generated on first use and shared by every lock log and connector lease
  // for the process lifetime (utils/instanceId.ts). Changing it only
  // invalidates in-flight connector leases. Env-only key (not in
  // ALWAYS_READONLY, not UI-editable — same pattern as REDIS_URL).
  INSTANCE_ID: z.string().min(1).optional(),
  LLM_PROVIDER: z
    .enum(["openai", "anthropic", "ollama", "openrouter"])
    .default("ollama"),
  LLM_MODEL: z.string().default("gemma4:latest"),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.7),
  LLM_MAX_TOKENS: z.coerce.number().default(4096),
  LLM_TIMEOUT: z.coerce.number().default(0), // no timeout by default — local LLMs on underpowered hardware need unlimited time
  LLM_API_KEY: z.string().optional(),
  LLM_API_BASE_URL: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  OLLAMA_BASE_URL: z.string().default("http://ollama:11434"),
  OLLAMA_MODEL: z.string().optional(),
  OLLAMA_API_KEY: z.string().optional(),
  // Phase 198 (ECCO-01, D-13/OQ-3): Telegram Bot API base URL — air-gap
  // overridable (self-hosted Bot API mirrors / proxies). No phone-home beyond
  // the calls the connector feature itself requires; the default is the
  // public cloud endpoint.
  TELEGRAM_API_URL: z.string().default("https://api.telegram.org"),
  // Phase 198 (ECCO-01, D-15): shared poller ticker cadence (ms) for the ONE
  // per-process interval scheduler that iterates all enabled polling-mode
  // connectors (D-15 — not a per-connector timer).
  CONNECTOR_POLL_INTERVAL_MS: z.coerce.number().default(3000),
  // Phase 199 (ECCO-04, D-02): Discord REST API base URL — air-gap
  // overridable (self-hosted Discord-compatible gateway/proxy). No
  // phone-home beyond the calls the connector feature itself requires; the
  // default is the public cloud endpoint (REST v10 shape).
  DISCORD_API_URL: z.string().default("https://discord.com/api/v10"),
  // Phase 199 (ECCO-04, D-02): Discord Gateway WSS host — the raw-ws
  // Gateway client (discordGateway.ts) connects here; air-gap overridable.
  DISCORD_GATEWAY_URL: z.string().default("wss://gateway.discord.gg"),
  // Phase 200 (ECCO-06, D-02): Slack Web API base URL — air-gap overridable
  // (self-hosted Slack-compatible proxy). No phone-home beyond the calls
  // the connector feature itself requires; the default is the public cloud
  // endpoint.
  SLACK_API_URL: z.string().default("https://slack.com/api"),
  // Phase 200 (ECCO-06, D-06): WhatsApp Cloud API base URL (the Graph API
  // version root) — air-gap overridable (self-hosted Graph-compatible
  // proxy). No phone-home beyond the calls the connector feature itself
  // requires; the default is the public cloud endpoint.
  WHATSAPP_API_URL: z.string().default("https://graph.facebook.com/v18.0"),
  // Ollama Cloud Login — the server container runs `docker exec
  // <OLLAMA_CONTAINER_NAME> ollama login` against the host Docker daemon
  // (socket mounted in docker-compose.yml) to trigger the Ollama daemon's
  // SSH-key-based cloud auth flow. Optional with a default matching the
  // docker-compose ollama service container_name. No request input reaches
  // the docker CLI arguments (hardcoded `exec <name> ollama login` via
  // execFile, not exec), so this value is purely infra config.
  OLLAMA_CONTAINER_NAME: z.string().default("simmetric-chat-ollama"),
  // D-04 (Phase 92-01): ollama-js keep_alive for warm KV cache between
  // requests (guidance 5–30min; never -1/infinite — no permanent memory
  // pinning on small deployments). Threaded to chat/generate/embed calls by
  // the migration plans (92-02+); schema-only in this plan.
  // Single source of truth: packages/shared/src/schemas/env.schema.ts.
  OLLAMA_KEEP_ALIVE: ollamaKeepAliveSchema,
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().default("https://openrouter.ai/api"),
  OPENROUTER_MODEL: z.string().optional(),
  // Agent Watchdogs — replace the removed `maxIterations` cap (ReAct loop is now `while (true)`).
  // Each watchdog blocks a specific failure mode; see docs/agent-watchdogs.md.
  AGENT_WALLCLOCK_TIMEOUT_MS: z.coerce.number().default(600000), // 10 min — absolute upper bound per request
  AGENT_MAX_TOTAL_TOKENS: z.coerce.number().default(200000), // total prompt + completion tokens per request
  AGENT_MAX_CONTEXT_BYTES: z.coerce.number().default(500000), // 500 KB — context array size cap
  AGENT_MAX_TOOL_OUTPUT_LENGTH: z.coerce.number().default(5000), // per-skill output truncation
  AGENT_MAX_SKILL_EXECUTION_MS: z.coerce.number().default(60000), // 1 min — per-skill execution timeout
  AGENT_LOOP_DETECTION_WINDOW: z.coerce.number().default(3), // abort after N identical (tool, input) in a row
  CHAT_MAX_CONCURRENT_PER_USER: z.coerce.number().default(5), // partial replacement of removed chatRateLimiter
  // Phase 97 (MEM-02 D-04): char cap for the composed <memory_context> block
  // injected into the system message by the pre-LLM retrieval hook. The limit
  // bounds only the rendered memory lines (marker + wrapper tags excluded).
  // Default 2000 (Open WebUI precedent). Optional — when unset the default
  // applies. AGENT_MEMORY_REVIEW_INTERVAL is NOT used here (Wave 3 auto-
  // extraction).
  AGENT_MEMORY_CHAR_LIMIT: z.coerce.number().int().positive().default(2000),
  // Phase 97 (MEM-03 D-06): auto-extraction fires every N turns post-done
  // (fire-and-forget, non-blocking). 0 disables the feature. Default 10
  // (Open WebUI precedent). The orchestrator checks turnCount % interval === 0
  // before scheduling the extraction; the in-process setImmediate call is
  // gated by userId non-null (Pitfall 3 anonymous widget guard) +
  // memory_enabled license flag.
  AGENT_MEMORY_REVIEW_INTERVAL: z.coerce.number().int().min(0).default(10),
  // Phase 97 (MEM-03 D-06): cosine similarity threshold for dedup before add.
  // Open WebUI precedent 0.92; tunable 0.85..0.99 per RESEARCH Common Pitfalls.
  AGENT_MEMORY_DEDUP_THRESHOLD: z.coerce.number().min(0.85).max(0.99).default(0.92),
  // OCR Configuration — admin-configurable, supports model:version format per D-03
  OCR_MODEL: z.string().default("glm-ocr:latest"),
  OCR_TIMEOUT: z.coerce.number().default(600000), // 10 min — vision models are slow
  // Phase 221 (PRIVLOG-03/D-08): ledger retention window in days (0 = never prune).
  PRIVACY_LEDGER_RETENTION_DAYS: z.coerce.number().default(30),
  // Max output tokens for the vision OCR model. Admins raise this for dense
  // documents that trip the default cap (the resulting truncation is surfaced
  // via OcrPageResult.truncated). Min 256 guards against pathological typos.
  OCR_NUM_PREDICT: z.coerce.number().int().min(256).default(8192),
  // Phase 205 (OCR-02, D-09): runtime num_ctx override. 0 = use the
  // registry's modelConfig.contextWindow (the request posture); any value
  // >= 1 wins over the registry request. The trained GGUF cap
  // (<arch>.context_length) is audited at runtime via client.show() per
  // D-08 — the silent clamp becomes a greppable warn, never a surprise.
  OCR_NUM_CTX: z.coerce.number().int().min(0).default(0),
  // Synthesis Configuration — model used for the auto-synthesis pipeline
  SYNTHESIS_LLM_MODEL: z.string().default("gemma4:latest"),
  // D-05 (Phase 89-03): "hf-local" is the additive HF v3 provider (@huggingface/transformers).
  // "local" stays the unchanged default (Xenova 2.x). Additive enum, no re-index.
  // Single source of truth: packages/shared/src/schemas/env.schema.ts.
  EMBEDDING_PROVIDER: embeddingProviderSchema,
  EMBEDDING_MODEL: z.string().optional(),
  EMBEDDING_API_KEY: z.string().optional(),
  // D-08 (Phase 91-01): "pgvector" widened additively — mirrors the collector
  // enum. Default "lancedb" is invariant (Rule 3 additive widening). URL is
  // served by /api/system/vector-db-config from getEnv().DATABASE_URL when
  // provider=pgvector.
  // Single source of truth: packages/shared/src/schemas/env.schema.ts.
  VECTOR_DB_PROVIDER: vectorDbProviderSchema,
  VECTOR_DB_URL: z.string().optional(),
  VECTOR_DB_API_KEY: z.string().optional(),
  // Phase 223: Milvus gRPC endpoint (env/compose alias) — served through
  // GET /api/system/settings/vector-db-config (milvus arm) and consumed by
  // the server-side connection-test helper. Single source of truth:
  // packages/shared/src/schemas/env.schema.ts.
  MILVUS_URL: milvusUrlSchema,
  ALLOW_REGISTRATION: envBoolean.default(false),
  // Phase 99 (WEB-01 D-07): web search env keys — ALLOW_WEB_SEARCH hard gate
  // (default false), SEARXNG_URL default localhost:8888, TAVILY_API_KEY optional.
  ALLOW_WEB_SEARCH: envBoolean.default(false),
  // Phase 263 (IMG-02/IMG-06, D-08): the operator-facing air-gap switch. When
  // true, the remote image engines (openai / gemini) fail closed with the
  // typed `image.egress_blocked` error BEFORE any DNS/HTTP; an unreachable
  // local A1111 uses the distinct `image.engine_unreachable` code. Typed here
  // (not a raw process.env read) so it is documented and discoverable; CI's
  // test-airgap job sets it to 1 and the image egress test runs under it.
  NETWORK_EGRESS_BLOCKED: envBoolean.default(false),
  SEARXNG_URL: z.string().default("http://localhost:8888"),
  TAVILY_API_KEY: z.string().optional(),
  // Bootstrap admin — auto-seeded on first startup when no admin user exists
  // yet. The password is a one-shot bootstrap credential: the seeded account
  // carries mustChangePassword=true, so it MUST be rotated at first login via
  // /api/auth/set-initial-password (or /change-password). Override in prod /
  // air-gap deploys to avoid shipping the well-known default. Seeding is
  // skipped entirely once any admin user already exists (idempotent guard).
  // NOTE: parsed via an explicit transform rather than z.coerce.boolean(),
  // because Boolean("false") is true — a literal "false" in the env must
  // actually disable the toggle.
  SEED_BOOTSTRAP_ADMIN: envBoolean
    .default(true),
  SEED_ADMIN_USERNAME: z.string().default("admin"),
  SEED_ADMIN_PASSWORD: z.string().min(8).default("admin123"),
  SEED_ADMIN_EMAIL: z.string().default("admin@example.com"),
  DISABLE_TELEMETRY: envBoolean.default(true),
  LICENSE_KEY: z.string().optional(),
  // Phase 252 (SEC-06 / S-251-09): same guard as the collector's own boot —
  // a server that boots with the compose placeholder would send it on every
  // X-Collector-Secret header. Parity keeps the two processes from diverging.
  COLLECTOR_SECRET: z
    .string()
    .min(1, "COLLECTOR_SECRET is required")
    .refine(
      (value) =>
        !isPlaceholderSecret(value) ||
        allowsPlaceholderSecrets(
          process.env.NODE_ENV,
          process.env.ALLOW_PLACEHOLDER_SECRETS,
        ),
      {
        message:
          "COLLECTOR_SECRET is set to a scaffolding placeholder; set a real secret. " +
          "ALLOW_PLACEHOLDER_SECRETS=1 only permits it outside production.",
      },
    ),
  // SCIM 2.0 provisioning — Bearer token secret used by scimAuth middleware.
  // When unset, all SCIM endpoints return 404 (stealth mode — don't advertise).
  SCIM_BEARER_TOKEN: z.string().optional(),
  // MCP-03 (D-05 / Phase 150): MCP server shared-secret Bearer token for
  // POST /api/mcp/mcp. This is a SHARED SECRET, NOT a user JWT
  // — IDE clients (Cursor/VS Code) cannot mint user JWTs, so the model is a
  // single admin-level integration secret set by the operator. When unset
  // (empty or absent), the MCP server falls back to localhost-only
  // (127.0.0.1/::1) connections + a boot-time warn log (D-06) so local dev
  // with Cursor keeps working without configuration. No `.min(1)` — empty
  // string = unset (matches the SCIM_BEARER_TOKEN precedent above).
  MCP_API_KEY: z.string().optional(),
  // quick 261117-stu: operator-only SSRF relaxation for the TWO MCP probe
  // routes (POST /api/mcp-connections/:id/test and
  // POST /api/mcp-marketplace/:entryId/test). When true those probes may
  // reach loopback and RFC1918 targets — the self-hosted-server case. It does
  // NOT affect install or live connections, and link-local, IPv6 ULA and
  // cloud-metadata targets stay blocked unconditionally.
  // Explicit transform (SEED_BOOTSTRAP_ADMIN/OIDC_ENABLED precedent): a
  // literal "false" must stay false, which z.coerce.boolean() would break.
  MCP_PROBE_ALLOW_PRIVATE: envBoolean
    .default(false),
  // quick 261203-llm: operator-only SSRF relaxation for the setup-wizard
  // Ollama probe (POST /api/system/probe-llm). When true, the probe may reach
  // RFC1918 targets ONLY when the requested host matches OLLAMA_BASE_URL's
  // host (the self-hosted compose sibling, http://ollama:11434) — an arbitrary
  // private target from the unauthenticated wizard stays rejected. Live
  // provider calls are unaffected (they never pass through the probe guard);
  // loopback stays governed by the arm's allowLoopback, and link-local, IPv6
  // ULA and cloud-metadata targets stay blocked unconditionally. Default false
  // keeps the strict posture.
  LLM_PROBE_ALLOW_PRIVATE: envBoolean
    .default(false),
  // OIDC / OAuth provider configuration (Enterprise). Env overrides the DB
  // SsoConfig row; see docs/CONFIGURATION.md "OIDC via environment variables".
  // All optional — when unset, the admin SSO settings panel (DB) remains the
  // source of truth. Air-gap / infra-as-code deployments can ship a working
  // OIDC config via .env alone, with no admin panel interaction and no DB row.
  // NOTE: parsed via an explicit transform rather than z.coerce.boolean(),
  // because Boolean("false") is true — a literal "false" in the env must
  // actually disable the toggle. Same precedent as SEED_BOOTSTRAP_ADMIN above.
  OIDC_ENABLED: envBoolean
    .optional(),
  // Built-in providers get a hardcoded discovery URL (getProviderDiscoveryUrl
  // in the enterprise package); "oidc" = custom IdP via OIDC_DISCOVERY_URL.
  OIDC_PROVIDER: z.enum(["google", "github", "microsoft", "oidc"]).optional(),
  // .url() enforces a valid URL; the https://-only constraint is enforced at
  // the consumption site by openid-client v6 (which rejects http:// issuers in
  // production). Do NOT add a custom https-only regex here — it would reject
  // valid http:// test URLs in dev and duplicate the openid-client check.
  OIDC_DISCOVERY_URL: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  // Plaintext env secret (same posture as OPENAI_API_KEY / COLLECTOR_SECRET
  // before it was made required) — no .min(1) so empty string = unset. The DB
  // path encrypts at rest via encryptionService; the env path does NOT (env
  // file secrecy is the operator's responsibility — file perms, secrets mgr).
  OIDC_CLIENT_SECRET: z.string().optional(),
  OIDC_REDIRECT_URI: z.string().url().optional(),
  // Space-delimited scopes; no enum — providers accept arbitrary scopes.
  // Defaults to "openid email profile" at the consumption site when unset.
  OIDC_SCOPE: z.string().optional(),
  // LDAP provider configuration (Enterprise, Phase 193 D-05). Env overrides
  // the DB SsoConfig row via resolveLdapConfig (mirrors the OIDC idiom above);
  // all optional — when unset, the admin SSO settings panel (DB) remains the
  // source of truth. Plaintext env secret posture: LDAP_BIND_PASSWORD has NO
  // .min(1) so empty string = unset (same as OIDC_CLIENT_SECRET; T-193-01).
  LDAP_URL: z.string().url().optional(),
  LDAP_BIND_DN: z.string().optional(),
  // Plaintext env secret — no .min(1) so empty string = unset. The DB path
  // encrypts at rest via ctx.encrypt (AES-256-GCM); the env path does NOT
  // (env file secrecy is the operator's responsibility). D-05: env plaintext
  // is the preferred carrier over DB ciphertext.
  LDAP_BIND_PASSWORD: z.string().optional(),
  LDAP_SEARCH_BASE: z.string().optional(),
  // Search filter templates; {{username}}/{{dn}} placeholders substituted at
  // the consumption site (username escaped via ldapts escapeFilter, D-11).
  LDAP_SEARCH_FILTER: z.string().optional(),
  LDAP_GROUP_SEARCH_BASE: z.string().optional(),
  LDAP_GROUP_SEARCH_FILTER: z.string().optional(),
  // NOTE: parsed via an explicit transform rather than z.coerce.boolean(),
  // because Boolean("false") is true — a literal "false" in the env must
  // actually disable the toggle. Same precedent as OIDC_ENABLED above.
  LDAP_USE_TLS: envBoolean
    .optional(),
  // Custom CA PEM (certificate-validated TLS per D-08 — never
  // rejectUnauthorized:false). Max length guard keeps operator-supplied PEM
  // blobs bounded.
  LDAP_ACCEPT_CERT: z.string().max(20000).optional(),
  LDAP_FALLBACK_TO_LOCAL: envBoolean
    .optional(),
  // MCP OAuth (outbound) — Phase 195 (MCPO-01 D-05/D-06). OAuth 2.0
  // authorization-code flow toward external providers (Google/Microsoft) for
  // MCP connections. All optional — the server boots without them and the
  // OAuth start route returns a clear 400 { error } when a provider has no
  // client configured. Client credentials are env-only in v1 (air-gap-first,
  // D-06); the per-org oauthClientId column is dormant until Phase 196+.
  GOOGLE_CLIENT_ID: z.string().optional(),
  // Plaintext env secret (same posture as OIDC_CLIENT_SECRET — T-193-01
  // precedent) — no .min(1) so empty string = unset. Env file secrecy is the
  // operator's responsibility; never logged (T-195-03).
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CLIENT_ID: z.string().optional(),
  // Plaintext env secret (same posture as GOOGLE_CLIENT_SECRET above).
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  // Phase 200 (ECCO-06, D-05): Slack OAuth client credentials (env-only in
  // v1, same posture as GOOGLE_CLIENT_* — air-gap-first). Unset = the
  // Connect button hides and the static-token create path stays the only
  // install surface.
  SLACK_CLIENT_ID: z.string().optional(),
  // Plaintext env secret (same posture as GOOGLE_CLIENT_SECRET above).
  SLACK_CLIENT_SECRET: z.string().optional(),
  // Phase 293 (MCP-02, D-09): Wave 1 OAuth provider client credentials —
  // optional env fallbacks for per-connection OAuth overrides (a row override
  // wins when set; unset = the provider is not env-configured). Same
  // plaintext-secret posture as GOOGLE_CLIENT_SECRET: no .min(1), empty string
  // = unset, never logged.
  DROPBOX_CLIENT_ID: z.string().optional(),
  DROPBOX_CLIENT_SECRET: z.string().optional(),
  CANVA_CLIENT_ID: z.string().optional(),
  CANVA_CLIENT_SECRET: z.string().optional(),
  ZOOM_CLIENT_ID: z.string().optional(),
  ZOOM_CLIENT_SECRET: z.string().optional(),
  HIGGSFIELD_CLIENT_ID: z.string().optional(),
  HIGGSFIELD_CLIENT_SECRET: z.string().optional(),
  LOVABLE_CLIENT_ID: z.string().optional(),
  LOVABLE_CLIENT_SECRET: z.string().optional(),
  SLACK_MCP_CLIENT_ID: z.string().optional(),
  SLACK_MCP_CLIENT_SECRET: z.string().optional(),
  // Provider endpoint overrides (air-gap/proxy installs, D-05). Unset = the
  // registry's hardcoded Context7-verified defaults are used. .url() enforces
  // a valid URL the same way OIDC_DISCOVERY_URL does.
  OAUTH_GOOGLE_AUTH_URL: z.string().url().optional(),
  OAUTH_GOOGLE_TOKEN_URL: z.string().url().optional(),
  // Phase 200 (ECCO-06, D-05): Slack endpoint overrides — the same air-gap
  // lever posture as the google/microsoft arms. Unset = the registry's
  // hardcoded Slack defaults are used.
  OAUTH_SLACK_AUTH_URL: z.string().url().optional(),
  OAUTH_SLACK_TOKEN_URL: z.string().url().optional(),
  OAUTH_MICROSOFT_AUTH_URL: z.string().url().optional(),
  OAUTH_MICROSOFT_TOKEN_URL: z.string().url().optional(),
  // Tenant path segment for the Microsoft v2.0 endpoints ("common" default;
  // "organizations" or a tenant-id for enterprise deployments).
  OAUTH_MICROSOFT_TENANT: z.string().optional(),
  // Phase 270 (CONN-06, D-14): desktop fixed-loopback callback override. The
  // Tauri shell passes http://127.0.0.1:17421/api/mcp-connections/oauth/callback
  // to the server sidecar so the redirect URI is stable across launches (the
  // desktop SERVER_URL is an ephemeral Nitro origin). Unset = web behavior
  // (`${SERVER_URL}/api/mcp-connections/oauth/callback`).
  MCP_OAUTH_REDIRECT_URI: z
    .string()
    .url()
    .refine((value) => /^https?:\/\//i.test(value), {
      message: "MCP_OAUTH_REDIRECT_URI must be an http(s) URL",
    })
    .optional(),
  // Phase 196 (MCPO-04, T-196-05): connector API base-URL overrides — the
  // air-gap lever for the first-party connector tools (gdrive_* / graph_*).
  // Unset = the documented provider defaults resolve at the consumption site
  // (https://www.googleapis.com and https://graph.microsoft.com). No
  // phone-home beyond the provider calls the connector tools require.
  GDRIVE_API_BASE_URL: z.string().url().optional(),
  GRAPH_API_BASE_URL: z.string().url().optional(),
  // Phase 197 (MCPO-05, air-gap lever): Gmail API base-URL override for the
  // gmail_* connector tools — same posture as the GDRIVE/GRAPH keys above.
  // Unset = the documented provider default resolves at the consumption site
  // (https://gmail.googleapis.com).
  GMAIL_API_BASE_URL: z.string().url().optional(),
  // --- Optional integration env vars (validated here so missing/malformed
  // values surface at startup, not at feature-use time). All optional with
  // sensible behavior when unset. See CONCERNS.md "Unvalidated process.env". ---
  // VAPID Web Push (push_notifications feature). When unset, push.ts generates
  // ephemeral keys for development and warns.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  // SMTP for password-reset + backup failure notifications. When unset, the
  // relevant features log+skip instead of failing.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().min(1).max(65535).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  // Puppeteer/Chromium executable for archive PDF export. Defaults handled at
  // the consumption site (archiveExportService.ts).
  PUPPETEER_EXECUTABLE_PATH: z.string().optional(),
  // CORS allowlist for the global cors() in index.ts (SEC-01). Comma-separated
  // string parsed into string[] — trim entries, drop empties, fall back to the
  // dev-friendly default list when unset/empty. Do NOT validate URL format
  // strictly: IP/hostname origins (e.g. http://127.0.0.1:5173) must work. The
  // /api/internal/widget path is excluded from this global cors by a wrapper
  // middleware in index.ts so widgetCors remains the sole CORS authority there.
  ALLOWED_ORIGINS: z
    .string()
    .default(
      "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000",
    )
    .transform((val) => {
      const parsed = val
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      return parsed.length > 0
        ? parsed
        : [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:3000",
          ];
    }),
  // Logging level. NOTE: logger.ts reads process.env.LOG_LEVEL directly at
  // module-load (it is imported BY this module, so getEnv() cannot run there).
  // Declaring it here documents/validates the value for any caller that reads
  // it via getEnv(); the logger init path is an accepted structural exception.
  LOG_LEVEL: z
    .enum(["debug", "info", "warn", "error"])
    .default("info"),
  // ── Web Studio plugin (@simmetric-chat/web-studio) — Phase 2 (CORE-03) ──
  // D-01: these keys MUST live in THIS schema — `ctx.env` is `getEnv()` and
  // Zod 4 removes undeclared keys, so a plugin-local parse would be invisible
  // to the plugin while the operator documented the key in .env.example.
  // D-02 interpretation (registered in 02-02-PLAN): security keys are
  // OPTIONAL HERE ("absent" or "empty" both parse to `undefined` —
  // `optionalSecurityKey` below) so every existing community install keeps
  // booting (`getEnv()` runs on every boot); they are REQUIRED inside the
  // plugin's `register()`, where a missing key throws naming the key and the
  // fail-loud loader turns that into `process.exit(1)`. Tuning keys carry
  // their defaults in code.
  //
  // Security keys — no default, no fallback:
  //   WEBSTUDIO_ROOT_DIR is the filesystem jail root for project directories.
  //   WEBSTUDIO_PREVIEW_TOKEN_SECRET is the HMAC secret for preview tokens.
  // WR-01: `optionalSecurityKey` maps ""/whitespace-only to `undefined`, so an
  // operator who writes `WEBSTUDIO_ROOT_DIR=` (the most likely slip) does not
  // take the whole community boot down; the plugin refuses it by name.
  // D-03: neither is, nor ever will be, derived from JWT_SECRET — a secret
  // with a derived fallback turns a JWT rotation into silent credential loss
  // (the ENCRYPTION_KEY lesson measured in Phase 1).
  WEBSTUDIO_ROOT_DIR: optionalSecurityKey,
  WEBSTUDIO_PREVIEW_TOKEN_SECRET: optionalSecurityKey,
  // Phase 10 (D-135.a): HMAC secret the core uses to sign the per-call actor
  // claim on the `X-WS-Actor` header for `source === "plugin"` MCP calls.
  // Optional and independent: never derived from JWT_SECRET nor from
  // WEBSTUDIO_PREVIEW_TOKEN_SECRET, so rotating one does not silently
  // invalidate the other. Absence is a missing capability (the plugin answers
  // `ws_agent_unavailable`), never a boot failure.
  WEBSTUDIO_AGENT_CLAIM_SECRET: optionalSecurityKey,
  // Tuning keys — defaults in code (D-02).
  // Preview port range: "<start>-<end>", 4-5 digits each.
  WEBSTUDIO_PREVIEW_PORT_RANGE: z
    .string()
    .regex(/^\d{4,5}-\d{4,5}$/)
    .default("41000-41999"),
  WEBSTUDIO_MAX_CONCURRENT_PREVIEWS: z.coerce.number().int().min(1).default(4),
  WEBSTUDIO_PREVIEW_IDLE_TTL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .default(1800000),
  // IDE chat locale — the IDE ships it/en only (outside the community ×8).
  WEBSTUDIO_CHAT_LOCALE: z.enum(["it", "en"]).default("it"),
  // D-08: the licence is verified by the plugin itself (licenseMode: "self").
  WEBSTUDIO_LICENSE_KEY: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

let parsedEnv: Env | null = null;

export function getEnv(): Env {
  if (!parsedEnv) {
    const result = envSchema.safeParse(process.env);
    if (!result.success) {
      // OPS-05 (D-13): emit an actionable diagnostic naming the resolved .env
      // absolute path + the missing/invalid keys BEFORE the non-zero exit.
      // Only key NAMES + Zod field-error metadata are logged — never raw
      // secret values (T-83-05b: no new information-disclosure surface).
      const missing = result.error.issues
        .filter(
          (i) =>
            i.code === "invalid_type" &&
            i.message.includes("received undefined"),
        )
        .map((i) => i.path.join("."))
        .join(", ");
      logger.error(
        `[env] Invalid environment variables. Expected .env at: ${ENV_PATH}` +
          (missing ? `\n[env] Missing required key(s): ${missing}` : "") +
          `\n[env] Validation errors: ${JSON.stringify(
            result.error.flatten().fieldErrors,
          )}`,
      );
      process.exit(1);
    }
    parsedEnv = result.data;
    // Shared policy sync (MAX_UPLOAD_SIZE_MB above): push the resolved upload
    // cap into packages/shared's uploadSizePolicy BEFORE any consumer parses
    // drafts (createUploadDraftSchema reads the CURRENT holder value at parse
    // time). Idempotent on re-parse (clearEnvCache in tests) — same value,
    // same holder.
    setUploadSizeLimit(parsedEnv.MAX_UPLOAD_SIZE_MB * 1024 * 1024);
  }
  return parsedEnv;
}

export function clearEnvCache(): void {
  parsedEnv = null;
}

// ─── MAX_UPLOAD_SIZE_MB — upload cap consumption convention ──────────────
// The runtime-configurable upload wall: multer (documents/uploads/plugins),
// express.json (index.ts), the shared Zod cap (synced in getEnv above),
// CONNECTOR_INGEST_MAX_BYTES, nginx envsubst, the /auth/auth-config payload.
//
// CONSUMERS MUST READ IT AS `(getEnv().MAX_UPLOAD_SIZE_MB ??
// DEFAULT_UPLOAD_SIZE_MB) * 1024 * 1024` — never via a new config/env export,
// never a bare read:
//   1. Zod (min(1)/max(2048)/default 100) makes `undefined` unreachable in
//      production — the ?? fallback is NEVER a prod masking path;
//   2. 154 test suites partially mock the ../config/env module (getEnv only)
//      — a missing key would NaN-poison multer 2.4's construction-time limits
//      validation ("Expected limits.fileSize to be a non-negative integer");
//   3. the fallback constant comes from @simmetric-chat/shared, NOT from this
//      module — module mocks don't erase it.


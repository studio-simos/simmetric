// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * @fileoverview Provider preset catalog constants.
 *
 * Pure data — no business logic (per shared package boundary). Each entry
 * describes an LLM provider that can be installed one-click from the
 * Settings → Providers catalog. Entries are seeded into the `ProviderPreset`
 * Prisma table by `packages/server/prisma/seed.ts`.
 *
 * Classification (per CONTEXT D-05/D-06, verified against first-party sources
 * on 2026-11-27 and recorded in docs/PROVIDER_CATALOG.md):
 *   - OpenAI-compatible (`type: "openai"`, authMethod "bearer"):
 *       DeepSeek, Mistral, Kimi/Moonshot, NVIDIA NIM, OpenCode, OpenAI Codex
 *       (unsupported — harness with ChatGPT auth), Qwen (api-key), xAI
 *       (api-key), Z.AI/GLM, Nous Portal (unsupported — auth unverified),
 *       MiniMax, MiniMax China, Xiaomi MiMo, UncensuredAI.
 *     OpenAI-compatible local (`type: "openai"`, authMethod "none" —
 *     keyless-by-design; Bearer opt-in per record):
 *       LM Studio (llmster container-first preset — Phase 218).
 *   - Native (`type: "gemini"`): Gemini. The enum value `xiaomi` stays in
 *     `providerTypeSchema` so existing rows keep validating, but no preset uses
 *     it: Xiaomi MiMo exposes an OpenAI-compatible endpoint and is therefore
 *     classified `type: "openai"` (D-07).
 *   - OAuth (manual references, `requiresOAuth: true`, `baseUrl: null`):
 *       GitHub Copilot (verified manual reference), Copilot ACP (local ACP
 *       server, not an HTTP LLM endpoint — unsupported).
 *     These appear in the catalog as documented manual references; install is
 *     disabled (422 at the route).
 *
 * Retired in Phase 257 (D-06/D-09/D-11): `opencode-go` and `opencode-zen`
 * (superseded by `opencode`), `qwen-oauth` (superseded by `qwen-apikey`) and
 * `xai-grok-oauth` (superseded by `xai-apikey`). Their `provider_presets` rows
 * stay in the database as a trace and are filtered out because the constant no
 * longer lists them; cleanup is manual (docs/PROVIDER_CATALOG.md).
 *
 * Best-effort baseUrls: only LM Studio, whose host (`http://llmster:1234/v1`)
 * is a compose-network convention rather than a vendor endpoint.
 */

const PROVIDER_PRESET_CATEGORIES = [
  "OpenAI-compatible",
  "Cloud (api-key)",
  "Local",
  "Native",
  "OAuth (manual)",
] as const;

export type ProviderPresetCategory = (typeof PROVIDER_PRESET_CATEGORIES)[number];

/**
 * Phase 257 (PROV-01, D-01/D-03) — the dated verification of a preset's
 * catalog facts (`baseUrl`, `docsUrl`, `authMethod`).
 *
 * The type is deliberately WIDE (`date` is `string`, not `as const` literal
 * unions): the server module and fixtures pin dates that differ from the
 * constant's current value, and deriving this type from
 * `(typeof PROVIDER_PRESETS)[number]` would refuse them at typecheck.
 *
 * `method` is `probe` only when a live discovery call actually succeeded with
 * an existing key; otherwise the entry cites first-party documentation (`doc`,
 * D-03/D-05). Verification metadata lives here and not in Prisma columns
 * (D-01): the GET joins it by slug.
 */
export type ProviderPresetVerification = {
  date: string;
  source: string;
  method: "probe" | "doc";
};

/**
 * Phase 257 (PROV-02, D-02) — verification ages out. Exactly this many days
 * still counts as fresh; the server computes `stale` from it, the client only
 * renders the server's boolean (no threshold duplication).
 */
export const PROVIDER_VERIFICATION_MAX_AGE_DAYS = 90;

export const PROVIDER_PRESETS = [
  // ── OpenAI-compatible ────────────────────────────────────────────────
  {
    id: "deepseek",
    name: "DeepSeek",
    type: "openai" as const,
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-v4-pro",
    authMethod: "bearer" as const,
    docsUrl: "https://api-docs.deepseek.com/",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "DeepSeek V4 chat & reasoning models (deepseek-v4-pro, deepseek-flash). OpenAI-compatible API.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://api-docs.deepseek.com/quick_start/pricing",
      method: "doc",
    },
  },
  {
    id: "mistral",
    name: "Mistral",
    type: "openai" as const,
    baseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-large-latest",
    authMethod: "bearer" as const,
    docsUrl: "https://docs.mistral.ai/",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "Mistral AI large, medium, small, and embedding models. OpenAI-compatible base URL.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://docs.mistral.ai/api/endpoint/chat",
      method: "doc",
    },
  },
  {
    id: "kimi-moonshot",
    name: "Kimi / Moonshot",
    type: "openai" as const,
    baseUrl: "https://api.moonshot.ai/v1",
    defaultModel: "kimi-k3",
    authMethod: "bearer" as const,
    docsUrl: "https://platform.kimi.ai/docs",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "Moonshot Kimi long-context models (kimi-k3, kimi-k3.1-pro). OpenAI-compatible.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://platform.kimi.ai/docs/api/chat",
      method: "doc",
    },
  },
  {
    id: "nvidia-nim",
    name: "NVIDIA NIM",
    type: "openai" as const,
    baseUrl: "https://integrate.api.nvidia.com/v1",
    defaultModel: "nvidia/nemotron-3-ultra-550b-a55b",
    authMethod: "bearer" as const,
    docsUrl: "https://docs.nvidia.com/nim/large-language-models/get-started/index",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "NVIDIA NIM hosted open models (Nemotron, Kimi, Mistral). OpenAI-compatible.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-28",
      source: "https://integrate.api.nvidia.com/v1/models",
      method: "probe",
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    type: "openai" as const,
    baseUrl: "https://opencode.ai/inference/openai/v1",
    defaultModel: "deepseek-v4.1-flash",
    authMethod: "bearer" as const,
    docsUrl: "https://opencode.ai/docs/console/api/inference/",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description:
      "OpenAI-compatible chat completions through OpenCode Console (paid models or a Go subscription). Free-tier chat models work only inside the OpenCode client — other clients get HTTP 403 even with a valid key; the Responses, Messages and native Gemini families are not covered by this preset.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-28",
      source: "https://opencode.ai/inference/openai/v1/models",
      method: "probe",
    },
  },
  {
    id: "openai-codex",
    name: "OpenAI Codex",
    type: "openai" as const,
    baseUrl: "https://api.openai.com/v1",
    defaultModel: null,
    authMethod: "bearer" as const,
    docsUrl: "https://developers.openai.com/api/reference/overview",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description:
      "OpenAI Codex is a coding harness that authenticates with a ChatGPT account, not an OpenAI-compatible API-key endpoint. Unsupported for one-click install.",
    nativeToolsReliable: false,
    supported: false,
    verification: {
      date: "2026-11-27",
      source: "https://developers.openai.com/codex/cli",
      method: "doc",
    },
  },
  {
    id: "qwen-apikey",
    name: "Qwen (api-key)",
    type: "openai" as const,
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    authMethod: "bearer" as const,
    docsUrl: "https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "Alibaba Qwen via DashScope OpenAI-compatible mode. Use this if you have a DashScope API key.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope",
      method: "doc",
    },
  },
  {
    id: "xai-apikey",
    name: "xAI (api-key)",
    type: "openai" as const,
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4.7",
    authMethod: "bearer" as const,
    docsUrl: "https://docs.x.ai/developers/models",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "xAI Grok models via API key. OpenAI-compatible.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://docs.x.ai/overview",
      method: "doc",
    },
  },
  {
    id: "zai-glm",
    name: "Z.AI / GLM",
    type: "openai" as const,
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5.3",
    authMethod: "bearer" as const,
    docsUrl: "https://docs.bigmodel.cn/cn/api/introduction",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "Zhipu BigModel GLM-5 series (glm-5.3, glm-5.3-flash). OpenAI-compatible chat completions at /api/paas/v4.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3",
      method: "doc",
    },
  },
  {
    id: "nous-portal",
    name: "Nous Portal",
    type: "openai" as const,
    baseUrl: "https://inference-api.nousresearch.com/v1",
    defaultModel: null,
    authMethod: "bearer" as const,
    docsUrl: "https://hermes-agent.nousresearch.com/docs/integrations/nous-portal",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description:
      "Nous Research inference portal; the authentication scheme is not documented by a first-party source. Unsupported for one-click install.",
    nativeToolsReliable: false,
    supported: false,
    verification: {
      date: "2026-11-27",
      source: "https://hermes-agent.nousresearch.com/docs/integrations/nous-portal",
      method: "doc",
    },
  },
  {
    id: "minimax",
    name: "MiniMax",
    type: "openai" as const,
    baseUrl: "https://api.minimax.io/v1",
    defaultModel: "MiniMax-M3",
    authMethod: "bearer" as const,
    docsUrl: "https://platform.minimax.io/docs/api-reference/text-openai-api",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "MiniMax M3 models (international endpoint). OpenAI-compatible chat completions.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://platform.minimax.io/docs/api-reference/text-openai-api",
      method: "doc",
    },
  },
  {
    id: "minimax-china",
    name: "MiniMax (China)",
    type: "openai" as const,
    baseUrl: "https://api.minimax.cn/v1",
    defaultModel: "MiniMax-M3",
    authMethod: "bearer" as const,
    docsUrl: "https://platform.minimax.cn/docs/api-reference/text-openai-api",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "MiniMax M3 models (China endpoint). OpenAI-compatible chat completions.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://platform.minimax.cn/docs/api-reference/text-openai-api",
      method: "doc",
    },
  },
  {
    id: "uncensuredai",
    name: "UncensuredAI",
    type: "openai" as const,
    baseUrl: "https://uncensuredai.com/v1",
    defaultModel: null,
    authMethod: "bearer" as const,
    docsUrl: "https://uncensuredai.com/en/api",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description:
      "UncensuredAI exposes an OpenAI-compatible chat completions API (base https://uncensuredai.com/v1, Authorization: Bearer). Documented at https://uncensuredai.com/en/api — do not append /v1 a second time.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-28",
      source: "https://uncensuredai.com/v1/models",
      method: "probe",
    },
  },
  // ── Local ────────────────────────────────────────────────────────────
  {
    id: "lm-studio",
    name: "LM Studio",
    type: "openai" as const,
    baseUrl: "http://llmster:1234/v1",
    defaultModel: null,
    authMethod: "none" as const,
    docsUrl: "https://lmstudio.ai/docs/developer/openai-compat",
    requiresOAuth: false,
    category: "Local" as const,
    description:
      "Headless LM Studio container (llmster) on the compose network — OpenAI-compatible daemon at http://llmster:1234/v1 with JIT model listing. Download models with the lms CLI (e.g. lms --host --port 1234 get <model>); Bearer auth optional. Host-native LM Studio: edit the provider baseUrl to http://localhost:1234/v1.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://lmstudio.ai/docs/developer/openai-compat",
      method: "doc",
    },
  },
  // ── Native (dedicated type; Gemini runtime handler shipped) ───────────
  {
    id: "gemini",
    name: "Gemini (Google native)",
    type: "gemini" as const,
    baseUrl: "https://generativelanguage.googleapis.com",
    defaultModel: "gemini-3.8-flash",
    authMethod: "x-api-key" as const,
    docsUrl: "https://ai.google.dev/gemini-api/docs",
    requiresOAuth: false,
    category: "Native" as const,
    description: "Google Gemini via the native Generative Language API (v1beta REST). Native runtime handler shipped — model discovery, streaming, and non-streaming chat are supported.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://aistudio.google.com/api-reference",
      method: "doc",
    },
  },
  {
    id: "xiaomi-mimo",
    name: "Xiaomi MiMo",
    type: "openai" as const,
    baseUrl: "https://api.xiaomimimo.com/v1",
    defaultModel: "mimo-v2.6-pro",
    authMethod: "bearer" as const,
    docsUrl: "https://mimo.mi.com/docs/quick-start/first-api-call",
    requiresOAuth: false,
    category: "OpenAI-compatible" as const,
    description: "Xiaomi MiMo models (mimo-v2.6-pro, mimo-v2.6-flash) via the OpenAI-compatible API.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://mimo.mi.com/docs/en-US/api/chat/openai-api-post",
      method: "doc",
    },
  },
  // ── OAuth (manual references — install disabled, docs link only) ─────
  {
    id: "github-copilot",
    name: "GitHub Copilot",
    type: "openai" as const,
    baseUrl: null,
    defaultModel: null,
    authMethod: "oauth" as const,
    docsUrl: "https://docs.github.com/en/copilot",
    requiresOAuth: true,
    category: "OAuth (manual)" as const,
    description: "GitHub Copilot requires OAuth — manual configuration required. See docs.",
    nativeToolsReliable: false,
    supported: true,
    verification: {
      date: "2026-11-27",
      source: "https://docs.github.com/en/copilot",
      method: "doc",
    },
  },
  {
    id: "copilot-acp",
    name: "Copilot ACP",
    type: "openai" as const,
    baseUrl: null,
    defaultModel: null,
    authMethod: "oauth" as const,
    docsUrl: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server",
    requiresOAuth: true,
    category: "OAuth (manual)" as const,
    description:
      "GitHub Copilot Agent Client Protocol is a local ACP server (NDJSON over stdio/TCP), not an HTTP LLM endpoint. Unsupported for one-click install.",
    nativeToolsReliable: false,
    supported: false,
    verification: {
      date: "2026-11-27",
      source: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server",
      method: "doc",
    },
  },
] as const;

type ProviderPresetConstant = (typeof PROVIDER_PRESETS)[number];

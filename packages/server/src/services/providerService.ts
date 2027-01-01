// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import prisma from "../utils/prisma";
import { encrypt, decrypt } from "./encryptionService";
import { getModelAccessContext } from "./userModelService";
import { resolveUserProviderKey } from "./userProviderKeyService";
import { logger } from "../utils/logger";
import axios, { type AxiosResponse } from "axios";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import { getEnv } from "../config/env";
import { getOllamaClient } from "./ollamaClient";
import { getLlmTimeout } from "./runtimeSettingsService";
// Phase 263 (IMG-01, D-04/D-08): the local A1111 discovery probe reuses the
// repo's single SSRF guard and pinned-agent posture — never a second policy.
import { assertSafeProbeUrl, createPinnedLookup } from "../utils/ssrfGuard";
// Phase 258 (PROV-05, D-04): one URL-building rule for every outbound call.
import { buildProviderUrl } from "./providerUrl";
import { buildGeminiRequestBody, extractGeminiText } from "./geminiRequest";
// Phase 221 (D-03): the non-streaming sink records its NON-ollama arms here
// (the ollama arm rides the client-method wrapper — one row per call).
import { recordProviderCall } from "./privacyLedgerService";
import type { AbortableAsyncIterator, ProgressResponse } from "ollama";
import { PROVIDER_MODEL_MAX_TOKENS_LIMIT, IMAGE_MAX_DISCOVERED_MODELS, IMAGE_MAX_RESPONSE_BYTES, IMAGE_ENGINES, isCloudModelName, type ProviderConfig, type ProviderType, type EndpointType, type ImageModelCatalogEntry } from "@simmetric-chat/shared";
// Phase 263 (F7): model discovery is egress too. The shared destination-keyed
// guard runs before any dispatch so an air-gapped install cannot discover
// models over the network while generation is already blocked.
import { assertImageEgressAllowed, isImageEgressBlocked } from "./images/egressGuard";
import { ImageEngineError } from "./images/types";
import {
  EMBEDDING_PATTERNS,
  CAPABILITY_OVERRIDES,
  NATIVE_TOOLS_OVERRIDES,
  findPresetNativeToolsReliable,
} from "./providerCapabilities";

/**
 * Defense in depth for the per-request output cap: the write schema already
 * bounds it, but a row written before that bound (or by a direct DB edit) must
 * not let one request ask the provider for an absurd number of tokens.
 */
function clampMaxTokens(value: number | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  return Math.min(Math.max(1, Math.trunc(value)), PROVIDER_MODEL_MAX_TOKENS_LIMIT);
}
/**
 * Resolve the effective Ollama base URL at runtime.
 *
 * Two-tier resolution (quick 260930-l4q — UI authority):
 *   1. The Docker service-name placeholder ("ollama:11434") IS still
 *      normalized to OLLAMA_BASE_URL — it's a UI prefill artifact (hardcoded
 *      in SettingsProviders.tsx and the docker-oriented .env/.env.example
 *      default) and must stay environment-correct when a row moves across
 *      host ↔ container runtime.
 *   2. A baseUrl the admin TYPED in the UI (localhost / 127.0.0.1) now WINS
 *      over the env var — before this change both were silently rewritten,
 *      so a host-run dev with a docker-copied .env could never point a row
 *      at its own daemon no matter what the dialog said. In a container a
 *      deliberately-typed localhost:11434 fails VISIBLY (nothing listens on
 *      container-local :11434) and is editable in the same dialog —
 *      deliberate input surfaces errors instead of being silently rewritten.
 * Non-placeholder URLs were already literal (unchanged).
 */
export function resolveOllamaUrl(baseUrl: string): string {
  const envUrl = process.env.OLLAMA_BASE_URL;
  if (!envUrl) return baseUrl;
  if (baseUrl.includes("ollama:11434")) {
    return envUrl;
  }
  return baseUrl;
}

function resolveOllamaEndpoint(baseUrl: string, _isLocal: boolean): string {
  // Both local AND cloud (":cloud") Ollama models are served through the local
  // Ollama daemon, which transparently proxies cloud models to ollama.com using
  // its own cloud login (no per-request API key needed). Routing cloud models
  // directly to https://ollama.com returned 404/401 because that host does not
  // expose /api/chat as a public endpoint. The local daemon is the single
  // gateway — verified: `POST <daemon>/api/chat {"model":"X:cloud"}` → 200.
  // (Previously this special-cased cloud models to "https://ollama.com", which
  //  was introduced by commit 98b612c0b and broke cloud chat — see memory.)
  return resolveOllamaUrl(baseUrl);
}

/**
 * @public — stable model-classification predicate (Phase 180 reviewed-keep:
 * tested directly in providerService.test.ts and referenced by the
 * providerCapabilities capability-derivation contract).
 */
export function isEmbeddingModel(name: string): boolean {
  return EMBEDDING_PATTERNS.some((pattern) => pattern.test(name));
}

export function deriveCapabilities(
  modelName: string,
  providerType: string,
  isCloud = false,
  presetNativeToolsReliable?: boolean,
): string[] {
  const caps: string[] = [];
  if (providerType === "ollama") {
    caps.push(isCloud ? "cloud" : "local-only");
  }
  for (const [pattern, tags] of Object.entries(CAPABILITY_OVERRIDES)) {
    if (modelName.toLowerCase().includes(pattern.toLowerCase())) {
      caps.push(...tags);
    }
  }
  // Phase 95 (D-02) — per-model native-tools reliability tag. Registry
  // override (first-match-wins) beats the preset flag; preset flag beats the
  // default `false`. When the value is `true`, emit `nativeTools`; when
  // `false`, emit nothing (an explicit-unreliable override = "no tag", same
  // shape as absent — D-02). `[...new Set(caps)]` below dedups repeats.
  const lowerName = modelName.toLowerCase();
  let nativeTools = false;
  let registryHit = false;
  for (const [pattern, value] of Object.entries(NATIVE_TOOLS_OVERRIDES)) {
    if (lowerName.includes(pattern.toLowerCase())) {
      nativeTools = value;
      registryHit = true;
      break; // first-match-wins
    }
  }
  if (!registryHit) {
    nativeTools = presetNativeToolsReliable === true;
  }
  if (nativeTools) {
    caps.push("nativeTools");
  }
  return [...new Set(caps)];
}

// ===== CRUD =====

export async function listProviders() {
  return prisma.provider.findMany({
    include: { models: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function listAvailableProviders(userId?: string) {
  const providers = await prisma.provider.findMany({
    // Phase 263 (IMG-01, D-03, T-263-17): the chat picker sees only text
    // providers and non-image models. Image rows get their own surface in 264.
    where: { isEnabled: true, kind: "text" },
    include: {
      models: {
        where: { isEnabled: true, isAvailable: true, isImage: false },
        orderBy: { name: "asc" },
      },
    },
    orderBy: { name: "asc" },
  });
  // Phase 209 (CLOUD-02, D-03): server-side per-user scoping of the picker
  // surface — mode "all" users (default) see everything byte-identically;
  // mode "custom" users see only their allowlisted cloud models. Local
  // models are NEVER filtered (D-02). Absent userId = legacy behavior.
  // Quick 7 (CLOUD-02 extension, provider-level visibility): in custom mode
  // a provider with ZERO visible models (no local + no allowlisted) is
  // HIDDEN entirely — the sponsor's enablement governs the provider chips
  // too, not just the model rows ("all" users keep every provider row —
  // legacy byte-identical surface).
  const access = userId ? await getModelAccessContext(userId) : null;
  return providers
    .filter((p) => p.kind !== "image")
    .map((p) => {
      const isOllamaCloud = p.type === "ollama" && !!p.apiKey;
      const presetNativeTools = findPresetNativeToolsReliable(p.type, p.baseUrl);
      // Defense in depth (T-263-17): the query already excludes image rows;
      // the in-memory filter keeps a caller that pre-loaded rows (or a mocked
      // DB) from ever leaking one into the chat surface.
      const chatModels = p.models.filter((m) => !m.isImage);
      const visibleModels = access
        ? chatModels.filter(
            (m) =>
              m.isLocal ||
              access.mode === "all" ||
              access.allowed.has(`${p.id}:${m.name}`),
          )
        : chatModels;
      if (access && access.mode === "custom" && visibleModels.length === 0) return null;
      return {
        id: p.id,
        name: p.name,
        type: p.type,
        isDefault: p.isDefault,
        models: visibleModels.map((m) => ({
          id: m.id,
          name: m.name,
          displayName: m.displayName,
          isLocal: m.isLocal,
          isDefault: m.isDefault,
          // 260919 model-missing UX: surfaced so the chat model selector can
          // hide/badge OCR + embedding models (they reject chat requests).
          isOcr: m.isOcr,
          isEmbedding: m.isEmbedding,
          capabilities: deriveCapabilities(m.name, p.type, isOllamaCloud && !m.isLocal, presetNativeTools),
        })),
      };
    })
    .filter((p): p is NonNullable<typeof p> => p !== null);
}

/**
 * Phase 264 (IMG-04, D-03/D-28) — the composer's image-model catalog.
 *
 * A SIBLING of `listAvailableProviders`, never a loosening of it: the chat
 * picker keeps hiding image rows. This projection returns only enabled image
 * providers with their enabled+available `isImage` models, flattened to the
 * allowlisted fields the shared `imageModelCatalogEntrySchema` pins (id, name,
 * model, engine, price, locality). `apiKey`, `baseUrl` and adapter text never
 * leave the server. A provider whose engine is missing or outside the closed
 * vocabulary contributes no entries rather than an invalid row.
 */
export async function listImageModels(): Promise<ImageModelCatalogEntry[]> {
  const providers = await prisma.provider.findMany({
    where: { isEnabled: true, kind: "image" },
    include: {
      models: {
        where: { isEnabled: true, isAvailable: true, isImage: true },
        orderBy: { name: "asc" },
      },
    },
    orderBy: { name: "asc" },
  });

  const entries: ImageModelCatalogEntry[] = [];
  for (const provider of providers) {
    const engine = provider.imageEngine;
    if (!engine || !(IMAGE_ENGINES as readonly string[]).includes(engine)) continue;
    for (const model of provider.models) {
      entries.push({
        id: model.id,
        providerId: provider.id,
        providerName: provider.name,
        name: model.name,
        model: model.name,
        engine: engine as ImageModelCatalogEntry["engine"],
        pricePerImage:
          model.pricePerImage != null ? Number(model.pricePerImage) : null,
        isLocal: model.isLocal === true,
      });
    }
  }
  return entries;
}

export async function getProvider(id: string) {
  return prisma.provider.findUnique({
    where: { id },
    include: { models: true },
  });
}export async function createProvider(data: {
  name: string;
  type: string;
  // Phase 258 (PROV-04, D-08): only a `generic` provider carries it; the
  // column stays null for every other type (no backfill).
  endpointType?: string | null;
  // Phase 263 (IMG-01, D-03/D-04): domain discriminator and image engine.
  // An image provider may be `generic` with a null endpointType — its
  // dispatch key is imageEngine, not a chat protocol.
  kind?: string;
  imageEngine?: string | null;
  baseUrl: string;
  apiKey?: string;
}, organizationId: string) {
  const encryptedKey = data.apiKey ? encrypt(data.apiKey) : null;
  // Phase 263 (IMG-01, D-03/D-04): the engine is meaningful only for an image
  // provider — a text provider stores null so a later kind switch can never
  // inherit a stale engine.
  const kind = data.kind ?? "text";
  // quick 261112-osa: explicit org stamp at the call site — the tenant
  // extension never injects org on writes, and the schema default would
  // silently land every new provider in DEFAULT_ORG_ID, defeating the
  // read-scoping of Provider/ProviderModel for every other tenant.
  const provider = await prisma.provider.create({
    data: {
      name: data.name,
      type: data.type,
      // todo 2026-11-29 (258 WR-01): only a generic row carries a protocol —
      // a value on a concrete type is a stale protocol a later generic switch
      // would inherit.
      endpointType: data.type === "generic" ? (data.endpointType ?? null) : null,
      kind,
      imageEngine: kind === "image" ? (data.imageEngine ?? null) : null,
      baseUrl: data.baseUrl,
      apiKey: encryptedKey,
      organizationId,
    },
  });

  // Auto-discover models
  try {
    await refreshModels(provider.id);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.warn(`[provider] Model discovery failed for ${provider.id}: ${message}`);
    await prisma.provider.update({
      where: { id: provider.id },
      data: { lastError: message },
    });
  }

  return getProvider(provider.id);
}

export async function updateProvider(id: string, data: {
  name?: string;
  type?: string;
  endpointType?: string | null;
  // Phase 263 (IMG-01, D-03/D-04): kind and engine. The route validates the
  // RESULTING state (an image provider needs an engine; a text row clears it).
  kind?: string;
  imageEngine?: string | null;
  baseUrl?: string;
  apiKey?: string;
  isEnabled?: boolean;
}) {
  const updateData: Record<string, any> = {};
  if (data.name !== undefined) updateData.name = data.name;
  // Phase 258 (PROV-04, D-09): the route has already read the model count and
  // rejected an explicit null endpointType on a provider that stays generic.
  // Here the `!== undefined` contract matters: omitting endpointType on a
  // generic update must CONSERVE the stored value (a `?? null` would wipe the
  // protocol and make the provider unusable); leaving generic nulls it.
  if (data.type !== undefined) {
    updateData.type = data.type;
    if (data.type === "generic") {
      if (data.endpointType !== undefined) updateData.endpointType = data.endpointType;
    } else {
      updateData.endpointType = null;
    }
  } else if (data.endpointType !== undefined) {
    updateData.endpointType = data.endpointType;
  }
  // Phase 263 (IMG-01, D-03/D-04): mirror the endpointType contract — an
  // engine is meaningful only while the row is an image provider. Switching
  // to text clears it; omitting it on an image update conserves the stored
  // engine (a `?? null` would wipe it and make discovery unusable).
  if (data.kind !== undefined) {
    updateData.kind = data.kind;
    if (data.kind === "image") {
      if (data.imageEngine !== undefined) updateData.imageEngine = data.imageEngine;
    } else {
      updateData.imageEngine = null;
    }
  } else if (data.imageEngine !== undefined) {
    updateData.imageEngine = data.imageEngine;
  }
  if (data.baseUrl !== undefined) updateData.baseUrl = data.baseUrl;
  if (data.isEnabled !== undefined) updateData.isEnabled = data.isEnabled;
  if (data.apiKey !== undefined) {
    updateData.apiKey = data.apiKey ? encrypt(data.apiKey) : null;
  }

  return prisma.provider.update({
    where: { id },
    data: updateData,
    include: { models: true },
  });
}

// ===== Ollama Local Cleanup =====

async function deleteOllamaModelLocally(baseUrl: string, modelName: string) {
  const resolvedBaseUrl = resolveOllamaUrl(baseUrl);
  try {
    await getOllamaClient(resolvedBaseUrl, { timeoutMs: 30000 }).delete({ model: modelName });
    logger.info(`[provider] Deleted Ollama model: ${modelName} from ${resolvedBaseUrl}`);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.warn(`[provider] Failed to delete Ollama model ${modelName} at ${resolvedBaseUrl}: ${message}`);
    // Non-blocking: if Ollama is unreachable or model not found, we still delete from DB
  }
}

// deleteAllOllamaModelsLocally removed (owner decision 2026-09-08): provider
// deletion no longer bulk-deletes models from the Ollama daemon.

// ===== CRUD =====

/**
 * Not-found contract of the provider service. Carries the Prisma P2025 code so
 * a caller's existing P2025 → 404 mapping covers it, and keeps the human
 * message stable for callers that map by message (todo 2026-11-29).
 */
export class ProviderNotFoundError extends Error {
  readonly code = "P2025";

  constructor() {
    super("Provider not found");
    this.name = "ProviderNotFoundError";
  }
}

export async function deleteProvider(id: string) {
  const provider = await prisma.provider.findUnique({
    where: { id },
    include: { models: true },
  });
  if (!provider) throw new ProviderNotFoundError();

  // Owner decision (2026-09-08): deleting a provider must NOT bulk-delete the
  // models from the Ollama daemon — the downloaded models stay on disk and
  // remain visible in the Ollama list; individual models are removable
  // one-at-a-time via DELETE /:providerId/models/:modelId while they are
  // listed. The ProviderModel DB rows cascade via the provider FK (the UI
  // list for THIS provider empties; other providers/models are untouched).

  return prisma.provider.delete({ where: { id } });
}

export async function deleteModel(modelId: string) {
  const model = await prisma.providerModel.findUnique({
    where: { id: modelId },
    include: { provider: true },
  });
  if (!model) throw new Error("Model not found");

  // Clean up locally downloaded Ollama model
  if (model.provider.type === "ollama") {
    await deleteOllamaModelLocally(model.provider.baseUrl, model.name);
  }

  return prisma.providerModel.delete({ where: { id: modelId } });
}

// ===== Model Discovery =====

interface DiscoveredModel {
  name: string;
  isLocal: boolean;
}

async function discoverOllamaModels(
  baseUrl: string,
  apiKey?: string | null,
  timeoutMs = 15000,
): Promise<DiscoveredModel[]> {
  const response = await getOllamaClient(baseUrl, { timeoutMs, apiKey: apiKey ?? undefined }).list();
  const models: Array<{ name: string }> = response.models || [];
  return models.map((m) => ({ name: m.name, isLocal: !isCloudModelName(m.name) }));
}

async function discoverOpenAIModels(
  baseUrl: string,
  apiKey?: string | null,
  pinned?: Record<string, unknown>,
): Promise<DiscoveredModel[]> {
  // Phase 258 (PROV-05, D-04): the helper owns the version rule. A base URL
  // that already ends in /v1 gets one /v1/models (never /v1/v1/models), and a
  // non-version prefix such as /api/paas/v4 is preserved instead of lost.
  const response = await axios.get(buildProviderUrl(baseUrl, "openai", "/models"), {
    // Phase 218 (D-04): KEYLESS tolerance for local OpenAI-compat servers —
    // no Authorization header when no key is stored (llmster with auth OFF).
    // Keyed requests stay byte-identical (Bearer only, no extra headers).
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    timeout: 15000,
    // WR-04: the image branch passes the pinned agent + fail-closed posture.
    ...(pinned ?? {}),
  });
  const models: Array<{ id: string }> = response.data.data || [];
  return models.map((m) => ({ name: m.id, isLocal: false }));
}

async function discoverAnthropicModels(baseUrl: string, apiKey: string): Promise<DiscoveredModel[]> {
  // Phase 258 (PROV-05, D-04): the helper owns the version rule — a base URL
  // that already ends in /v1 gets one /v1/models.
  const response = await axios.get(buildProviderUrl(baseUrl, "anthropic", "/models"), {
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    timeout: 15000,
  });
  const models: Array<{ id: string }> = response.data.data || [];
  return models.map((m) => ({ name: m.id, isLocal: false }));
}

// Gemini (Google Generative Language API) — native REST handler.
// GET /v1beta/models returns objects shaped as
//   { name: "models/gemini-1.5-pro", supportedGenerationMethods: ["generateContent", ...] }
// We keep only models that support `generateContent` and strip the `models/`
// prefix so the stored ProviderModel.name is the bare model id.
async function discoverGeminiModels(
  baseUrl: string,
  apiKey: string,
  pinned?: Record<string, unknown>,
): Promise<DiscoveredModel[]> {
  // Phase 258 (PROV-05, D-04): a base ending in /v1beta (or /v1beta/) gets
  // one /v1beta/models, never /v1beta/v1beta/models.
  const response = await axios.get(buildProviderUrl(baseUrl, "gemini", "/models"), {
    headers: { "x-goog-api-key": apiKey },
    timeout: 15000,
    // WR-04: the image branch passes the pinned agent + fail-closed posture.
    ...(pinned ?? {}),
  });
  const models: Array<{ name: string; supportedGenerationMethods?: string[] }> =
    response.data.models || [];
  return models
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods!.includes("generateContent"))
    .map((m) => ({
      name: m.name.replace(/^models\//, ""),
      isLocal: false,
    }));
}

/**
 * Phase 263 (IMG-01, D-04/D-08) — local A1111 discovery.
 *
 * GET /sdapi/v1/sd-models lists the checkpoints the local engine can serve.
 * The operator-supplied base URL is validated ONCE with the repo's SSRF guard
 * — loopback/RFC1918 allowed by design (an A1111 install is local), cloud
 * metadata and link-local always blocked — and the request rides a pinned
 * agent with redirects fail-closed, exactly like the generation adapter
 * (a1111Adapter.ts). `model_name` is the engine's id; `title` is the fallback
 * display label. A1111 is a local engine, so every discovered model is local.
 */
async function discoverA1111Models(baseUrl: string): Promise<DiscoveredModel[]> {
  let validated: URL;
  try {
    validated = await assertSafeProbeUrl(baseUrl, {
      allowLoopback: true,
      allowPrivate: true,
    });
  } catch (err) {
    throw new Error("The configured image engine URL is not allowed", { cause: err });
  }

  const pinnedHostname = validated.hostname.replace(/^\[|\]$/g, "");
  if (isIP(pinnedHostname) === 0) {
    throw new Error("The configured image engine URL could not be pinned");
  }
  const agent =
    validated.protocol === "https:"
      ? new HttpsAgent({ lookup: createPinnedLookup(pinnedHostname) })
      : new HttpAgent({ lookup: createPinnedLookup(pinnedHostname) });

  const response = await axios.get<Array<{ model_name?: unknown; title?: unknown }>>(
    `${baseUrl.replace(/\/+$/, "")}/sdapi/v1/sd-models`,
    {
      ...(validated.protocol === "https:" ? { httpsAgent: agent } : { httpAgent: agent }),
      proxy: false,
      maxRedirects: 0,
      timeout: 15000,
      // Phase 263 (F8): bound the discovery response before it is buffered —
      // the same shared byte cap the generation adapter uses, never a local
      // duplicate.
      maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
      maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
    },
  );

  const models = Array.isArray(response.data) ? response.data : [];
  return models
    .map((model) =>
      typeof model?.model_name === "string" && model.model_name.length > 0
        ? model.model_name
        : typeof model?.title === "string" && model.title.length > 0
          ? model.title
          : null,
    )
    .filter((name): name is string => name !== null)
    .map((name) => ({ name, isLocal: true }));
}

/**
 * WR-04 (Phase 263 review) — the pinned-agent posture shared by the remote
 * image discovery arms, exactly the one the generation adapters use. The
 * validated URL is already pinned to an IP literal by `assertSafeProbeUrl`,
 * so the agent's lookup can never re-resolve the hostname; redirects are
 * fail-closed (`maxRedirects: 0`), the ambient proxy is bypassed and the
 * response is byte-capped. Chat discovery keeps its pre-existing (unpinned)
 * call because `assertSafeProbeUrl` resolves DNS and blocks public hosts —
 * only the image path is destination-validated up front.
 */
function pinnedImageRequestOptions(validated: URL): Record<string, unknown> {
  const pinnedHostname = validated.hostname.replace(/^\[|\]$/g, "");
  if (isIP(pinnedHostname) === 0) {
    throw new Error("The configured image engine URL could not be pinned");
  }
  const agent =
    validated.protocol === "https:"
      ? new HttpsAgent({ lookup: createPinnedLookup(pinnedHostname) })
      : new HttpAgent({ lookup: createPinnedLookup(pinnedHostname) });
  return {
    ...(validated.protocol === "https:"
      ? { httpsAgent: agent }
      : { httpAgent: agent }),
    proxy: false,
    maxRedirects: 0,
    maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
    maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
  };
}

/**
 * Phase 263 (IMG-01, D-04) — dispatch image discovery on the provider's
 * engine. This runs INSTEAD of `effectiveProviderType`: an image provider may
 * be `type: "generic"` with no `endpointType`, so normalizing it as a chat
 * protocol would throw before discovery ever starts.
 */
async function discoverImageModels(
  provider: { baseUrl: string; imageEngine: string | null },
  apiKey: string | null,
): Promise<DiscoveredModel[]> {
  // Phase 263 (F7): discovery is egress. Validate the RESOLVED destination
  // once, before any dispatch, so `NETWORK_EGRESS_BLOCKED` covers discovery
  // exactly as it covers generation: a public destination is refused, and a
  // cloud-metadata/link-local/URA target is refused unconditionally. This runs
  // before any DNS/HTTP from the engine-specific handlers below.
  let validated: URL;
  try {
    validated = await assertImageEgressAllowed(provider.baseUrl);
  } catch (err) {
    // A typed egress refusal keeps its code so refreshModels records it in
    // lastError and a caller can map it; the guard's validation faults
    // (invalid URL, metadata, link-local) become the stable operator message.
    if (err instanceof ImageEngineError) throw err;
    throw new Error("The configured image engine URL is not allowed", { cause: err });
  }
  // WR-04: the remote arms ride the SAME pinned/fail-closed posture as the
  // A1111 arm below and the generation adapters.
  const pinned = pinnedImageRequestOptions(validated);

  switch (provider.imageEngine) {
    case "openai":
      return discoverOpenAIModels(provider.baseUrl, apiKey, pinned);
    case "gemini":
      if (!apiKey) throw new Error("API key required for Gemini model discovery");
      return discoverGeminiModels(provider.baseUrl, apiKey, pinned);
    case "a1111":
      return discoverA1111Models(provider.baseUrl);
    case null:
    case undefined:
      throw new Error(
        "Image provider has no image engine — set it to openai, gemini or a1111",
      );
    default:
      throw new Error(`Unknown image engine: ${provider.imageEngine}`);
  }
}

/**
 * Phase 209 (COSTS-01, D-08): cheap live auth probe — one models-list call
 * with the user's key. Structured result ONLY (verified + error class);
 * never the key, and never a blocking gate for saving (the key is already
 * persisted by the route). Reuses the existing discovery functions so the
 * probe hits the same endpoints model discovery does.
 */
export async function probeProviderKey(
  provider: { type: string; baseUrl: string; endpointType?: string | null },
  apiKey: string,
): Promise<{ verified: boolean; error?: "auth" | "network" | "timeout" | "unsupported" }> {
  // Phase 258 (code review CR-01): `generic` is a first-class type and carries
  // its protocol on endpointType. Resolve it BEFORE the switch — the old default
  // arm reported `verified: true` for a key that was never exercised, so a made-up
  // key on a generic provider looked verified in the UI.
  let effective: string;
  try {
    effective = effectiveProviderType(provider.type, provider.endpointType);
  } catch {
    return { verified: false, error: "unsupported" };
  }
  try {
    switch (effective) {
      case "openai":
      case "openrouter":
        await discoverOpenAIModels(provider.baseUrl, apiKey);
        break;
      case "anthropic":
        await discoverAnthropicModels(provider.baseUrl, apiKey);
        break;
      case "gemini":
        await discoverGeminiModels(provider.baseUrl, apiKey);
        break;
      default:
        // ollama/local types: no key probe (cloud auth rides the docker-login flow)
        return { verified: true };
    }
    return { verified: true };
  } catch (err: unknown) {
    const axiosErr = err as { response?: { status?: number }; code?: string };
    if (axiosErr.response?.status === 401 || axiosErr.response?.status === 403) {
      return { verified: false, error: "auth" };
    }
    if (axiosErr.code === "ECONNABORTED") {
      return { verified: false, error: "timeout" };
    }
    return { verified: false, error: "network" };
  }
}

/**
 * Phase 258 (PROV-07, D-06) — dry-run discovery before a provider is saved.
 *
 * The key and the base URL come from the request body, never from the DB: this
 * function reads and writes NOTHING. It reuses the same discovery handlers the
 * refresh runs, so the probe exercises exactly the path the provider will use.
 *
 * The response is `{ ok, models?, error? }`. A failure carries a machine token
 * (`auth` | `timeout` | `network`) that the client localizes — no host, path,
 * topology or header ever leaves the server. The logger only ever receives the
 * error message — an axios error carries the request config, whose headers hold
 * the credential, so the error object and that config must never be logged.
 */
export async function probeDiscovery(input: {
  endpointType: EndpointType;
  baseUrl: string;
  apiKey: string;
}): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  try {
    const discovered =
      input.endpointType === "openai"
        ? await discoverOpenAIModels(input.baseUrl, input.apiKey)
        : input.endpointType === "anthropic"
          ? await discoverAnthropicModels(input.baseUrl, input.apiKey)
          : await discoverGeminiModels(input.baseUrl, input.apiKey);
    return { ok: true, models: discovered.map((model) => model.name) };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("[provider] probe failed", {
      endpointType: input.endpointType,
      error: message,
    });
    // todo 2026-11-29 (258 WR-03): the client localizes the failure, so the
    // wire carries a machine token — never English prose and never a status
    // the client would render verbatim. The transport detail stays in the log.
    const axiosErr = err as { response?: { status?: number }; code?: string };
    if (axiosErr.response?.status === 401 || axiosErr.response?.status === 403) {
      return { ok: false, error: "auth" };
    }
    if (axiosErr.code === "ECONNABORTED") {
      return { ok: false, error: "timeout" };
    }
    return { ok: false, error: "network" };
  }
}

export async function refreshModels(
  providerId: string,
  options?: { timeoutMs?: number; silent?: boolean },
): Promise<number> {
  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    include: { models: true },
  });
  if (!provider) throw new Error("Provider not found");

  const apiKey = provider.apiKey ? decrypt(provider.apiKey) : null;
  // Phase 263 (IMG-01, D-04): the image branch is tested FIRST — a kind
  // "image" provider is dispatched on imageEngine, never on effectiveProviderType
  // (which throws for a generic row without a chat protocol, and an A1111
  // provider legitimately has none).
  const isImageProvider = provider.kind === "image";
  let discovered: DiscoveredModel[];

  try {
    if (isImageProvider) {
      discovered = await discoverImageModels(provider, apiKey);
    } else {
      // Phase 258 (D-10): a generic row discovers models with its endpointType's
      // handler, exactly like the resolver dispatches it.
      const effectiveType = effectiveProviderType(provider.type, provider.endpointType);
      switch (effectiveType) {
        case "ollama":
          discovered = await discoverOllamaModels(
            resolveOllamaUrl(provider.baseUrl),
            apiKey,
            options?.timeoutMs ?? 15000,
          );
          break;
        case "openrouter":
        case "openai":
          // Phase 218 (D-04): local OpenAI-compat servers (LM Studio/llmster,
          // Bearer optional) discover KEYLESS — no Authorization header when no
          // key is stored. A cloud preset without a key hits the remote 401 and
          // gets the SAME legacy message mapped here (cloud UX parity, RESEARCH
          // §3/P2 — never regress the fail-fast cloud error). probeProviderKey
          // is untouched (it is keyed by contract).
          try {
            discovered = await discoverOpenAIModels(provider.baseUrl, apiKey);
          } catch (err) {
            const status = (err as { response?: { status?: number } }).response?.status;
            if (!apiKey && (status === 401 || status === 403)) {
              throw new Error(
                `API key required for ${effectiveType === "openrouter" ? "OpenRouter" : "OpenAI"} model discovery`,
                { cause: err },
              );
            }
            throw err;
          }
          break;
        case "anthropic":
          if (!apiKey)
            throw new Error("API key required for Anthropic model discovery");
          discovered = await discoverAnthropicModels(provider.baseUrl, apiKey);
          break;
        case "gemini":
          if (!apiKey)
            throw new Error("API key required for Gemini model discovery");
          discovered = await discoverGeminiModels(provider.baseUrl, apiKey);
          break;
        case "xiaomi":
        case "minimax":
          throw new Error(
            `Native handler for ${effectiveType} not yet implemented — install the OpenAI-compatible variant or wait for the handler follow-up task`,
          );
        default:
          throw new Error(`Unknown provider type: ${effectiveType}`);
      }
    }
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    await prisma.provider.update({
      where: { id: providerId },
      data: options?.silent
        ? { lastSyncAt: new Date() }
        : { lastError: message, lastSyncAt: new Date() },
    });
    throw err;
  }

  // Phase 263 (F8): one discovery response writes one row per entry, so the
  // list is bounded before anything is upserted. The cap is shared
  // (IMAGE_MAX_DISCOVERED_MODELS) and applied to every discovery arm — a
  // hostile or broken engine cannot turn one refresh into unbounded writes.
  const cappedDiscovered = discovered.slice(0, IMAGE_MAX_DISCOVERED_MODELS);
  if (discovered.length > cappedDiscovered.length) {
    logger.warn(
      `[provider] Discovery for ${providerId} returned ${discovered.length} models — capping at ${IMAGE_MAX_DISCOVERED_MODELS}`,
    );
  }
  const discoveredNames = new Set(cappedDiscovered.map((d) => d.name));

  // Upsert discovered models — idempotent to prevent race-condition duplicates
  for (const model of cappedDiscovered) {
    const isEmbedding = isEmbeddingModel(model.name);
    await prisma.providerModel.upsert({
      where: {
        providerId_name: {
          providerId,
          name: model.name,
        },
      },
      update: {
        isLocal: model.isLocal,
        isAvailable: true,
        isEmbedding,
        // Phase 263 (IMG-01, D-03): every model under an image provider is an
        // image model — the chat picker filters isImage rows out in both arms.
        isImage: isImageProvider,
        // quick 261112-osa: healing arm — a model row that drifted to the
        // default org is re-stamped to its parent provider's org on the next
        // refresh. Derived from the loaded provider row (never a parameter):
        // index.ts's boot loop calls refreshModels outside any tenant context.
        organizationId: provider.organizationId,
        // quick 261116-ojl: pricing is deliberately ABSENT from the update arm
        // — a refresh must never clobber an administrator's rates.
      },
      create: {
        providerId,
        name: model.name,
        isLocal: model.isLocal,
        isAvailable: true,
        isEmbedding,
        // Phase 263 (IMG-01, D-03): marked on creation AND on the update arm,
        // so a provider whose kind changed image→text heals its rows too.
        isImage: isImageProvider,
        organizationId: provider.organizationId,
        // quick 261116-ojl: "no configured price" means 0 in USD. Every model
        // discovered from now on starts at the default (the update arm above
        // never touches pricing). Numeric literals are correct: this module
        // does not import Prisma.
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        // IN-01 (Phase 263 review): the per-image price follows the same
        // never-NULL contract as the token prices, so a raw read never sees
        // NULL where the documented value is 0.
        pricePerImage: 0,
        currency: "USD",
      },
    });
  }

  // Mark absent models as unavailable. A silent (automatic) refresh skips this
  // when the provider already has enabled models and discovery returned fewer
  // rows than are saved: a transient empty/partial /api/tags must never empty
  // or thin the chat selector (D-06, PITFALLS P7).
  const skipAbsentMarking =
    options?.silent === true &&
    provider.models.some((m) => m.isEnabled) &&
    cappedDiscovered.length < provider.models.length;
  if (!skipAbsentMarking) {
    for (const existing of provider.models) {
      if (!discoveredNames.has(existing.name) && existing.isAvailable) {
        await prisma.providerModel.update({
          where: { id: existing.id },
          data: { isAvailable: false },
        });
      }
    }
  }

  // Clear error on success
  await prisma.provider.update({
    where: { id: providerId },
    data: { lastError: null, lastSyncAt: new Date() },
  });

  return cappedDiscovered.length;
}

// ===== Best-effort Ollama catalogue sync (Phase 273, PROV-02, D-03/D-06/D-07) =====

const AUTO_REFRESH_WINDOW_MS = 30_000;
const AUTO_REFRESH_TIMEOUT_MS = 2500;
const inFlightAutoRefresh = new Map<string, Promise<void>>();

/** Test isolation for the module-level single-flight map. */
export function resetOllamaCatalogSyncForTests(): void {
  inFlightAutoRefresh.clear();
}

/**
 * Automatic, best-effort Ollama catalogue refresh run on the read path of
 * `GET /models/available`. Chat users hold `provider:read` only, so freshness
 * cannot rely on the write-gated refresh route.
 *
 * - In air-gap (`NETWORK_EGRESS_BLOCKED`) it returns before any query or
 *   outbound discovery (D-07).
 * - It queries enabled text Ollama providers through the tenant-scoped Prisma
 *   extension and only refreshes those whose `lastSyncAt` is null or older
 *   than the throttle window (~30 s).
 * - Concurrent callers for the same provider share one in-flight promise.
 * - Discovery uses a short timeout and silent mode; failures are caught and
 *   logged at warn level only — the saved rows stay the response (D-06).
 */
export async function refreshOllamaModelsBestEffort(now = Date.now()): Promise<void> {
  if (isImageEgressBlocked()) return;

  let providers: Array<{ id: string; lastSyncAt: Date | null }>;
  try {
    providers = await prisma.provider.findMany({
      where: { type: "ollama", isEnabled: true, kind: "text" },
      select: { id: true, lastSyncAt: true },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("[provider] Ollama auto-refresh query failed", { error: message });
    return;
  }

  const due = providers.filter(
    (p) =>
      p.lastSyncAt === null ||
      now - p.lastSyncAt.getTime() >= AUTO_REFRESH_WINDOW_MS,
  );
  if (due.length === 0) return;

  await Promise.all(
    due.map(async (p) => {
      const existing = inFlightAutoRefresh.get(p.id);
      if (existing) {
        await existing;
        return;
      }
      const flight = (async () => {
        try {
          await refreshModels(p.id, {
            timeoutMs: AUTO_REFRESH_TIMEOUT_MS,
            silent: true,
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn("[provider] Ollama auto-refresh failed (using saved rows)", {
            providerId: p.id,
            error: message,
          });
        }
      })();
      inFlightAutoRefresh.set(p.id, flight);
      try {
        await flight;
      } finally {
        if (inFlightAutoRefresh.get(p.id) === flight) {
          inFlightAutoRefresh.delete(p.id);
        }
      }
    }),
  );
}

// ===== Missing exports needed by routes/providers.ts =====

/**
 * Phase 263 (IMG-01, T-263-17) — the chat default selector must never land on
 * an image row. Exported so the routes map the refusal to a 400 instead of a
 * generic 500 (the messages are English, no i18n key — like the endpoint guard).
 */
export const IMAGE_PROVIDER_DEFAULT_MESSAGE = "Image providers cannot be the chat default";
export const IMAGE_MODEL_DEFAULT_MESSAGE = "Image models cannot be the chat default";

export async function setDefaultProvider(id: string) {
  const provider = await prisma.provider.findUnique({
    where: { id },
    select: { kind: true },
  });
  if (provider?.kind === "image") throw new Error(IMAGE_PROVIDER_DEFAULT_MESSAGE);
  return prisma.$transaction([
    prisma.provider.updateMany({ where: { isDefault: true }, data: { isDefault: false } }),
    prisma.provider.update({ where: { id }, data: { isDefault: true } }),
  ]);
}

export async function setDefaultModel(modelId: string) {
  const model = await prisma.providerModel.findUnique({
    where: { id: modelId },
    include: { provider: { select: { kind: true } } },
  });
  if (model && (model.isImage || model.provider?.kind === "image")) {
    throw new Error(IMAGE_MODEL_DEFAULT_MESSAGE);
  }
  return prisma.$transaction([
    prisma.providerModel.updateMany({ where: { isDefault: true }, data: { isDefault: false } }),
    prisma.providerModel.update({ where: { id: modelId }, data: { isDefault: true } }),
  ]);
}

export async function listModels(providerId: string) {
  return prisma.providerModel.findMany({
    where: { providerId },
    orderBy: { name: "asc" },
  });
}

export async function updateModel(modelId: string, data: {
  displayName?: string | null;
  isEnabled?: boolean;
  isEmbedding?: boolean;
  isOcr?: boolean;
  temperature?: number | null;
  maxTokens?: number | null;
}) {
  const updateData: Record<string, any> = {};
  if (data.displayName !== undefined) updateData.displayName = data.displayName;
  if (data.isEnabled !== undefined) updateData.isEnabled = data.isEnabled;
  if (data.isEmbedding !== undefined) updateData.isEmbedding = data.isEmbedding;
  if (data.isOcr !== undefined) updateData.isOcr = data.isOcr;
  if (data.temperature !== undefined) updateData.temperature = data.temperature;
  if (data.maxTokens !== undefined) updateData.maxTokens = data.maxTokens;

  return prisma.providerModel.update({
    where: { id: modelId },
    data: updateData,
  });
}

// ===== Model Lookup =====

export async function getModelById(modelId: string) {
  return prisma.providerModel.findUnique({ where: { id: modelId } });
}

// ===== Ollama Model Availability Validation =====

/**
 * Validates that an Ollama model actually exists on the Ollama server.
 * Used as a pre-flight check before allowing isEmbedding to be toggled on.
 *
 * - Non-Ollama providers: returns immediately (no-op)
 * - Ollama providers: lists models via ollama-js, checks model name in response
 * - Model not found: throws with actionable error including docker exec pull command
 * - Network error/timeout: throws with "Cannot verify model availability" message
 */
export async function validateOllamaModelAvailability(providerId: string, modelName: string): Promise<void> {
  const provider = await prisma.provider.findUnique({ where: { id: providerId } });
  if (!provider || provider.type !== "ollama") {
    return; // Non-Ollama provider — no validation needed
  }

  const resolvedBaseUrl = resolveOllamaUrl(provider.baseUrl);

  try {
    const response = await getOllamaClient(resolvedBaseUrl, { timeoutMs: 5000 }).list();
    const models: Array<{ name: string }> = response.models || [];
    const found = models.some((m) => m.name === modelName);

    if (!found) {
      throw new Error(
        `Ollama embedding model '${modelName}' not found on the Ollama server. ` +
        `Pull it first: docker exec simmetric-chat-ollama ollama pull ${modelName}`,
      );
    }
  } catch (err: unknown) {
    // If it's already our "not found" error, re-throw it
    if (err instanceof Error && err.message.includes("not found on the Ollama server")) {
      throw err;
    }
    // Network errors, timeouts, etc. The factory's AbortSignal.timeout surfaces
    // a DOMException named "TimeoutError" (RESEARCH Pattern 3).
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error("Cannot verify model availability on Ollama: request timed out after 5 seconds", { cause: err });
    }
    throw new Error(`Cannot verify model availability on Ollama: ${message}`, { cause: err });
  }
}

// ===== Model Pulling =====

interface OllamaPullStream {
  provider: { id: string; baseUrl: string };
  modelName: string;
  // 92-02: ollama-js pull iterator (was NodeJS.ReadableStream NDJSON). The
  // single sanctioned type change — consumed only by routes/providers.ts.
  stream: AbortableAsyncIterator<ProgressResponse>;
}

export async function startOllamaPull(providerId: string, modelName: string): Promise<OllamaPullStream> {
  const provider = await prisma.provider.findUnique({ where: { id: providerId } });
  if (!provider) throw new Error("Provider not found");
  if (provider.type !== "ollama") throw new Error("Model pulling is only supported for Ollama providers");

  const resolvedBaseUrl = resolveOllamaUrl(provider.baseUrl);
  logger.info(`[provider] Pulling Ollama model: ${modelName} from ${resolvedBaseUrl}`);

  const apiKey = provider.apiKey ? decrypt(provider.apiKey) : null;

  try {
    // timeoutMs: 0 — pulls are unbounded (same as the old axios timeout: 0).
    const stream = await getOllamaClient(resolvedBaseUrl, {
      timeoutMs: 0,
      apiKey: apiKey ?? undefined,
    }).pull({ model: modelName, stream: true });

    return {
      provider: { id: provider.id, baseUrl: provider.baseUrl },
      modelName,
      stream,
    };
  } catch (err: unknown) {
    // ollama-js ResponseError is thrown but NOT exported by the module —
    // duck-type it via err.status_code (RESEARCH Pattern 3). Connection
    // failures surface as TypeError("fetch failed") with the errno on
    // err.cause.code (undici).
    const errAny = err as { message?: string; code?: string; cause?: { code?: string }; status_code?: number };
    const message = errAny.message || String(err);
    const code = errAny.cause?.code || errAny.code || "";
    let userMessage = `Ollama is unreachable at ${resolvedBaseUrl}: ${message} (${code})`;

    if (typeof errAny.status_code === "number") {
      const status = errAny.status_code;
      if (status === 404) {
        userMessage = `Model "${modelName}" not found. Please check the spelling and try again.`;
      } else {
        userMessage = `Ollama returned HTTP ${status}: ${message}`;
      }
    }

    logger.error(`[provider] Ollama pull failed at ${resolvedBaseUrl}`, { code, message, status: errAny.status_code });
    throw new Error(userMessage, { cause: err });
  }
}

// ===== Resolution =====

// 260917-mz6 (widget error fix): when the requested named model has NO
// ProviderModel row on a provider, degrade to that provider's first
// isEnabled && isAvailable model instead of letting the arm fall through
// (the old behavior returned null and cascaded to buildFallbackConfig with
// the SAME dead model → hard "model not found" SSE error on unpinned
// widgets — an unpinned widget chat lands on Chat.model's schema default
// "qwen2.5:3b", which may not exist on any provider). The degradation is
// OBSERVABLE: logger.info names the requested model, the degraded-to model
// and the provider name — never silent. When the named model IS found this
// helper never runs, so found-model selection stays byte-identical.
//
// 260919 model-missing UX: the degrade candidate NEVER lands on an
// isOcr/isEmbedding model (observed: deepseek-ocr:latest was the only
// available model and every chat degraded into a vision-model HTTP 400).
// On degrade, `degradedFrom` carries the originally requested name.
function degradeToAvailableModel<
  T extends { name: string; isEnabled: boolean; isAvailable: boolean; isOcr?: boolean; isEmbedding?: boolean },
>(
  models: T[],
  requestedModel: string,
  providerName: string,
): T | undefined {
  const degraded = models.find(
    (m) => m.isEnabled && m.isAvailable && !m.isOcr && !m.isEmbedding,
  );
  if (degraded) {
    logger.info(
      `[provider] Requested model "${requestedModel}" not found on provider "${providerName}" — degrading to available model "${degraded.name}"`,
    );
  }
  return degraded;
}

/**
 * Phase 272 (FIX-02, D-05): deterministic model selection when a resolver tier
 * receives no requested model. Filter to selectable chat models, prefer one
 * flagged `ProviderModel.isDefault`, and otherwise sort a copy with
 * `isDefault` descending then name ascending instead of relying on DB
 * insertion order (`models[0]`).
 */
function selectDefaultModel<
  T extends {
    name: string;
    isEnabled: boolean;
    isAvailable: boolean;
    isImage?: boolean;
    isOcr?: boolean;
    isEmbedding?: boolean;
    isDefault?: boolean;
  },
>(models: T[]): T | undefined {
  const selectable = models.filter(
    (m) => m.isEnabled && m.isAvailable && !m.isImage && !m.isOcr && !m.isEmbedding,
  );
  if (selectable.length === 0) return undefined;
  return [...selectable].sort((a, b) => {
    if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return 0;
  })[0];
}

/**
 * 260919 model-missing UX — strict resolution for USER-FACING chat paths.
 *
 * The user (or the chat record they chose) picked a specific model. If that
 * model is not resolvable, they must be TOLD and asked to pick a new one —
 * the orchestrator must NOT silently substitute a different model.
 *
 * Contract:
 * - Named provider+model found        → ProviderConfig verbatim (no
 *   `degradedFrom`), byte-identical to the lenient resolver for this arm.
 * - Named model missing on its provider → `{ config: null, requestedModel }`
 *   (the caller surfaces "model not available — choose another"). NO silent
 *   substitution, NO cascade to another provider with a different model.
 * - NO explicit selection (params.model / chat.model both absent — the
 *   "let the workspace/default decide" case) → delegate to the lenient
 *   `resolveProviderConfig`, which may degrade with `degradedFrom` set; that
 *   is a config-resolution choice, not a user substitution.
 */
export async function resolveProviderConfigStrict(
  providerId?: string,
  model?: string,
  principalUserId?: string,
): Promise<{ config: ProviderConfig | null; requestedModel?: string }> {
  if (!model) {
    const config = await resolveProviderConfig(providerId, model, principalUserId);
    return { config };
  }
  const config = await resolveProviderConfig(providerId, model, principalUserId);
  if (!config) {
    return { config: null, requestedModel: model };
  }
  if (config.degradedFrom) {
    // The named model was missing everywhere — the lenient resolver degraded.
    // Report as not-found rather than serving the substitute.
    return { config: null, requestedModel: model };
  }
  return { config };
}

/**
 * Phase 258 (PROV-04, D-10) — translate a stored provider type into the
 * concrete handler type.
 *
 * A `generic` row carries its real protocol in `endpointType`; every switch in
 * this service (and in the streaming parsers) is keyed on the concrete types.
 * Normalizing here means `generic` never reaches a `ProviderConfig`, so
 * `ProviderConfig["type"]` keeps its closed union and no cast can smuggle an
 * unhandled value past the compiler into a runtime "Unsupported LLM provider".
 *
 * The return type is `Exclude<ProviderType, "generic">` — structurally the same
 * union as `ProviderConfig["type"]`, but also covering `ollama`, `openrouter`,
 * `xiaomi` and `minimax`, which `isOllamaCloud` and `refreshModels` compare
 * against. A three-value `EndpointType` return would make those comparisons
 * impossible (TS2367).
 */
export function effectiveProviderType(
  type: string,
  endpointType: string | null | undefined,
): Exclude<ProviderType, "generic"> {
  if (type !== "generic") return type as Exclude<ProviderType, "generic">;
  if (endpointType === "openai" || endpointType === "anthropic" || endpointType === "gemini") {
    return endpointType;
  }
  throw new Error(
    "Provider of type generic has no endpoint type — edit it and choose OpenAI, Anthropic or Gemini",
  );
}

export async function resolveProviderConfig(
  providerId?: string,
  model?: string,
  principalUserId?: string,
): Promise<ProviderConfig | null> {
  // 1. Try explicit provider
  if (providerId) {
    const provider = await prisma.provider.findUnique({
      where: { id: providerId },
      include: { models: true },
    });
    if (provider && provider.isEnabled && provider.kind !== "image") {
      // Phase 263 (IMG-01, T-263-17): an image provider can never serve a
      // chat request — not even when a caller asks for it by id.
      // Phase 258 (D-10): a generic row is dispatched on its endpointType.
      const effectiveType = effectiveProviderType(provider.type, provider.endpointType);
      // Phase 209 (COSTS-01, D-06) + quick 261116-oxn: key resolution =
      // user key > sponsor key > org key > null. The resolver walks the
      // principal's own row, then the active sponsor's row for the SAME
      // provider. The principal is the ACTING person (widget and connector
      // callers pass none). User keys ADD capability (zero behavior change
      // without one); a strict BYOK admin clears the provider-level key.
      // Decrypt per call.
      const userKey = principalUserId ? await resolveUserProviderKey(principalUserId, provider.id) : null;
      const apiKey = userKey ?? (provider.apiKey ? decrypt(provider.apiKey) : null);
      // 260917-mz6: named model missing on this provider → degrade to the
      // provider's first available model (logged) instead of falling through
      // with a dead model name. Byte-identical when the model IS found.
      // 260919: the degraded config carries `degradedFrom` so the strict
      // resolver can reject it for user-facing chats.
      // Only an enabled+available model counts as a hit (tiers 1b/2/3 filter
      // the same way); a disabled or stale model degrades instead of being
      // dispatched.
      const foundModel = model
        ? provider.models.find((m) => m.name === model && !m.isImage && m.isEnabled && m.isAvailable)
        : undefined;
      const resolvedModel = foundModel ??
        (model
          ? degradeToAvailableModel(provider.models.filter((m) => !m.isImage), model, provider.name)
          : selectDefaultModel(provider.models));
      if (resolvedModel) {
        const isOllamaCloud = effectiveType === "ollama" && !!apiKey;
        const presetNativeTools = findPresetNativeToolsReliable(effectiveType, provider.baseUrl);
        const nativeToolsReliable = deriveCapabilities(
          resolvedModel.name,
          effectiveType,
          isOllamaCloud,
          presetNativeTools,
        ).includes("nativeTools");
        return {
          // Phase 203 (MCC-02): the resolved provider id — the usage-write
          // cost seam keys pricing on it (spec §2.3 assumed this field).
          providerId: provider.id,
          type: effectiveType,
          baseUrl: effectiveType === "ollama" ? resolveOllamaEndpoint(provider.baseUrl, resolvedModel.isLocal) : provider.baseUrl,
          apiKey,
          model: resolvedModel.name,
          displayName: resolvedModel.displayName || null,
          temperature: resolvedModel.temperature ?? 0.7,
          maxTokens: clampMaxTokens(resolvedModel.maxTokens),
          isLocal: resolvedModel.isLocal ?? true,
          nativeToolsReliable,
          ...(foundModel ? {} : { degradedFrom: model }),
        };
      }
    }
  }

  // 1b. Phase 272 (WR-06): an unpinned model (`providerId` absent, `model`
  // present) is resolved by exact name across every enabled text provider
  // before any provider-level degrade. Otherwise a workspace default with
  // only `model` would degrade on the default provider without ever
  // consulting the provider that actually owns that model. Deterministic
  // tie-break mirrors the any-provider tier.
  if (!providerId && model) {
    const modelProvider = await prisma.provider.findFirst({
      where: {
        isEnabled: true,
        kind: "text",
        models: {
          some: { name: model, isEnabled: true, isAvailable: true, isImage: false },
        },
      },
      include: { models: { where: { isEnabled: true, isAvailable: true, isImage: false } } },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }, { id: "asc" }],
    });
    if (modelProvider) {
      const foundModel = modelProvider.models.find(
        (m) => m.name === model && !m.isImage && !m.isOcr && !m.isEmbedding,
      );
      if (foundModel) {
        const effectiveType = effectiveProviderType(
          modelProvider.type,
          modelProvider.endpointType,
        );
        const userKey = principalUserId
          ? await resolveUserProviderKey(principalUserId, modelProvider.id)
          : null;
        const apiKey = userKey ?? (modelProvider.apiKey ? decrypt(modelProvider.apiKey) : null);
        const isOllamaCloud = effectiveType === "ollama" && !!apiKey;
        const presetNativeTools = findPresetNativeToolsReliable(
          effectiveType,
          modelProvider.baseUrl,
        );
        const nativeToolsReliable = deriveCapabilities(
          foundModel.name,
          effectiveType,
          isOllamaCloud,
          presetNativeTools,
        ).includes("nativeTools");
        return {
          providerId: modelProvider.id,
          type: effectiveType,
          baseUrl:
            effectiveType === "ollama"
              ? resolveOllamaEndpoint(modelProvider.baseUrl, foundModel.isLocal)
              : modelProvider.baseUrl,
          apiKey,
          model: foundModel.name,
          displayName: foundModel.displayName || null,
          temperature: foundModel.temperature ?? 0.7,
          maxTokens: clampMaxTokens(foundModel.maxTokens),
          isLocal: foundModel.isLocal ?? true,
          nativeToolsReliable,
        };
      }
    }
  }

  // 2. Try default provider
  const defaultProvider = await prisma.provider.findFirst({
    // Phase 263 (IMG-01, T-263-17): the chat default is always a text
    // provider with non-image models.
    where: { isDefault: true, isEnabled: true, kind: "text" },
    include: { models: { where: { isEnabled: true, isAvailable: true, isImage: false } } },
    // Phase 272 (FIX-02, D-05): deterministic provider selection (isDefault is
    // already filtered true — name ascending is the stable tie-break).
    orderBy: { name: "asc" },
  });
  if (defaultProvider) {
    // Phase 258 (D-10): a generic row is dispatched on its endpointType.
    const effectiveType = effectiveProviderType(defaultProvider.type, defaultProvider.endpointType);
    // Phase 209 (COSTS-01, D-06) + quick 261116-oxn: same key resolution as
    // tier 1 — user key > sponsor key > org key — with the acting person as
    // the principal (widget and connector callers pass none).
    const userKey = principalUserId ? await resolveUserProviderKey(principalUserId, defaultProvider.id) : null;
    const apiKey = userKey ?? (defaultProvider.apiKey ? decrypt(defaultProvider.apiKey) : null);
    // 260917-mz6: same degrade arm as the explicit-provider tier above —
    // the default provider may not carry the requested model either.
    // 260919: degraded configs carry `degradedFrom` (strict resolver reads it).
    const foundModel = model ? defaultProvider.models.find((m) => m.name === model) : undefined;
    const resolvedModel = foundModel ??
      (model
        ? degradeToAvailableModel(defaultProvider.models, model, defaultProvider.name)
        : selectDefaultModel(defaultProvider.models));
    if (resolvedModel) {
      const isOllamaCloud = effectiveType === "ollama" && !!apiKey;
      const presetNativeTools = findPresetNativeToolsReliable(effectiveType, defaultProvider.baseUrl);
      const nativeToolsReliable = deriveCapabilities(
        resolvedModel.name,
        effectiveType,
        isOllamaCloud,
        presetNativeTools,
      ).includes("nativeTools");
      return {
        providerId: defaultProvider.id,
        type: effectiveType,
        baseUrl: effectiveType === "ollama" ? resolveOllamaEndpoint(defaultProvider.baseUrl, resolvedModel.isLocal) : defaultProvider.baseUrl,
        apiKey,
        model: resolvedModel.name,
        displayName: resolvedModel.displayName || null,
        temperature: resolvedModel.temperature ?? 0.7,
        maxTokens: clampMaxTokens(resolvedModel.maxTokens),
        isLocal: resolvedModel.isLocal ?? true,
        nativeToolsReliable,
        ...(foundModel ? {} : { degradedFrom: model }),
      };
    }
  }

  // 3. Try any enabled provider
  const anyProvider = await prisma.provider.findFirst({
    // Phase 263 (IMG-01, T-263-17): same chat-only filter as the default arm.
    where: { isEnabled: true, kind: "text" },
    include: { models: { where: { isEnabled: true, isAvailable: true, isImage: false } } },
    // Phase 272 (FIX-02, D-05): deterministic provider tie-break — prefer a
    // flagged default provider, then name ascending, then id ascending.
    orderBy: [{ isDefault: "desc" }, { name: "asc" }, { id: "asc" }],
  });
  if (anyProvider) {
    // Phase 258 (D-10): a generic row is dispatched on its endpointType.
    const effectiveType = effectiveProviderType(anyProvider.type, anyProvider.endpointType);
    // Phase 209 (COSTS-01, D-06) + quick 261116-oxn: same key resolution as
    // tiers 1-2 — user key > sponsor key > org key — with the acting person
    // as the principal (widget and connector callers pass none).
    const userKey = principalUserId ? await resolveUserProviderKey(principalUserId, anyProvider.id) : null;
    const apiKey = userKey ?? (anyProvider.apiKey ? decrypt(anyProvider.apiKey) : null);
    // 260917-mz6: same degrade arm on the any-enabled-provider tier.
    // 260919: degraded configs carry `degradedFrom` (strict resolver reads it).
    const foundModel = model ? anyProvider.models.find((m) => m.name === model) : undefined;
    const resolvedModel = foundModel ??
      (model
        ? degradeToAvailableModel(anyProvider.models, model, anyProvider.name)
        : selectDefaultModel(anyProvider.models));
    if (resolvedModel) {
      const isOllamaCloud = effectiveType === "ollama" && !!apiKey;
      const presetNativeTools = findPresetNativeToolsReliable(effectiveType, anyProvider.baseUrl);
      const nativeToolsReliable = deriveCapabilities(
        resolvedModel.name,
        effectiveType,
        isOllamaCloud,
        presetNativeTools,
      ).includes("nativeTools");
      return {
        // Same resolved-provider id tiers 1/1b/2 carry: the usage-write cost
        // seam keys pricing on it (without it every cost resolves null).
        providerId: anyProvider.id,
        type: effectiveType,
        baseUrl: effectiveType === "ollama" ? resolveOllamaEndpoint(anyProvider.baseUrl, resolvedModel.isLocal) : anyProvider.baseUrl,
        apiKey,
        model: resolvedModel.name,
        displayName: resolvedModel.displayName || null,
        temperature: resolvedModel.temperature ?? 0.7,
        maxTokens: clampMaxTokens(resolvedModel.maxTokens),
        isLocal: resolvedModel.isLocal ?? true,
        nativeToolsReliable,
        ...(foundModel ? {} : { degradedFrom: model }),
      };
    }
  }

  // 4. No providers in DB — return null (caller falls back to env vars)
  return null;
}

// ============================================================================
// callNonStreamingLLM — multi-provider non-streaming LLM call utility
// ============================================================================

interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface NonStreamingResult {
  content: string;
  tokensUsed: number;
}

type NonStreamingLedgerCtx = {
  pipeline?: string;
  chatId?: string;
  userId?: string;
  providerId?: string;
  documentId?: string;
  isCloudModel?: boolean;
};

/**
 * Phase 280 (DLP-01, D-06, WR-03): numeric HTTP status from a thrown axios
 * error when the provider answered with one; undefined for timeout or
 * network failures that never received a response.
 */
function axiosErrorStatus(err: unknown): number | undefined {
  const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status;
  return typeof status === "number" ? status : undefined;
}

/**
 * One ledger row for a non-Ollama non-streaming call — success or dispatch
 * failure. `isCloudModel` is forwarded only when the caller supplied it, so
 * chat and other pipelines keep URL-based classification (D-06/D-12).
 */
function recordNonStreamingCall(params: {
  url: string;
  ledgerCtx?: NonStreamingLedgerCtx;
  model: string;
  statusCode: number | undefined;
  bytes: number;
  payload: string;
}): void {
  void recordProviderCall({
    destinationUrl: params.url,
    ctx: params.ledgerCtx,
    model: params.model,
    statusCode: params.statusCode,
    bytes: params.bytes,
    payload: params.payload,
    ...(params.ledgerCtx?.isCloudModel !== undefined
      ? { isCloudModel: params.ledgerCtx.isCloudModel }
      : {}),
  });
}

export async function callNonStreamingLLM(
  providerConfig: ProviderConfig,
  messages: LLMMessage[],
  timeoutMs?: number,
  // Phase 221 (D-04/D-06): the ledger ctx — ollama arm: threads into
  // getOllamaClient's method-wrapper (THE one row); NON-ollama arms: the
  // axios calls are recorded HERE (one row per call, masked + capped).
  // Phase 280 (DLP-01, D-06): documentId attributes per-document NER calls and
  // isCloudModel carries the D-03 NER classification; absent for other pipelines
  // so URL-based classification stays unchanged (Pitfall 3).
  ledgerCtx?: NonStreamingLedgerCtx,
): Promise<NonStreamingResult> {
  const timeout = timeoutMs ?? (await getLlmTimeout());

  switch (providerConfig.type) {
    // ── Ollama ──────────────────────────────────────────────────
    case "ollama": {
      const baseUrl = resolveOllamaUrl(providerConfig.baseUrl);
      // 92-02: ollama-js via the shared factory (D-02). NO apiKey is passed —
      // the pre-migration code sent no Authorization header on this path
      // (parity, plan prohibition).
      // Phase 221: ctx threads → the client-method wrapper row carries the
      // pipeline/chat provenance (no dispatch-level row here — P3).
      const client = getOllamaClient(baseUrl, { timeoutMs: timeout }, ledgerCtx);
      const response = await client.chat({
        model: providerConfig.model,
        messages,
        stream: false,
        keep_alive: getEnv().OLLAMA_KEEP_ALIVE,
      });
      const content: string = response.message?.content || "";
      const tokensUsed: number =
        (response.prompt_eval_count || 0) +
        (response.eval_count || 0);
      return { content, tokensUsed };
    }

    // ── OpenAI / OpenRouter ─────────────────────────────────────
    case "openai":
    case "openrouter": {
      // Phase 258 (PROV-05, D-04): buildProviderUrl applies the one version
      // rule — a base ending in /v1 (llmster) or /api/paas/v4 (Z.AI) gets the
      // endpoint appended once, never `<root>/v1/v1/chat/completions`.
      const url = buildProviderUrl(
        providerConfig.type === "openrouter"
          ? providerConfig.baseUrl || "https://openrouter.ai/api"
          : providerConfig.baseUrl,
        "openai",
        "/chat/completions",
      );
      // Phase 218 (D-04): conditional Bearer — keyless local OpenAI-compat
      // records (llmster) send NO Authorization header; today this arm
      // interpolated `Bearer undefined` (RESEARCH §3/R4 — P1). Keyed calls
      // stay byte-identical.
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(providerConfig.apiKey ? { Authorization: `Bearer ${providerConfig.apiKey}` } : {}),
      };
      // Phase 280 (DLP-01, D-06, WR-03): payload/bytes are computed BEFORE the
      // dispatch so a failed or timed-out call (chunk text may already have left
      // the process) still records exactly one ledger row.
      const payload = JSON.stringify(messages);
      const bytes = Buffer.byteLength(payload, "utf8");
      let response: AxiosResponse;
      try {
        response = await axios.post(
          url,
          {
            model: providerConfig.model,
            messages,
            max_tokens: providerConfig.maxTokens,
          },
          { headers, timeout },
        );
      } catch (err) {
        recordNonStreamingCall({
          url,
          ledgerCtx,
          model: providerConfig.model,
          statusCode: axiosErrorStatus(err),
          bytes,
          payload,
        });
        throw err;
      }
      // Phase 221 (D-03): one ledger row for the non-streaming OpenAI-compat
      // call (masked + capped by the service; destination-local URLs classify
      // LOCAL — llmster/llama.cpp style OpenAI-compatible records). Phase 258:
      // the ledger records the SAME url the request used.
      recordNonStreamingCall({
        url,
        ledgerCtx,
        model: providerConfig.model,
        statusCode: response.status,
        bytes,
        payload,
      });
      const content: string =
        response.data.choices?.[0]?.message?.content || "";
      const tokensUsed: number = response.data.usage?.total_tokens || 0;
      return { content, tokensUsed };
    }

    // ── Anthropic ───────────────────────────────────────────────
    case "anthropic": {
      const systemMessage = messages.find((m) => m.role === "system")?.content;
      const nonSystemMessages = messages.filter((m) => m.role !== "system");
      // Phase 258 (PROV-05, D-04): one URL for the request and the ledger.
      const url = buildProviderUrl(providerConfig.baseUrl, "anthropic", "/messages");
      // Phase 280 (DLP-01, D-06, WR-03): payload/bytes before dispatch so a
      // failed or timed-out call still writes its one ledger row.
      const payload = JSON.stringify(messages);
      const bytes = Buffer.byteLength(payload, "utf8");
      let response: AxiosResponse;
      try {
        response = await axios.post(
          url,
          {
            model: providerConfig.model,
            messages: nonSystemMessages,
            max_tokens: providerConfig.maxTokens || 4096,
            ...(systemMessage && { system: systemMessage }),
          },
          {
            headers: {
              "Content-Type": "application/json",
              "x-api-key": providerConfig.apiKey,
              "anthropic-version": "2023-06-01",
            },
            timeout,
          },
        );
      } catch (err) {
        recordNonStreamingCall({
          url,
          ledgerCtx,
          model: providerConfig.model,
          statusCode: axiosErrorStatus(err),
          bytes,
          payload,
        });
        throw err;
      }
      // Phase 221 (D-03): ledger row for the non-streaming Anthropic call.
      recordNonStreamingCall({
        url,
        ledgerCtx,
        model: providerConfig.model,
        statusCode: response.status,
        bytes,
        payload,
      });
      const content: string = response.data.content?.[0]?.text || "";
      const tokensUsed: number =
        (response.data.usage?.input_tokens || 0) +
        (response.data.usage?.output_tokens || 0);
      return { content, tokensUsed };
    }

    // ── Gemini (Google native Generative Language API) ───────────────────────
    case "gemini": {
      const body = buildGeminiRequestBody(messages, providerConfig);
      // Phase 258 (PROV-05, D-04): the helper keeps a base ending in /v1beta
      // from becoming /v1beta/v1beta.
      const url = buildProviderUrl(
        providerConfig.baseUrl,
        "gemini",
        `/models/${providerConfig.model}:generateContent`,
      );
      // Phase 280 (DLP-01, D-06, WR-03): payload/bytes before dispatch so a
      // failed or timed-out call still writes its one ledger row.
      const payload = JSON.stringify(messages);
      const bytes = Buffer.byteLength(payload, "utf8");
      let response: AxiosResponse;
      try {
        response = await axios.post(
          url,
          body,
          {
            headers: {
              "x-goog-api-key": providerConfig.apiKey,
              "Content-Type": "application/json",
            },
            timeout,
          },
        );
      } catch (err) {
        recordNonStreamingCall({
          url,
          ledgerCtx,
          model: providerConfig.model,
          statusCode: axiosErrorStatus(err),
          bytes,
          payload,
        });
        throw err;
      }
      // Phase 280 (DLP-01, D-06): one ledger row for the non-streaming Gemini
      // call — the arm was previously unrecorded. Same URL the request used.
      recordNonStreamingCall({
        url,
        ledgerCtx,
        model: providerConfig.model,
        statusCode: response.status,
        bytes,
        payload,
      });
      const content: string = extractGeminiText(response.data);
      const usage = response.data?.usageMetadata || {};
      const tokensUsed: number =
        (usage.promptTokenCount || 0) + (usage.candidatesTokenCount || 0);
      return { content, tokensUsed };
    }

    // ── Native types (handler pending — fail fast, no silent OpenAI fallthrough) ──
    case "xiaomi":
    case "minimax":
      throw new Error(
        `Native handler for ${providerConfig.type} not yet implemented — install the OpenAI-compatible variant or wait for the handler follow-up task`,
      );

    default:
      throw new Error(`Unsupported provider type: ${(providerConfig as unknown as Record<string, unknown>).type}`);
  }
}

// ============================================================================
// Native-type guard for the non-streaming path. Gemini's native handlers
// shipped (quick 260723-uzf, and the plan runner joined them on 2026-11-29);
// xiaomi and minimax remain pending and fail with a clear, actionable error
// instead of silently falling through to the OpenAI handler.
// ============================================================================

/**
 * Returns true when `type` is a declared native type whose runtime handler
 * is not yet implemented. Gemini's native handlers shipped (quick 260723-uzf);
 * xiaomi and minimax remain pending.
 */
export function isNativeHandlerPending(type: string): boolean {
  return type === "xiaomi" || type === "minimax";
}

// The Gemini request helpers live in the dependency-light `geminiRequest`
// module (todo 2026-11-29 — 258 WR-05) and are RE-EXPORTED here so existing
// consumers/tests keep their import path unchanged.
export { buildGeminiRequestBody, extractGeminiText } from "./geminiRequest";

// NOTE (Phase 180 dead-code sweep): the NATIVE_HANDLER_PENDING_MESSAGE
// template string was REMOVED — its only consumer (routes/providerPresets.ts)
// renders its own inline message and never imported the constant.
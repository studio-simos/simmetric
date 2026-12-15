// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";
import { IMAGE_ENGINES } from "../constants/image";

/**
 * Phase 258 (PROV-04, D-08): the effective protocol of a `generic` provider.
 * The vocabulary is closed at three values — the server dispatches on it, so
 * anything else is a contract violation, not a new handler.
 */
export const endpointTypeSchema = z.enum(["openai", "anthropic", "gemini"]);
export type EndpointType = z.infer<typeof endpointTypeSchema>;

export const providerTypeSchema = z.enum([
  "ollama",
  "openai",
  "anthropic",
  "openrouter",
  // Native types — declared so Provider records of these types can be stored.
  // Runtime handlers (discover/stream/non-stream) are being added incrementally;
  // until they ship, refreshModels / streamLLM / callNonStreamingLLM throw an
  // explicit "Native handler not yet implemented" error rather than silently
  // falling through to the OpenAI handler.
  "gemini",
  "xiaomi",
  "minimax",
  // Phase 258 (PROV-04, D-08): an arbitrary OpenAI/Anthropic/Gemini-compatible
  // endpoint. The concrete protocol lives in `endpointType`; dispatch normalizes
  // generic → endpointType before any handler switch, so `generic` itself never
  // reaches `ProviderConfig`.
  "generic",
]);
export type ProviderType = z.infer<typeof providerTypeSchema>;

/**
 * Phase 263 (IMG-01, D-03/D-04): the provider domain discriminator. `type`
 * stays the CHAT protocol discriminator and is never overloaded; an image
 * provider carries its engine in `imageEngine` (the closed `IMAGE_ENGINES`
 * vocabulary) and may be `type: "generic"` with NO `endpointType` — it has no
 * chat protocol to dispatch to.
 */
const providerKindSchema = z.enum(["text", "image"]);
type ProviderKind = z.infer<typeof providerKindSchema>;

const imageEngineSchema = z.enum(IMAGE_ENGINES);

/**
 * Providers are called over HTTP(S) only. `z.string().url()` on its own accepts
 * any scheme (`ftp:`, `file:`, `javascript:`), and the provider service hands
 * `baseUrl` straight to an outbound HTTP client. This is a scheme allowlist,
 * NOT a host policy: the host stays operator-trusted (see the `baseUrl` note
 * below), because an air-gapped deployment legitimately targets a LAN server.
 */
const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value);

export const createProviderSchema = z
  .object({
    name: z.string().min(1, "Name is required").max(100),
    type: providerTypeSchema,
    // Phase 263 (IMG-01, D-03/D-04): domain discriminator, default "text".
    // An image provider carries its engine here and is exempt from the
    // generic-endpointType rule below (there is no chat protocol to pick).
    kind: providerKindSchema.optional().default("text"),
    imageEngine: imageEngineSchema.nullable().optional(),
    // Phase 258 (PROV-04, D-08): required when `type` is `generic`, ignored
    // otherwise. The protocol is an enum so the dispatch cannot see an
    // unknown handler name.
    endpointType: endpointTypeSchema.optional(),
    // `baseUrl` is operator-trusted BY DESIGN — no SSRF guard runs on provider
    // endpoints. Providers are created and updated only by an admin
    // (`provider:write`), and an air-gapped deployment legitimately points one
    // at a LAN model server (host-native Ollama, `http://llmster:1234/v1`, a
    // bridge-network address); a host policy here would break that supported
    // topology. The trust boundary is deliberate, not an oversight — see
    // `.planning/codebase/CONCERNS.md`.
    //
    // KNOWN CONSEQUENCE, which the paragraph above does NOT cover: an actor who
    // holds `provider:write` but cannot read the stored key can retarget an
    // existing provider at a host they control and receive the credential on
    // the next outbound call — write access to the endpoint becomes read access
    // to a secret. That is a different capability from "the admin can set their
    // own key". The mitigation (require the key to be re-entered when `baseUrl`
    // changes, and/or a separate rotate-endpoint permission) is recorded as an
    // open item in CONCERNS; it is not enforced here because it is a product
    // decision, not a schema one.
    baseUrl: z
      .string()
      .url("Invalid URL")
      .min(1, "Base URL is required")
      .refine(isHttpUrl, "Base URL must use http or https"),
    apiKey: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    // Phase 263 (IMG-01, D-04): an image provider is defined by its engine —
    // without one, discovery and generation have nothing to dispatch to.
    if (value.kind === "image" && !value.imageEngine) {
      ctx.addIssue({
        code: "custom",
        path: ["imageEngine"],
        message: "Image engine is required for an image provider",
      });
    }
    // Phase 258 (PROV-04, D-08): a generic TEXT provider without a concrete
    // protocol has no handler to dispatch to. Surface the issue on the field
    // the form renders, not on the whole object. Phase 263: an image provider
    // is exempt — it is generic only in the sense that it has no chat
    // protocol; `imageEngine` is its dispatch key.
    if (value.kind !== "image" && value.type === "generic" && !value.endpointType) {
      ctx.addIssue({
        code: "custom",
        path: ["endpointType"],
        message: "Endpoint type is required for a generic provider",
      });
    }
  });
type CreateProviderInput = z.infer<typeof createProviderSchema>;

export const updateProviderSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  // Phase 258 (PROV-04, D-09): the type is editable only while the provider
  // has no models (the route answers 409 otherwise). The pair is validated on
  // the RESULTING state in the route — the schema cannot see the stored
  // endpointType, so it only enforces the vocabulary here.
  type: providerTypeSchema.optional(),
  endpointType: endpointTypeSchema.nullable().optional(),
  // Phase 263 (IMG-01): no default here — the route validates the RESULTING
  // state (a kind change requires an engine; a text provider clears it).
  kind: providerKindSchema.optional(),
  imageEngine: imageEngineSchema.nullable().optional(),
  // Admin-trusted by design, including the endpoint-retargeting consequence —
  // see the note on createProviderSchema.baseUrl.
  baseUrl: z
    .string()
    .url()
    .refine(isHttpUrl, "Base URL must use http or https")
    .optional(),
  apiKey: z.string().optional(),
  isEnabled: z.boolean().optional(),
});
type UpdateProviderInput = z.infer<typeof updateProviderSchema>;

/**
 * Phase 258 (PROV-07, D-06) — the dry-run probe body.
 *
 * The admin supplies the protocol, the base URL and the key they just typed;
 * the server runs discovery only and writes nothing. `apiKey` is REQUIRED here
 * (unlike createProviderSchema, where a keyless LAN server is legitimate): a
 * probe without a key cannot demonstrate an authenticated endpoint, which is
 * exactly what the button promises.
 */
export const probeProviderSchema = z.object({
  endpointType: endpointTypeSchema,
  baseUrl: z
    .string()
    .url()
    .refine(isHttpUrl, "Base URL must use http or https"),
  apiKey: z.string().min(1),
});

/**
 * Upper bound for a model's stored `maxTokens`. It is a per-request output cap,
 * not a context window, so 1M is already far beyond any real model; the bound
 * exists so an operator (or a copied payload) cannot persist an absurd value
 * that every chat request would then forward to the provider.
 */
export const PROVIDER_MODEL_MAX_TOKENS_LIMIT = 1_000_000;

export const updateProviderModelSchema = z.object({
  displayName: z.string().max(100).nullable().optional(),
  isEnabled: z.boolean().optional(),
  isEmbedding: z.boolean().optional(),
  isOcr: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z
    .number()
    .int()
    .min(1)
    .max(PROVIDER_MODEL_MAX_TOKENS_LIMIT)
    .optional(),
});
type UpdateProviderModelInput = z.infer<typeof updateProviderModelSchema>;

const chatModelOverrideSchema = z.object({
  providerId: z.string().uuid().optional(),
  model: z.string().optional(),
});
type ChatModelOverride = z.infer<typeof chatModelOverrideSchema>;


// Phase 203 (MCC-01/02, D1/D3): per-model pricing + cost contracts.
// inputCostPerToken/outputCostPerToken are PER-TOKEN Decimal values in the
// DB; the UI inputs per-1M-token and converts client-side (perToken =
// perMillion / 1_000_000). Nonnegative + finite (Edge E2 — no NaN/Infinity
// in money columns). currency: ISO 4217 subset per spec §2.7.
export const updateModelPricingSchema = z.object({
  inputCostPerToken: z.number().nonnegative().finite().optional(),
  outputCostPerToken: z.number().nonnegative().finite().optional(),
  // Phase 263 (IMG-01, D-03): per-image price. Optional so a token-only edit
  // never touches it; nonnegative + finite like the token rates.
  pricePerImage: z.number().nonnegative().finite().optional(),
  currency: z.enum(["USD", "EUR", "GBP", "JPY", "CNY", "INR"]).optional(),
});
/** @latentByDesign — paired inferred type of updateModelPricingSchema (the
 * server consumes the SCHEMA inline; the type is the deferred-UI contract,
 * see costSchema). */
export type UpdateModelPricingInput = z.infer<typeof updateModelPricingSchema>;

/** @latentByDesign — Phase 203 reset contract; the server reset route
 * validates inline today, the deferred UI (ModelPricingDialog reset button)
 * is the named consumer. */
export const resetModelPricingSchema = z.object({}).strict();

/** @latentByDesign — Phase 203 shipped the shared cost contract ahead of the
 * UI wiring: the server (providers.ts PUT/GET/RESET + routes/chatCost.ts)
 * validates and builds these shapes inline today; the deferred 203-04/03 UI
 * (Costi tab + chat badge + pricing dialog) is the named consumer
 * (TODO/MODEL_COST_CONTROL_SPEC.md §2.7). */
export const costSchema = z.object({
  promptCost: z.number().nullable(),
  completionCost: z.number().nullable(),
  totalCost: z.number().nullable(),
  currency: z.string().nullable(),
});
/** @latentByDesign — paired inferred type of costSchema. */
export type CostBreakdown = z.infer<typeof costSchema>;

/** @latentByDesign — see costSchema (Phase 203 deferred UI consumer). */
export const chatCostResponseSchema = z.object({
  costs: z.array(costSchema.partial({ currency: true }).extend({ currency: z.string().nullable() })),
  totalByCurrency: z.record(z.string(), z.number()),
  billedByCurrency: z.record(z.string(), z.number()),
  breakdown: z.array(z.object({
    messageId: z.string(),
    promptCost: z.number().nullable(),
    completionCost: z.number().nullable(),
    totalCost: z.number().nullable(),
    currency: z.string().nullable(),
  })),
});
/** @latentByDesign — paired inferred type of chatCostResponseSchema. */
export type ChatCostResponse = z.infer<typeof chatCostResponseSchema>;

/** @latentByDesign — see costSchema (Phase 203 deferred UI consumer). */
export const todayCostResponseSchema = z.object({
  totalByCurrency: z.record(z.string(), z.number()),
});
/** @latentByDesign — paired inferred type of todayCostResponseSchema. */
export type TodayCostResponse = z.infer<typeof todayCostResponseSchema>;

// Provider preset catalog — param + install body validation.
export const providerPresetIdParamSchema = z.object({
  presetId: z.string().uuid("Invalid preset ID"),
});
type ProviderPresetIdParam = z.infer<typeof providerPresetIdParamSchema>;

export const installProviderPresetSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  apiKey: z.string().optional(),
});
type InstallProviderPresetInput = z.infer<typeof installProviderPresetSchema>;
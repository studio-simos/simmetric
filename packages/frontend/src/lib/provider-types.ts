// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** Provider vocabulary shared by the normalizer, the hooks and the panel. */

// Subpath, never the barrel: the browser-barrel guard forbids a client value
// import from `@simmetric-chat/shared` (research Pattern 3 / Pitfall 2).
import { endpointTypeSchema, type EndpointType } from "@simmetric-chat/shared/schemas/provider.schema";
// Phase 264 (D-20): the image vocabulary lives once in shared — a text/image
// provider must not re-declare its own three engines.
import { IMAGE_ENGINES, type ImageEngine } from "@simmetric-chat/shared/constants/image";

export { IMAGE_ENGINES, type ImageEngine };

/**
 * Phase 263 (IMG-01, D-03) / Phase 264 (D-20): the provider domain
 * discriminator. `type` stays the CHAT protocol; an image provider carries its
 * engine in `imageEngine` and may be `generic` with no `endpointType`.
 */
export type ProviderKind = "text" | "image";

/**
 * The seven types the existing dialog may create. `generic` is deliberately
 * absent: it needs an `endpointType` and has its own dedicated dialog (D-01),
 * so offering it here would produce a 400 from `POST /api/providers`.
 */
export const ADVANCED_PROVIDER_TYPES = [
  "ollama",
  "openai",
  "anthropic",
  "openrouter",
  "gemini",
  "xiaomi",
  "minimax",
] as const;

/** The full wire vocabulary, including the generic type. One list only. */
export const PROVIDER_TYPES = [...ADVANCED_PROVIDER_TYPES, "generic"] as const;

export type ProviderType = (typeof PROVIDER_TYPES)[number];

/**
 * The endpoint protocol of a `generic` provider. The vocabulary lives once in
 * the shared schema (Phase 258, D-08): the client derives the array instead of
 * re-declaring the three values.
 */
export const ENDPOINT_TYPES = endpointTypeSchema.options;

export type { EndpointType };

/**
 * A provider whose `type` the client does not recognize is shown, not dropped:
 * hiding it would make an existing provider invisible to whoever configured it.
 */
export type ProviderTypeOrUnknown = ProviderType | "UNKNOWN";

export interface ProviderModelSummary {
  id: string;
  name: string;
  displayName: string | null;
  isEnabled: boolean;
  isAvailable: boolean;
  isOcr: boolean;
  isEmbedding: boolean;
  isDefault: boolean;
  /** Generation defaults of the model row (null = not set). */
  temperature: number | null;
  maxTokens: number | null;
  /** Local weights (Ollama) vs a hosted model; drives the Local/Cloud badge. */
  isLocal: boolean;
  /**
   * Prisma `Decimal?` — the list payload serializes it as a string, so the
   * normalizer accepts both shapes and this layer always sees a number.
   */
  inputCostPerToken: number | null;
  outputCostPerToken: number | null;
  currency: string | null;
  lastCostUpdated: string | null;
}

export interface ProviderView {
  id: string;
  name: string;
  type: ProviderTypeOrUnknown;
  /** The protocol of a `generic` provider; null for every concrete type. */
  endpointType?: EndpointType | null;
  /** Phase 264 (D-20): text vs image provider; absent on the wire means text. */
  kind?: ProviderKind;
  /** Phase 263 (D-03/D-04): the image engine; null unless `kind` is `image`. */
  imageEngine?: ImageEngine | null;
  baseUrl: string;
  /** Masked by the server (`abcd****wxyz`); never the real key. */
  apiKey: string | null;
  isEnabled: boolean;
  isDefault: boolean;
  lastError: string | null;
  lastSyncAt: string | null;
  models: ProviderModelSummary[];
}

export interface ProviderInput {
  name: string;
  type: ProviderType;
  /** Required by the server when `type` is `generic`; ignored otherwise. */
  endpointType?: EndpointType;
  /** Omitted for a text provider so its payload stays byte-identical (D-20). */
  kind?: ProviderKind;
  /** Only an image provider carries one; the server clears it otherwise. */
  imageEngine?: ImageEngine | null;
  baseUrl: string;
  apiKey?: string;
}

export interface ProviderUpdate {
  name?: string;
  /** Editable only while the provider has no models (D-09, 409 otherwise). */
  type?: ProviderType;
  /** `null` clears the protocol when leaving `generic`. */
  endpointType?: EndpointType | null;
  /** Sent only when the kind actually changed; a text switch clears the engine. */
  kind?: ProviderKind;
  imageEngine?: ImageEngine | null;
  baseUrl?: string;
  apiKey?: string;
  isEnabled?: boolean;
}

/** Body of the dry-run probe (`POST /api/providers/probe`). */
export interface ProbeProviderInput {
  endpointType: EndpointType;
  baseUrl: string;
  apiKey: string;
}

/** Dry-run probe outcome: discovery only, the key never comes back. */
export interface ProbeProviderResult {
  ok: boolean;
  models?: string[];
  error?: string;
}

/** Only the fields this layer writes; the rest of the model contract is future work. */
export interface ModelPatch {
  displayName?: string | null;
  isEnabled?: boolean;
  isEmbedding?: boolean;
  isOcr?: boolean;
  /**
   * `updateProviderModelSchema` makes both optional but NOT nullable: an
   * empty field is omitted, and null must never travel on the wire.
   */
  temperature?: number;
  maxTokens?: number;
}

export interface RefreshOutcome {
  refreshed: number;
  models: ProviderModelSummary[];
}

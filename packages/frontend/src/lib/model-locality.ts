// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { AvailableModel } from "./available-models";

/** Where an Ollama model runs: local weights or the Ollama cloud. */
export type ModelLocality = "local" | "cloud";

/**
 * D-01: the server's `isLocal` field is the only source of truth. The model
 * name (`:cloud`), capabilities and any suffix are never inspected here.
 */
export function ollamaLocality(
  model: Pick<AvailableModel, "providerType" | "isLocal">,
): ModelLocality | null {
  if (model.providerType !== "ollama") return null;
  return model.isLocal ? "local" : "cloud";
}

/** Single mapping from locality to the translated badge/suffix key. */
export function modelLocalityI18nKey(
  locality: ModelLocality,
): "chat.model.local" | "chat.model.cloud" {
  return locality === "local" ? "chat.model.local" : "chat.model.cloud";
}

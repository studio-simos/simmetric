// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ModelSelection } from "./available-models";

const STORAGE_KEY = "simmetric.activeModel";

/**
 * The model the user picked in Strumenti → Scegli modello. It is a browser
 * preference, not a server setting: a new chat starts with it, while each
 * existing chat keeps the model it was created with.
 */
export function readActiveModel(): ModelSelection | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const providerId = record["providerId"];
    const model = record["model"];
    if (typeof providerId !== "string" || providerId === "") return null;
    if (typeof model !== "string" || model === "") return null;
    return { providerId, model };
  } catch {
    return null;
  }
}

export function writeActiveModel(selection: ModelSelection | null): void {
  if (typeof window === "undefined") return;
  try {
    if (selection === null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(selection));
  } catch {
    // A browser that refuses storage keeps working: the choice simply does not
    // survive the reload, and the page says nothing it cannot know.
  }
}

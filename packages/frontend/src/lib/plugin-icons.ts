// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01) — the host-side vocabulary for plugin-supplied labels and
 * icons.
 *
 * The manifest never carries HTML, a raw SVG or a component: an entry names a
 * core-known icon id and, at most, a per-locale label map. Both are resolved
 * HERE, in community code, so a chunk cannot inject markup into the host
 * chrome (T-241-03). Consumers fall back with `PLUGIN_ICONS[id] ?? Puzzle`.
 */

import type { FrontendModuleEntry } from "@simmetric-chat/shared";
import { Plug, Puzzle, ScrollText, Shield, Sparkles, type LucideIcon } from "lucide-react";

import { i18n } from "@/i18n";

/** Core-known icon ids → the lucide component the host renders. */
export const PLUGIN_ICONS: Record<string, LucideIcon> = {
  shield: Shield,
  "scroll-text": ScrollText,
  sparkles: Sparkles,
  plug: Plug,
  puzzle: Puzzle,
};

/**
 * The catalogue probe the label resolver needs. Injectable so the precedence
 * is testable without depending on the shipped locale bundles.
 */
export interface PluginLabelSource {
  exists(key: string, locale: string): boolean;
  t(key: string, locale: string): string;
}

const appLabels: PluginLabelSource = {
  exists: (key, locale) => i18n.exists(key, { lng: locale }),
  t: (key, locale) => i18n.t(key, { lng: locale }),
};

/**
 * Resolve an entry's visible label. Locked precedence (UI-SPEC §3/§4):
 *
 *   `labelKey` (only when the core catalogue has it) → `labels[locale]` →
 *   `labels.en` → `id`.
 *
 * `locale` comes from the caller (`i18n.language`); this module never reads
 * `localStorage`. The returned string is plain text — callers render it as
 * React text, never as HTML.
 */
export function resolvePluginLabel(
  entry: FrontendModuleEntry,
  locale: string,
  source: PluginLabelSource = appLabels,
): string {
  if (entry.labelKey !== undefined && source.exists(entry.labelKey, locale)) {
    return source.t(entry.labelKey, locale);
  }
  const localized = entry.labels?.[locale];
  if (localized) return localized;
  if (entry.labels?.["en"]) return entry.labels["en"];
  return entry.id;
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";
import { CHAT_MEMORY_MODES } from "./widget.schema";

/**
 * THE widget block — the resolved flat config the loader embeds into the
 * served HTML and the widget client reads back out of the DOM.
 *
 * Why a schema, and why a PERMISSIVE one:
 *  - The block crosses a trust boundary (third-party pages, arbitrary markup
 *    around it), so its consumer must validate rather than trust `typeof`.
 *  - A block can come from a loader of ANY age: an embed snippet pasted months
 *    ago is served by today's loader, but a block CACHED or replayed elsewhere
 *    may carry only the fields that existed then. Every field is therefore
 *    defaulted AND `.catch`ed: a single weird field degrades to its default
 *    instead of rejecting the whole block (which would silently show the
 *    default widget on somebody else's site — a worse failure than a missing
 *    bot name).
 *
 * The producer side gets the compile-time end of the same contract: the loader
 * annotates its literal with `WidgetBlock`, so dropping a field it used to emit
 * fails the build.
 *
 * NOT here: the server's own wire shape is `widgetConfigResponseSchema` (the
 * pre-resolution row); this is the post-resolution projection. `position` uses
 * the API vocabulary ("bottom-right"/"bottom-left") — the client's own
 * left/right vocabulary is a rendering decision, mapped once by
 * `toWidgetClientPosition`.
 */

const text = (fallback: string) => z.string().default(fallback).catch(fallback);
const nullableText = () => z.string().nullable().default(null).catch(null);
const flag = (fallback: boolean) => z.boolean().default(fallback).catch(fallback);

const WIDGET_BLOCK_POSITIONS = ["bottom-right", "bottom-left"] as const;
type WidgetBlockPosition = (typeof WIDGET_BLOCK_POSITIONS)[number];

export const widgetBlockSchema = z.object({
  widgetId: text(""),
  // Quick 261117-fqz: the server-normalized embedder origin, derived from the
  // browser-set `Referer` on the iframe document request. Null when that
  // request carried no usable referrer ("cannot decide"). The widget client
  // echoes it only to the widget service (X-Widget-Origin) — it is never
  // rendered. The field-level default/catch keeps a stale loader block valid.
  embedOrigin: nullableText(),
  name: text(""),
  primaryColor: text(""),
  botName: text(""),
  logoUrl: nullableText(),
  avatarUrl: nullableText(),
  position: z.enum(WIDGET_BLOCK_POSITIONS).default("bottom-right").catch("bottom-right"),
  locale: text(""),
  welcomeMessage: text(""),
  fallbackMessage: text(""),
  placeholder: text(""),
  piiConsent: text(""),
  leadCapturePrompt: nullableText(),
  // Tri-state, deliberately WITHOUT a default: absent OR null means "not
  // configured" (the client injects its three defaults — the loader passes the
  // resolver's null through), while [] means "the admin disabled the
  // suggestions" and must never resurrect them.
  suggestedQuestions: z.array(z.string()).nullable().optional(),
  autoOpenDelay: z.number().nullable().default(null).catch(null),
  // Raw JSON-encoded string[] — the client's matchUrlPattern parses it itself.
  autoOpenUrlPatterns: nullableText(),
  exitIntentEnabled: flag(false),
  exitIntentCooldownMs: z.number().default(1800000).catch(1800000),
  leadCaptureEnabled: flag(false),
  hostFab: flag(false),
  whiteLabel: flag(false),
  creditsVisible: flag(true),
  leadCaptureTiming: z.enum(["start", "end", "timeout"]).default("end").catch("end"),
  leadCaptureTimeoutSeconds: z.number().nullable().default(null).catch(null),
  // Quick 261116-prz: the client-side chat-memory window. Default days/1 (D-04)
  // when a stale loader emits neither field; the client resolves a null count
  // to 1 for hours/days and forces null for never/session.
  chatMemoryMode: z.enum(CHAT_MEMORY_MODES).default("days").catch("days"),
  chatMemoryValue: z.number().int().nullable().default(null).catch(null),
  privacyUrl: nullableText(),
  contactHtml: nullableText(),
  bookingShowMode: z.enum(["inline", "end", "question"]).default("inline").catch("inline"),
  // Pass-through blobs the client maps field-by-field (no defaults injected —
  // an absent blob is "not configured", not "disabled").
  credits: z.unknown().optional(),
  contactConfig: z.unknown().optional(),
});

export type WidgetBlock = z.infer<typeof widgetBlockSchema>;

/** Validate a block that arrived as unknown JSON. `null` only when the value
 * is not an object at all — field-level damage is absorbed by the schema. */
export function parseWidgetBlock(value: unknown): WidgetBlock | null {
  if (typeof value !== "object" || value === null) return null;
  const parsed = widgetBlockSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The ONE place the API vocabulary becomes the client's: the widget positions
 * its own FAB, so "bottom-left" is the client's "left". */
export function toWidgetClientPosition(position: WidgetBlockPosition): "left" | "right" {
  return position === "bottom-left" ? "left" : "right";
}

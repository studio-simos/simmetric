// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The loader→browser block contract (2026-10-25).
 *
 * The block is embedded into HTML served to third-party pages and read back by
 * the widget client, so the schema is deliberately PERMISSIVE: an old block must
 * keep rendering, and a single damaged field must degrade to its default rather
 * than reject the whole block (which would show the default widget on somebody
 * else's site — a worse failure than a missing bot name).
 */

import { parseWidgetBlock, toWidgetClientPosition, widgetBlockSchema } from "../schemas";

/** A block as today's loader emits it (the happy path). */
const CURRENT_BLOCK = {
  widgetId: "w-1",
  name: "Support",
  primaryColor: "#4c6ef5",
  botName: "AI Assistant",
  logoUrl: null,
  avatarUrl: null,
  position: "bottom-right",
  locale: "it",
  welcomeMessage: "Ciao",
  fallbackMessage: "Non lo so",
  placeholder: "Scrivi…",
  piiConsent: "Accetto",
  leadCapturePrompt: null,
  suggestedQuestions: ["Come funziona?"],
  autoOpenDelay: 5,
  autoOpenUrlPatterns: '["/pricing"]',
  exitIntentEnabled: false,
  exitIntentCooldownMs: 1800000,
  leadCaptureEnabled: false,
  hostFab: true,
  whiteLabel: false,
  creditsVisible: true,
  leadCaptureTiming: "end",
  leadCaptureTimeoutSeconds: null,
  privacyUrl: null,
  contactHtml: null,
  bookingShowMode: "inline",
};

describe("widgetBlockSchema", () => {
  it("accepts the block the loader emits today", () => {
    const parsed = widgetBlockSchema.safeParse(CURRENT_BLOCK);
    expect(parsed.success).toBe(true);
  });

  it("keeps autoOpenUrlPatterns a raw JSON string (Pitfall 7)", () => {
    const block = parseWidgetBlock(CURRENT_BLOCK);
    expect(block?.autoOpenUrlPatterns).toBe('["/pricing"]');
  });

  it("parses a minimal, years-old block and fills every default", () => {
    // The shape a 2024 loader emitted: identity + position only.
    const block = parseWidgetBlock({ widgetId: "old", name: "Old", position: "bottom-left" });
    expect(block).not.toBeNull();
    expect(block).toMatchObject({
      widgetId: "old",
      position: "bottom-left",
      exitIntentCooldownMs: 1800000,
      creditsVisible: true,
      leadCaptureTiming: "end",
      bookingShowMode: "inline",
      welcomeMessage: "",
      autoOpenDelay: null,
      autoOpenUrlPatterns: null,
    });
  });

  it("degrades ONE damaged field instead of rejecting the block", () => {
    const block = parseWidgetBlock({ ...CURRENT_BLOCK, autoOpenDelay: "not-a-number", name: 42 });
    expect(block).not.toBeNull();
    expect(block?.autoOpenDelay).toBeNull();
    expect(block?.name).toBe("");
    // …and the healthy fields survive.
    expect(block?.primaryColor).toBe("#4c6ef5");
    expect(block?.widgetId).toBe("w-1");
  });

  it("keeps the suggestedQuestions tri-state: absent/null = unset, [] = disabled", () => {
    expect(parseWidgetBlock({ ...CURRENT_BLOCK, suggestedQuestions: undefined })?.suggestedQuestions).toBeUndefined();
    expect(parseWidgetBlock({ ...CURRENT_BLOCK, suggestedQuestions: null })?.suggestedQuestions).toBeNull();
    expect(parseWidgetBlock({ ...CURRENT_BLOCK, suggestedQuestions: [] })?.suggestedQuestions).toEqual([]);
    expect(parseWidgetBlock(CURRENT_BLOCK)?.suggestedQuestions).toEqual(["Come funziona?"]);
  });

  it("returns null only when the value is not an object", () => {
    expect(parseWidgetBlock(null)).toBeNull();
    expect(parseWidgetBlock("a string")).toBeNull();
    expect(parseWidgetBlock(42)).toBeNull();
    expect(parseWidgetBlock({})).not.toBeNull();
  });
});

describe("toWidgetClientPosition", () => {
  it("maps the API vocabulary to the client's, in one place", () => {
    expect(toWidgetClientPosition("bottom-right")).toBe("right");
    expect(toWidgetClientPosition("bottom-left")).toBe("left");
  });
});

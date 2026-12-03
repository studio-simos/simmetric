// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

// Phase 127 (D-01): useWidgetConfig reads the JSON config block via textContent
// + JSON.parse — the single read choke point. The pure helper
// parseWidgetConfigBlock is extracted so it can be unit-tested in the node
// environment without rendering the Preact hook (threat model T-65-SC forbids
// new test deps; jest.config.js is testEnvironment node, no jsdom — same
// pattern as useWidgetChat.dedup.test.ts).
import { parseWidgetConfigBlock, DEFAULT_CONFIG, shouldShowLinks, shouldShowContactOptions } from "../widget/hooks/useWidgetConfig";

describe("parseWidgetConfigBlock (D-01 JSON block reader)", () => {
  it("maps a valid block JSON into WidgetConfig — position mapping, locale, resolved texts", () => {
    const block = JSON.stringify({
      widgetId: "widget-1",
      name: "Support Bot",
      primaryColor: "#123456",
      botName: "Support",
      logoUrl: "https://example.com/logo.png",
      avatarUrl: "https://example.com/avatar.png",
      position: "bottom-left",
      locale: "de",
      welcomeMessage: "Hallo!",
      fallbackMessage: "Keine Antwort.",
      placeholder: "Nachricht...",
      piiConsent: "Datenschutz",
      leadCapturePrompt: "Kontakt teilen",
      suggestedQuestions: ["Was ist das?"],
      autoOpenDelay: 5,
      autoOpenUrlPatterns: '["/pricing/*"]',
      exitIntentEnabled: true,
      exitIntentCooldownMs: 60000,
      leadCaptureEnabled: true,
    });

    const config = parseWidgetConfigBlock(block);

    expect(config).not.toBeNull();
    expect(config!.widgetId).toBe("widget-1");
    expect(config!.name).toBe("Support Bot");
    // Pitfall 5: API shape "bottom-left" → client "left"
    expect(config!.position).toBe("left");
    expect(config!.locale).toBe("de");
    expect(config!.welcomeMessage).toBe("Hallo!");
    expect(config!.placeholder).toBe("Nachricht...");
    expect(config!.piiConsent).toBe("Datenschutz");
    expect(config!.leadCapturePrompt).toBe("Kontakt teilen");
    expect(config!.suggestedQuestions).toEqual(["Was ist das?"]);
    expect(config!.exitIntentEnabled).toBe(true);
    expect(config!.leadCaptureEnabled).toBe(true);
  });

  it("maps API position bottom-right → client right", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ position: "bottom-right" }));
    expect(config!.position).toBe("right");
  });

  it("autoOpenUrlPatterns passes through as the raw JSON-encoded string (Pitfall 7)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ autoOpenUrlPatterns: '["/pricing/*"]' }));
    expect(config!.autoOpenUrlPatterns).toBe('["/pricing/*"]');
  });

  it("returns null for null/empty input", () => {
    expect(parseWidgetConfigBlock(null)).toBeNull();
    expect(parseWidgetConfigBlock("")).toBeNull();
    expect(parseWidgetConfigBlock("   ")).toBeNull();
  });

  it("returns null for malformed JSON", () => {
    expect(parseWidgetConfigBlock("{not json")).toBeNull();
    expect(parseWidgetConfigBlock("42")).toBeNull(); // non-object
  });

  it("maps missing optional fields to neutral values — no DEFAULT_CONFIG injection", () => {
    // A block missing most optional fields must NOT leak DEFAULT_CONFIG values
    // (name "AI Assistant", welcomeMessage "Hi! How can I help?", etc.) — the
    // helper is mechanical; DEFAULT_CONFIG is the hook's fallback, not the
    // helper's. WidgetConfig requires strings, so missing strings map to ""
    // (the neutral non-default value) and nullable fields to null.
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w1" }));

    expect(config).not.toBeNull();
    expect(config!.name).toBe("");
    expect(config!.welcomeMessage).toBe("");
    expect(config!.fallbackMessage).toBe("");
    expect(config!.placeholder).toBe("");
    expect(config!.piiConsent).toBe("");
    expect(config!.logoUrl).toBeNull();
    expect(config!.avatarUrl).toBeNull();
    expect(config!.autoOpenUrlPatterns).toBeNull();
    expect(config!.leadCapturePrompt).toBeNull();
    expect(config!.autoOpenDelay).toBeNull();
    // 129-01 carve-out: suggestedQuestions is the DOCUMENTED exception to "no
    // DEFAULT_CONFIG injection" — a null/absent block field maps to the 3
    // client defaults (D-02: "blob stays null → client DEFAULT_CONFIG shows").
    // All OTHER no-injection assertions above stay unchanged.
    expect(config!.suggestedQuestions).toEqual(DEFAULT_CONFIG.suggestedQuestions);
    expect(config!.exitIntentEnabled).toBe(false);
    expect(config!.leadCaptureEnabled).toBe(false);
    // 130-01: whiteLabel/credits are neutral when absent from the block —
    // whiteLabel false, credits null (no DEFAULT_CONFIG leakage).
    expect(config!.whiteLabel).toBe(false);
    expect(config!.credits).toBeNull();
    // No DEFAULT_CONFIG values anywhere
    expect(config!.name).not.toBe("AI Assistant");
    expect(config!.welcomeMessage).not.toBe("Hi! How can I help?");
  });

  it("maps a null/absent suggestedQuestions to the 3 client defaults (129-01 tri-state 'not configured')", () => {
    // QST-01 SC1: a widget with questions "not configured" (blob stays null)
    // must show the 3 client defaults — NOT zero chips. The loader keeps
    // emitting null (loader.ts:521); the client owns defaulting.
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w1", suggestedQuestions: null }));
    expect(config).not.toBeNull();
    expect(config!.suggestedQuestions).toEqual(DEFAULT_CONFIG.suggestedQuestions);
    expect(config!.suggestedQuestions).toEqual([
      "What is this product?",
      "How does it work?",
      "What are the pricing plans?",
    ]);
  });

  it("maps an empty [] suggestedQuestions to [] — admin disabled, defaults never resurrect (129-01)", () => {
    // Phase 125 OQ1 pin: "no questions" sends {} → every locale resolves [] →
    // nothing shows. The client must NOT re-inject the defaults for [].
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w1", suggestedQuestions: [] }));
    expect(config).not.toBeNull();
    expect(config!.suggestedQuestions).toEqual([]);
  });

  it("maps whiteLabel + credits from the block (130-01, D-03)", () => {
    const block = JSON.stringify({
      widgetId: "w1",
      whiteLabel: true,
      credits: { enabled: false, label: "X", url: "https://x.example" },
    });

    const config = parseWidgetConfigBlock(block);

    expect(config).not.toBeNull();
    expect(config!.whiteLabel).toBe(true);
    expect(config!.credits).toEqual({ enabled: false, label: "X", url: "https://x.example" });
  });

  it("maps a non-boolean whiteLabel to false and a malformed credits blob to neutral inner values (130-01 defensive guards)", () => {
    // Per the plan's mapping spec: an object blob maps with per-field typeof
    // guards (enabled false, label "", url "") — only non-object/absent maps
    // to null. whiteLabel is strict-boolean: non-true → false.
    const config = parseWidgetConfigBlock(JSON.stringify({
      widgetId: "w1",
      whiteLabel: "yes",
      credits: { enabled: "no" },
    }));

    expect(config).not.toBeNull();
    expect(config!.whiteLabel).toBe(false);
    expect(config!.credits).toEqual({ enabled: false, label: "", url: "" });
  });
});

// Phase 212 (WIDGET-02, D-02): creditsVisible is the SERVER-DECIDED footer
// predicate (the pre-212 shouldShowCredits client recomputation was removed
// when the flag landed — the truth table now lives server-side in the config
// payload). These pins assert the flag's MAPPING contract: explicit false ->
// hidden; absent (stale/legacy block) -> true (pre-212 community behavior);
// DEFAULT_CONFIG pre-fetch -> true (the footer renders while loading as it
// always did). The server-side truth-table pins live in the server suites.
describe("creditsVisible mapping — Phase 212 (WIDGET-02, D-02)", () => {
  it("explicit creditsVisible: false maps to false (server said hidden)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w", name: "n", creditsVisible: false }));
    expect(config!.creditsVisible).toBe(false);
  });

  it("explicit creditsVisible: true maps to true", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w", name: "n", creditsVisible: true }));
    expect(config!.creditsVisible).toBe(true);
  });

  it("ABSENT field (stale/legacy block) maps to true — pre-212 community always-visible behavior preserved", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w", name: "n" }));
    expect(config!.creditsVisible).toBe(true);
  });

  it("DEFAULT_CONFIG pre-fetch value is true (footer renders while loading, as pre-212)", () => {
    expect(DEFAULT_CONFIG.creditsVisible).toBe(true);
  });
});
// 188-03 (WGTA-03, D-12): the attribution-links predicate mirrors the
// creditsVisible byte-idiom but is single-flag — NO per-widget opt-out, NO
// new Widget field (Phase 130 white_label precedent). Community (whiteLabel
// false) shows the two product attribution links; enterprise white-label
// removes them. Exported from the hook file for the same node-env
// testability rationale as shouldShowCredits.
describe("shouldShowLinks — 2-combination visibility matrix (188-03, D-12)", () => {
  it("(false) → true — Community shows the attribution links", () => {
    expect(shouldShowLinks(false)).toBe(true);
  });

  it("(true) → false — enterprise white-label removes them", () => {
    expect(shouldShowLinks(true)).toBe(false);
  });
});

// ─── 260917-mz6: contact options + lead timing mapping ──────────────

describe("parseWidgetConfigBlock — 260917-mz6 contact/timing fields", () => {
  it("round-trips a valid blob + timing + timeout", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({
      widgetId: "w1",
      contactConfig: { formUrl: "https://example.com/contact", email: "owner@example.com" },
      leadCaptureTiming: "timeout",
      leadCaptureTimeoutSeconds: 45,
    }));

    expect(config).not.toBeNull();
    expect(config!.contactConfig).toEqual({ formUrl: "https://example.com/contact", email: "owner@example.com" });
    expect(config!.leadCaptureTiming).toBe("timeout");
    expect(config!.leadCaptureTimeoutSeconds).toBe(45);
  });

  it("maps an invalid timing to 'end' (enum guard)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({
      widgetId: "w1",
      leadCaptureTiming: "midway",
    }));
    expect(config!.leadCaptureTiming).toBe("end");
  });

  it("maps a non-numeric timeout to null (parseInt-with-NaN-guard idiom)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({
      widgetId: "w1",
      leadCaptureTimeoutSeconds: "abc",
    }));
    expect(config!.leadCaptureTimeoutSeconds).toBeNull();
  });

  it("maps missing fields to neutral values (null / 'end' / null)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w1" }));
    expect(config!.contactConfig).toBeNull();
    expect(config!.leadCaptureTiming).toBe("end");
    expect(config!.leadCaptureTimeoutSeconds).toBeNull();
  });

  it("maps a non-object contactConfig to null (defensive typeof guard)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({
      widgetId: "w1",
      contactConfig: "https://evil.example",
    }));
    expect(config!.contactConfig).toBeNull();
  });

  it("per-field typeof guards: non-string blob fields are dropped, not defaulted", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({
      widgetId: "w1",
      contactConfig: { email: "owner@example.com", formUrl: 42 },
    }));
    expect(config!.contactConfig).toEqual({ email: "owner@example.com" });
  });

  it("DEFAULT_CONFIG carries the neutral fields (contactConfig null, timing 'end', timeout null)", () => {
    expect(DEFAULT_CONFIG.contactConfig).toBeNull();
    expect(DEFAULT_CONFIG.leadCaptureTiming).toBe("end");
    expect(DEFAULT_CONFIG.leadCaptureTimeoutSeconds).toBeNull();
  });
});

// 260917-mz6: the limit-reached contact-card predicate.
describe("shouldShowContactOptions", () => {
  const blob = { formUrl: "https://example.com/contact" } as const;
  const fullBlob = { formUrl: "https://a.example", bookingUrl: "https://b.example", email: "o@e.example", customUrl: "https://c.example", customLabel: "X" } as const;

  it("false when the limit is NOT reached", () => {
    expect(shouldShowContactOptions(false, blob, true, false)).toBe(false);
  });

  it("true at the limit with a configured contactConfig", () => {
    expect(shouldShowContactOptions(true, blob, false, false)).toBe(true);
    expect(shouldShowContactOptions(true, fullBlob, false, false)).toBe(true);
  });

  it("true at the limit via the lead arm (lead capture enabled, not submitted)", () => {
    expect(shouldShowContactOptions(true, null, true, false)).toBe(true);
  });

  it("false at the limit when lead already submitted and no contactConfig", () => {
    expect(shouldShowContactOptions(true, null, true, true)).toBe(false);
  });

  it("false at the limit with nothing configured at all", () => {
    expect(shouldShowContactOptions(true, null, false, false)).toBe(false);
  });

  it("false with an all-empty blob and no lead arm", () => {
    expect(shouldShowContactOptions(true, { formUrl: "", email: "" }, false, false)).toBe(false);
  });

  it("customLabel alone counts as a configured option", () => {
    expect(shouldShowContactOptions(true, { customLabel: "Talk to us" }, false, false)).toBe(true);
  });

  it("warning alone counts as a configured option (WIDGET-03 D-03 — schema accepts a warning-only blob)", () => {
    // The operator may publish just the warning (e.g. "telefono non
    // disponibile 22-7") — the card must mount so the warning is visible.
    expect(shouldShowContactOptions(true, { warning: "Telefono non disponibile 22-7" }, false, false)).toBe(true);
    // Empty warning does NOT configure the card. Whitespace-only DOES — the
    // literal mirror of the schema's hasAny check (`warning !== ""`); the
    // admin form trims before persisting, so it is unreachable in practice,
    // and the widget stays a pure mirror of the schema contract.
    expect(shouldShowContactOptions(true, { warning: "" }, false, false)).toBe(false);
    expect(shouldShowContactOptions(true, { warning: "   " }, false, false)).toBe(true);
  });

  it("warning counts even when every other contact field is empty", () => {
    expect(
      shouldShowContactOptions(true, { formUrl: "", email: "", warning: "Telefono non disponibile 22-7" }, false, false),
    ).toBe(true);
  });
});

// ─── 260917-qoh: privacyUrl mapping ─────────────────────────────────────

describe("parseWidgetConfigBlock — privacyUrl (260917-qoh)", () => {
  it("a present string round-trips into the config", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ privacyUrl: "https://example.com/privacy" }));
    expect(config).not.toBeNull();
    expect(config!.privacyUrl).toBe("https://example.com/privacy");
  });

  it("an absent field maps to null (no DEFAULT_CONFIG injection)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w1" }));
    expect(config).not.toBeNull();
    expect(config!.privacyUrl).toBeNull();
  });

  it("an explicit null maps to null", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ privacyUrl: null }));
    expect(config).not.toBeNull();
    expect(config!.privacyUrl).toBeNull();
  });

  it("a non-string value maps to null (typeof guard)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ privacyUrl: 42 }));
    expect(config).not.toBeNull();
    expect(config!.privacyUrl).toBeNull();
  });

  it("DEFAULT_CONFIG carries the neutral field (null)", () => {
    expect(DEFAULT_CONFIG.privacyUrl).toBeNull();
  });
});

// ─── Quick 261020-v7b (BOOKING-TIMING) ─────────────────────────────────────
describe("parseWidgetConfigBlock — bookingShowMode (261020-v7b)", () => {
  it("maps 'end' and 'question' verbatim", () => {
    expect(parseWidgetConfigBlock(JSON.stringify({ bookingShowMode: "end" }))?.bookingShowMode).toBe("end");
    expect(parseWidgetConfigBlock(JSON.stringify({ bookingShowMode: "question" }))?.bookingShowMode).toBe("question");
  });

  it("maps absent/null/invalid to the 'inline' default (pre-v7b byte-parity)", () => {
    expect(parseWidgetConfigBlock(JSON.stringify({}))?.bookingShowMode).toBe("inline");
    expect(parseWidgetConfigBlock(JSON.stringify({ bookingShowMode: null }))?.bookingShowMode).toBe("inline");
    expect(parseWidgetConfigBlock(JSON.stringify({ bookingShowMode: "always-on-top" } as never))?.bookingShowMode).toBe("inline");
  });
});

// ─── Quick 261116-prz (CHAT-MEMORY) ────────────────────────────────────────
describe("parseWidgetConfigBlock — chat-memory pair (261116-prz)", () => {
  it("maps a configured hours/days pair verbatim and resolves a missing count to 1", () => {
    const hours = parseWidgetConfigBlock(
      JSON.stringify({ chatMemoryMode: "hours", chatMemoryValue: 12 }),
    );
    expect(hours?.chatMemoryMode).toBe("hours");
    expect(hours?.chatMemoryValue).toBe(12);

    const daysNoCount = parseWidgetConfigBlock(JSON.stringify({ chatMemoryMode: "days" }));
    expect(daysNoCount?.chatMemoryMode).toBe("days");
    expect(daysNoCount?.chatMemoryValue).toBe(1);
  });

  it("maps a block with neither field to days/1 and degrades an unknown mode to days", () => {
    const absent = parseWidgetConfigBlock(JSON.stringify({}));
    expect(absent?.chatMemoryMode).toBe("days");
    expect(absent?.chatMemoryValue).toBe(1);

    const unknown = parseWidgetConfigBlock(
      JSON.stringify({ chatMemoryMode: "forever", chatMemoryValue: 9 } as never),
    );
    expect(unknown?.chatMemoryMode).toBe("days");
    // The count is a valid integer, so it survives as days/9 — a corrupt mode
    // can only tighten the window, never widen it to "forever".
    expect(unknown?.chatMemoryValue).toBe(9);

    // never/session force a null count, so the client always holds a coherent pair.
    const session = parseWidgetConfigBlock(
      JSON.stringify({ chatMemoryMode: "session", chatMemoryValue: 5 }),
    );
    expect(session?.chatMemoryMode).toBe("session");
    expect(session?.chatMemoryValue).toBeNull();
  });
});

// ─── Quick 261117-fqz (EMBED-ORIGIN) ───────────────────────────────────────
describe("parseWidgetConfigBlock — embedOrigin (261117-fqz)", () => {
  it("maps a block carrying the server-injected origin verbatim", () => {
    const config = parseWidgetConfigBlock(
      JSON.stringify({ widgetId: "w1", embedOrigin: "https://customer.example" }),
    );
    expect(config!.embedOrigin).toBe("https://customer.example");
  });

  it("maps an absent field to null (stale-loader compatibility)", () => {
    const config = parseWidgetConfigBlock(JSON.stringify({ widgetId: "w1" }));
    expect(config!.embedOrigin).toBeNull();
    expect(DEFAULT_CONFIG.embedOrigin).toBeNull();
  });
});

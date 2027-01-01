// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 260809-uxk Task 1 — ChatPanel/InputBar PII consent deadlock seam test.
 *
 * The widget test environment is node-only (packages/widget/jest.config.js —
 * testEnvironment: "node", no jsdom; T-65-SC forbids new test deps), so Preact
 * components cannot render. Following the welcomeScreen.seam.test.ts idiom:
 * read the source files with fs.readFileSync and assert the structural
 * contract with regex matches.
 *
 * Pins (260809-uxk, D-01):
 * - ChatPanel.tsx contains NO sessionStorage token outside comment lines —
 *   the opaque-origin SecurityError trap is gone (the iframe is sandboxed
 *   without allow-same-origin; ALL persistence goes through the loader
 *   handshake via readStoredValue/writeStoredValue)
 * - ChatPanel imports readStoredValue/writeStoredValue from "../hooks/useWidgetChat"
 * - InputBar.tsx textarea carries `disabled={isStreaming}` ONLY — a disabled
 *   textarea cannot receive focus, which was the deadlock (consent prompt
 *   never shown → hasConsented stays false → input grayed forever). The
 *   `disabled` prop still gates the send button + handleSubmit.
 * - WelcomeScreen receives onQuestionClick={handleSend} (the gated handler) —
 *   the chip bypass is closed: the visitor sees the PIIWarningPrompt before
 *   ANY message is sent, per the design intent.
 */

import * as fs from "fs";
import * as path from "path";

describe("ChatPanel/InputBar consent deadlock seams (260809-uxk)", () => {
  const chatPanelPath = path.resolve(__dirname, "../widget/components/ChatPanel.tsx");
  const inputBarPath = path.resolve(__dirname, "../widget/components/InputBar.tsx");
  const chatPanelSource = fs.readFileSync(chatPanelPath, "utf-8");
  const inputBarSource = fs.readFileSync(inputBarPath, "utf-8");

  it("ChatPanel.tsx contains no sessionStorage token outside comment lines", () => {
    // Strip comment lines (both // line comments and /* */ block comments) so
    // explanatory history may mention the removed API, then assert no token.
    const codeOnly = chatPanelSource
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .join("\n")
      // Remove /* ... */ block comments (single-line only — this file has none spanning lines)
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(codeOnly).not.toContain("sessionStorage");
  });

  it("ChatPanel imports readStoredValue/writeStoredValue from the useWidgetChat hook", () => {
    // The consent + lead state must persist via the loader handshake, never
    // the sandboxed iframe's own storage. The import line must reference both
    // wrappers from the hook module.
    expect(chatPanelSource).toMatch(
      /import \{[^}]*readStoredValue[^}]*writeStoredValue[^}]*\} from "\.\.\/hooks\/useWidgetChat"/,
    );
  });

  it("InputBar.tsx textarea is disabled={isStreaming} ONLY — never consent-disabled (deadlock fix)", () => {
    // The textarea must ALWAYS be focusable so onFocus fires and the PII
    // prompt appears; consent gates the SEND (button + handleSubmit), not the
    // input. The old deadlock form `disabled={isStreaming || disabled}` is
    // pinned as REMOVED.
    expect(inputBarSource).toMatch(/disabled=\{isStreaming\}/);
    expect(inputBarSource).not.toContain("disabled={isStreaming || disabled}");
  });

  it("ChatPanel passes the gated handleSend to WelcomeScreen onQuestionClick (chip bypass closed)", () => {
    // WelcomeScreen's chip click must route through the consent gate — raw
    // sendMessage would let a visitor send before seeing the PII warning.
    // Quick 261020-v7b (BOOKING-TIMING): the chips route the WRAPPING handler
    // (it also arms the booking frame); the consent/PII gate stays inside
    // handleSend — the chip bypass is still closed.
    expect(chatPanelSource).toMatch(/onQuestionClick=\{handleSuggestedQuestion\}/);
    expect(chatPanelSource).toMatch(/const handleSuggestedQuestion = useCallback/);
    expect(chatPanelSource).toMatch(/setBookingArmed\(true\);\n\s+handleSend\(question\);/);
    // The gate must also be wired to InputBar's send path.
    expect(chatPanelSource).toMatch(/onSend=\{handleSend\}/);
  });

  it("ChatPanel gates sends on hasConsentedRef via the handleSend handler", () => {
    // Structural pin: handleSend consults the consent ref and shows the PII
    // prompt instead of sending when consent is missing.
    expect(chatPanelSource).toMatch(/if \(!hasConsentedRef\.current\)/);
    expect(chatPanelSource).toMatch(/setShowPIIPrompt\(true\)/);
    expect(chatPanelSource).toMatch(/void sendMessage\(message\)/);
  });

  it("the PII prompt surfaces at panel OPEN once the consent restore settles (20261015-pii-open)", () => {
    // New behavior: the prompt no longer waits for a textarea focus — it must
    // appear as soon as the panel renders, so the visitor sees the warning
    // BEFORE any interaction. Structural pin: the mount restore marks
    // consentRestored for EVERY read outcome (null read = fresh visitor OR
    // silent parent — both authorize the prompt), and an at-open effect flips
    // showPIIPrompt exactly when the restore settled without consent. The
    // settle-flag ordering matters: a returning visitor (consent "1" stored
    // parent-side) must NEVER see the prompt flash before the restored state
    // hides it — hence the flag, not an unconditional mount show.
    expect(chatPanelSource).toMatch(/setConsentRestored\(true\)/);
    expect(chatPanelSource).toMatch(
      /if \(consentRestored && !hasConsented\) \{\s*setShowPIIPrompt\(true\);\s*\}/,
    );
  });
});

// ── Phase 212 (WIDGET-03 / WIDGET-04) seams ──────────────────────────
//
// The widget jest environment is node-only (no jsdom), so the full-panel
// mount order and the new copy are pinned structurally, following the same
// read-the-source idiom as the consent-deadlock pins above.

describe("Phase 212 contact funnel seams (WIDGET-03 / WIDGET-04)", () => {
  const contactCardPath = path.resolve(__dirname, "../widget/components/ContactOptionsCard.tsx");
  const rateLimitPath = path.resolve(__dirname, "../widget/components/RateLimitNotice.tsx");
  const contactCardSource = fs.readFileSync(contactCardPath, "utf-8");
  const rateLimitSource = fs.readFileSync(rateLimitPath, "utf-8");
  // Fresh read of ChatPanel so this describe is self-contained.
  const panelSource = fs.readFileSync(path.resolve(__dirname, "../widget/components/ChatPanel.tsx"), "utf-8");

  it("the RateLimitNotice mount precedes the ContactOptionsCard mount (WIDGET-04 'prima delle scelte')", () => {
    // Mount order in ChatPanel: the notice is the funnel — it renders first,
    // then the contact card below it. Both mounts are conditional renders in
    // the same JSX block; the notice's opening must appear before the card's.
    const noticeIdx = panelSource.indexOf("<RateLimitNotice");
    const cardIdx = panelSource.indexOf("<ContactOptionsCard");
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeGreaterThan(-1);
    expect(noticeIdx).toBeLessThan(cardIdx);
  });

  it("the notice renders compact with the contactHint line under it (D-04)", () => {
    // Compact marker + the ×8-parity hint key + role=status banner shape.
    expect(rateLimitSource).toContain('data-compact="true"');
    expect(rateLimitSource).toContain('t("rateLimit.contactHint")');
    expect(rateLimitSource).toMatch(/role="status"/);
  });

  it("the limit notice PERSISTS while blocking — auto-clear only for the informational arm (20261014-limit-ux)", () => {
    // 151-02's daily suppression is GENERALIZED (user pin: "the box must
    // remain until the limit resets"): the early-return now guards EVERY
    // blocking arm (daily markers / hourly exhausted / any retryAfter) and
    // the 60s timer applies only when the visitor CAN still send
    // (remaining counts above zero).
    expect(rateLimitSource).toMatch(/const isBlocking = isDaily \|\| isHourly \|\| rateLimit\.retryAfter !== undefined;/);
    expect(rateLimitSource).toMatch(/if \(isBlocking\) return;/);
    expect(rateLimitSource).toContain("setVisible(false), 60000");
    expect(rateLimitSource).toMatch(/if \(!visible\) return null;/);
  });

  it("the operator warning mounts as the FIRST element inside the contact card, above the entries (WIDGET-03)", () => {
    // Strip comment lines so the header's SEC-04 note (which MENTIONS
    // dangerouslySetInnerHTML as the forbidden API) cannot mask a real use.
    const codeOnly = contactCardSource
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const warningIdx = contactCardSource.indexOf("contactConfig?.warning && (");
    const headingIdx = contactCardSource.indexOf('t("contact.heading")');
    const entriesIdx = contactCardSource.indexOf("entries.map");
    expect(warningIdx).toBeGreaterThan(-1);
    expect(headingIdx).toBeGreaterThan(-1);
    expect(entriesIdx).toBeGreaterThan(-1);
    // Warning node precedes both the heading and the entries map — the first
    // child inside the card container (UI-SPEC covered item 2).
    expect(warningIdx).toBeLessThan(headingIdx);
    expect(warningIdx).toBeLessThan(entriesIdx);
    // The warning renders as an escaped text node — no raw HTML anywhere.
    expect(codeOnly).not.toContain("dangerouslySetInnerHTML");
  });

});

// ── Phase 212 (WIDGET-05 client) — ContactHtmlFrame seams ────────────

describe("ContactHtmlFrame sandbox seams (WIDGET-05 client half)", () => {
  const framePath = path.resolve(__dirname, "../widget/components/ContactHtmlFrame.tsx");
  const frameSource = fs.readFileSync(framePath, "utf-8");
  const panelSource = fs.readFileSync(path.resolve(__dirname, "../widget/components/ChatPanel.tsx"), "utf-8");

  it("the sandbox attribute string is EXACT (scripts/forms/popups + escape, NO allow-same-origin)", () => {
    // T-212-10: the EXACT sandbox contract — a future "fix" that adds the
    // same-origin grant trips this pin. allow-same-origin is asserted ABSENT
    // explicitly (negative assertion, not just absence-by-omission). Comment
    // lines are stripped first: the doc comment MENTIONS the forbidden grant
    // to explain why it is missing.
    const codeOnly = frameSource
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(frameSource).toContain(
      'sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"',
    );
    expect(codeOnly).not.toContain("allow-same-origin");
  });

  it("srcdoc carries the payload html byte-verbatim; the frame never re-sanitizes or accepts client html", () => {
    const codeOnly = frameSource
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(frameSource).toMatch(/srcdoc=\{html\}/);
    // Isolation, not sanitation: no sanitizer import/reuse in the client
    // (comment-stripped — the doc comment EXPLAINS the no-sanitize doctrine).
    expect(codeOnly).not.toContain("DOMPurify");
    expect(codeOnly).not.toContain("sanitize");
  });

  it("the frame renders NOTHING when html is absent/empty (no-empty-frame pin)", () => {
    // Structural: the empty-input early return precedes any iframe JSX.
    const guardIdx = frameSource.indexOf("if (!html) return null;");
    const iframeIdx = frameSource.indexOf("<iframe");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(iframeIdx).toBeGreaterThan(guardIdx);
  });

  it("the frame mounts INSIDE the contact funnel — after the entries card, before the lead-capture block (T-212-11)", () => {
    const cardIdx = panelSource.indexOf("<ContactOptionsCard");
    const frameIdx = panelSource.indexOf("<ContactHtmlFrame");
    const leadIdx = panelSource.indexOf("<LeadCaptureCard");
    expect(frameIdx).toBeGreaterThan(cardIdx);
    expect(frameIdx).toBeLessThan(leadIdx);
  });

  it("contact.htmlTitle is the frame's accessible title (×8 parity arbiter)", () => {
    expect(frameSource).toContain('t("contact.htmlTitle")');
  });

});

// ── Phase 212 cross-cutting pin — the visitor-surface chain (210-04 idiom) ──
//
// One goal-backward walk: the four Phase 212 visitor surfaces in their
// mount-order contract together — the funnel reads top-to-bottom as
// notice → warning/choices → frame, and the credits footer rides creditsVisible.

describe("Phase 212 visitor-surface chain (cross-cutting pin)", () => {
  const framePath = path.resolve(__dirname, "../widget/components/ContactHtmlFrame.tsx");
  const contactCardPath = path.resolve(__dirname, "../widget/components/ContactOptionsCard.tsx");
  const rateLimitPath = path.resolve(__dirname, "../widget/components/RateLimitNotice.tsx");
  const panelSource = fs.readFileSync(path.resolve(__dirname, "../widget/components/ChatPanel.tsx"), "utf-8");
  const frameSource = fs.readFileSync(framePath, "utf-8");
  const contactCardSource = fs.readFileSync(contactCardPath, "utf-8");
  const rateLimitSource = fs.readFileSync(rateLimitPath, "utf-8");

  it("the four Phase 212 surfaces chain in mount order: notice → card(warning-first) → frame; credits iff creditsVisible", () => {
    // (a) compact notice precedes the card (the funnel top).
    const noticeIdx = panelSource.indexOf("<RateLimitNotice");
    const cardIdx = panelSource.indexOf("<ContactOptionsCard");
    const frameIdx = panelSource.indexOf("<ContactHtmlFrame");
    expect(noticeIdx).toBeLessThan(cardIdx);
    // (b) warning mounts first INSIDE the card (above heading + entries).
    const warnIdx = contactCardSource.indexOf("contactConfig?.warning && (");
    const headingIdx = contactCardSource.indexOf('t("contact.heading")');
    expect(warnIdx).toBeLessThan(headingIdx);
    // (c) frame AFTER the card (contact funnel bottom).
    expect(frameIdx).toBeGreaterThan(cardIdx);
    // (d) the compact notice is the single banner shape (D-04).
    expect(rateLimitSource).toContain('data-compact="true"');
    // (e) credits footer renders iff the payload flag says so (single
    // decision point — no client recomputation anywhere in the panel).
    expect(panelSource).toContain("config.creditsVisible && (");
    expect(frameSource).toBeTruthy();
  });
});

// ── 20261020-limit-scroll seam — the funnel scroll-to-bottom ──────────

describe("Limit-funnel scroll seam (20261020-limit-scroll)", () => {
  const chatPanelPath = path.resolve(__dirname, "../widget/components/ChatPanel.tsx");
  const chatPanelSource = fs.readFileSync(chatPanelPath, "utf-8");

  it("the scroll pane carries scrollPaneRef and the limit effect scrolls it to the BOTTOM", () => {
    // The funnel (notice + contact options) renders below the last messages —
    // only a full bottom scroll of the pane makes the buttons visible.
    expect(chatPanelSource).toMatch(
      /<div ref=\{scrollPaneRef\} className="flex-1 overflow-y-auto relative">/,
    );
    expect(chatPanelSource).toMatch(
      /scrollPaneRef\.current\?\.scrollTo\(\{\s*top: scrollPaneRef\.current\.scrollHeight,\s*behavior: "smooth",\s*\}\)/,
    );
  });

  it("the scroll is LATCHED to one shot per surfaced transition (no re-scroll loop)", () => {
    expect(chatPanelSource).toMatch(/const limitScrollDoneRef = useRef\(false\);/);
    expect(chatPanelSource).toMatch(/if \(limitScrollDoneRef\.current\) return;/);
    // The latch re-arms only when the surfaced state clears (fresh trip → fresh scroll).
    expect(chatPanelSource).toMatch(/limitScrollDoneRef\.current = false;/);
  });
});

// ── 261020-jaf seam — chat continuity: session-thread reuse + 401 rotation ──
// Node-only jest env — same read-the-source idiom (the hook is not renderable).
// Pins the THREE continuity seams: the 401 rotation (dead restored token after
// the 24h TTL must rotate + retry, not brick the chat), the shared session
// create path (mount + rotation persist to the loader identically), and the
// per-attempt header re-read (the retry must NOT reuse the dead token).

describe("useWidgetChat continuity seams (261020-jaf)", () => {
  const hookSource = fs.readFileSync(
    path.resolve(__dirname, "../widget/hooks/useWidgetChat.ts"),
    "utf-8",
  );

  it("the 401 arm throws the TYPED rotation sentinel — not a bare error", () => {
    // Module-private sentinel (knip sweep 2026-10-24: no external consumer —
    // the export was dead, the constant is used only inside this hook).
    expect(hookSource).toContain('const SESSION_EXPIRED_ERROR_NAME = "WidgetSessionExpired";');
    expect(hookSource).toMatch(/expired\.name = SESSION_EXPIRED_ERROR_NAME;/);
  });

  it("the rotation gate re-streams on the sentinel and reuses the attempt-0 controller", () => {
    // The .catch intercepts ONLY the sentinel name; everything else rethrows
    // to the outer catch (legacy surface untouched).
    expect(hookSource).toMatch(/if \(errorObj\.name === SESSION_EXPIRED_ERROR_NAME\) \{/);
    expect(hookSource).toContain("return rotateAndRetry();");
    // No re-arm on rotation — a 401 kills only the library's internal fetch
    // controller; abortRef.current stays the LIVE controller for the retry
    // (an armed `abortRef.current = null` inside the 401 gate is the bug).
    expect(hookSource).not.toMatch(
      /SESSION_EXPIRED_ERROR_NAME\) \{\s*abortRef\.current = null;/,
    );
  });

  it("rotation creates a session via the SHARED createVisitorSession (loader persist at both call sites)", () => {
    // One create path: the mount effect AND rotateAndRetry both consume it —
    // the mount effect must not keep its own fetch+persist duplicate.
    // Quick 261117-fqz: the helper also carries the storage scope and the
    // server-injected embedder origin (X-Widget-Origin on the create POST).
    expect(hookSource).toMatch(
      /async function createVisitorSession\(\s*widgetId: string,\s*scope: ChatMemoryStorageScope,\s*embedOrigin\?: string \| null,\s*\): Promise<string \| null>/,
    );
    expect(hookSource).toMatch(
      /const token = await createVisitorSession\(widgetId, storageScope, embedOrigin\);/,
    );
    expect(hookSource).toMatch(
      /const freshToken = await createVisitorSession\(widgetId, storageScope, embedOrigin\);/,
    );
    // The helper persists the token to the loader (the reload-reuse contract).
    expect(hookSource).toMatch(/createVisitorSession[\s\S]*?postStorageToLoader\(widgetId, "session"/);
  });

  it("runStream reads the session token PER ATTEMPT — the retry never sends the dead token", () => {
    // The header token must be read INSIDE runStream (call time), not captured
    // once before the attempt loop (that would replay the expired token).
    expect(hookSource).toMatch(/const runStream = async \(freshChat = false\): Promise<void> => \{\s*const token = sessionTokenRef\.current;/);
  });
});

// ─── 20261014-utf: input focus restoration after send ──────────────────────────────────

describe("InputBar focus restoration (20261014-utf)", () => {
  const inputBarSource = fs.readFileSync(
    path.resolve(__dirname, "../widget/components/InputBar.tsx"),
    "utf-8",
  );

  it("the input refocuses after an immediate send AND on the end-of-stream transition (never on mount)", () => {
    // Immediate refocus in handleSubmit (works while the field is still
    // enabled — the click path) + the streaming-end transition effect with
    // the wasStreamingRef mirror (covers disable during streaming + abort).
    expect(inputBarSource).toContain("textareaRef.current?.focus();");
    expect(inputBarSource).toMatch(/const wasStreamingRef = useRef\(false\);/);
    expect(inputBarSource).toMatch(
      /if \(wasStreamingRef\.current && !isStreaming && !disabled\) \{\s*textareaRef\.current\?\.focus\(\);/,
    );
    // The ref must be updated for EVERY isStreaming value (else the transition
    // fires repeatedly / never) — the mirror update inside the same effect.
    expect(inputBarSource).toMatch(/wasStreamingRef\.current = isStreaming;/);
  });
});

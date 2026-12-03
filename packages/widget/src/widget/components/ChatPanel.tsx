// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { WidgetConfig } from "../hooks/useWidgetConfig";
// Phase 212 (WIDGET-02): shouldShowCredits is gone — the credits footer gate
// is the server-derived creditsVisible flag (single decision point).
import { shouldShowLinks, shouldShowContactOptions } from "../hooks/useWidgetConfig";
import type { UseWidgetChatReturn } from "../hooks/useWidgetChat";
import { readStoredValue, writeStoredValue } from "../hooks/useWidgetChat";
import ChatHeader from "./ChatHeader";
import ContactBanner from "./ContactBanner";
import ContactOptionsCard from "./ContactOptionsCard";
import LeadBanner from "./LeadBanner";
import MessageArea from "./MessageArea";
import InputBar from "./InputBar";
import WelcomeScreen from "./WelcomeScreen";
import ErrorBar from "./ErrorBar";
import RateLimitNotice from "./RateLimitNotice";
import ContactHtmlFrame from "./ContactHtmlFrame";
import PIIWarningPrompt from "./PIIWarningPrompt";
import LeadCaptureCard from "./LeadCaptureCard";
import { useState, useCallback, useEffect, useRef } from "preact/hooks";
import { t } from "../i18n";
import { notifyCreditsOpen } from "../../utils/widgetStateBridge";
import { shouldShowLeadAtTiming } from "../../utils/chatPanelLogic";

interface ChatPanelProps {
  config: WidgetConfig;
  chat: UseWidgetChatReturn;
  onClose: () => void;
}

export default function ChatPanel({ config, chat, onClose }: ChatPanelProps) {
  const { messages, isStreaming, error, rateLimit, sessionLimitReached, sendMessage, abortStream, clearError, sessionToken } = chat;
  const position = config.position;

  // PII consent state — persisted via the loader handshake (260809-uxk). The
  // sandboxed iframe's own sessionStorage throws SecurityError on the opaque
  // origin, so consent MUST live on the parent page (sc-widget-{id}-consent).
  // Initial state is false; the mount effect restores it from the loader.
  const [hasConsented, setHasConsented] = useState(false);
  const [showPIIPrompt, setShowPIIPrompt] = useState(false);
  // 20261015-pii-open: true once the stored-consent restore has RESOLVED (the
  // readStoredValue handshake always settles — its timeout resolves null on a
  // silent parent, so this cannot hang). The at-open prompt waits for this
  // flag instead of showing unconditionally at mount: a returning visitor
  // (consent "1" in the parent page) must never see the prompt flash before
  // the restored state hides it.
  const [consentRestored, setConsentRestored] = useState(false);
  const hasConsentedRef = useRef(hasConsented);
  useEffect(() => {
    // ref-mirror: sync hasConsentedRef to state for async callbacks
    // (handleSend/handleInputFocus read .current without re-subscribing).
    // Preact ref-mirror pattern — react-compiler's purity rule is stricter
    // than Preact's actual ref semantics here.
    // eslint-disable-next-line react-compiler/react-compiler
    hasConsentedRef.current = hasConsented;
  }, [hasConsented]);

  // 20261015-pii-open: once the stored-consent restore resolved WITHOUT
  // consent, surface the PIIWarningPrompt immediately — the prompt belongs at
  // panel OPEN, not on the first textarea touch (the old first-focus reveal
  // is gone; handleInputFocus/handleSend keep theirs only as pre-restore
  // fallbacks). Once settled, this effect cannot re-fire spuriously: after
  // handleConsent flips hasConsented the condition is false forever.
  useEffect(() => {
    if (consentRestored && !hasConsented) {
      setShowPIIPrompt(true);
    }
  }, [consentRestored, hasConsented]);

  // 260809-uxk: restore consent + lead-submitted state from the loader on
  // mount. Both keys were lost on reload before (sessionStorage no-ops in the
  // sandbox) — consent is now sticky across reloads.
  useEffect(() => {
    let cancelled = false;
    void readStoredValue(config.widgetId, "consent").then((v) => {
      if (cancelled) return;
      if (v === "1") setHasConsented(true);
      // 20261015-pii-open: mark the restore settled REGARDLESS of the stored
      // value — a null read (fresh visitor OR silent parent) still authorizes
      // the at-open prompt.
      setConsentRestored(true);
    });
    void readStoredValue(config.widgetId, "leadSubmitted").then((v) => {
      if (!cancelled && v === "1") setLeadSubmitted(true);
    });
    // 131-05 (G-131-16): restore the contact-banner dismiss flag. The Task 1
    // requestId correlation makes this third concurrent read reliable — each
    // read resolves its own key (the pre-fix handshake misrouted concurrent
    // reads, so this restore would have resolved null).
    void readStoredValue(config.widgetId, "contactBannerDismissed").then((v) => {
      if (!cancelled && v === "1") setContactBannerDismissed(true);
    });
    return () => { cancelled = true; };
  }, [config.widgetId]);

  // Lead capture state (ADM-04)
  const [showLeadCard, setShowLeadCard] = useState(false);
  const [leadSubmitted, setLeadSubmitted] = useState(false);
  const [leadDismissed, setLeadDismissed] = useState(false);

  // 131-05 (G-131-16): the contact-received banner's dismiss flag. Persisted
  // via the loader handshake (sc-widget-{id}-contact-banner-dismissed) so the
  // dismissal survives reloads. leadSubmitted is NOT cleared — it still gates
  // the lead card (G-131-18) and the showLeadLink button.
  const [contactBannerDismissed, setContactBannerDismissed] = useState(false);

  const handleContactBannerDismiss = useCallback(() => {
    setContactBannerDismissed(true);
    writeStoredValue(config.widgetId, "contactBannerDismissed", "1");
  }, [config.widgetId]);

  const handleConsent = useCallback(() => {
    setHasConsented(true);
    setShowPIIPrompt(false);
    writeStoredValue(config.widgetId, "consent", "1");
  }, [config.widgetId]);

  // 20261015-pii-open: fallback-only reveals now — the prompt already shows
  // at panel open (the restore-resolved effect); these keep covering the
  // pre-restore window (visitor focuses/sends before the handshake settles).
  const handleInputFocus = useCallback(() => {
    if (!hasConsentedRef.current) {
      setShowPIIPrompt(true);
    }
  }, []);

  // 260809-uxk (consent gate): the single send path — typed sends AND welcome
  // chips route through this gate. Without consent the PIIWarningPrompt shows
  // instead of sending (closes the chip bypass: onQuestionClick previously
  // received raw sendMessage).
  const handleSend = useCallback((message: string) => {
    if (!hasConsentedRef.current) {
      setShowPIIPrompt(true);
      return;
    }
    void sendMessage(message);
  }, [sendMessage]);

  // Quick 261020-v7b (BOOKING-TIMING): the "question" mode arms at the FIRST
  // suggested-question click (WelcomeScreen chips → onQuestionClick) — the
  // frame then renders once the answer stream closes (never mid-stream).
  const [bookingArmed, setBookingArmed] = useState(false);
  const handleSuggestedQuestion = useCallback((question: string) => {
    setBookingArmed(true);
    handleSend(question);
  }, [handleSend]);

  // Lead submission handler — calls widget service endpoint directly
  const handleLeadSubmit = useCallback(async (email: string, name?: string) => {
    const transcript = messages.map(m => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    }));
    const response = await fetch(`/api/lead/${config.widgetId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(sessionToken ? { "X-Session-Token": sessionToken } : {}),
        // Quick 261117-fqz: echo the server-injected embedder origin so the
        // widget service forwards it on the lead POST.
        ...(config.embedOrigin ? { "X-Widget-Origin": config.embedOrigin } : {}),
      },
      // 260917-qoh: the shared schema requires privacyConsented:true — the
      // card only invokes onSubmit after the checkbox gate, and the server
      // schema independently fails closed on a missing/false flag
      // (defense-in-depth, T-Q04).
      body: JSON.stringify({ email, name, transcript, privacyConsented: true }),
    });
    if (!response.ok) throw new Error(t("chatPanel.leadSubmitFailed"));
    setLeadSubmitted(true);
    writeStoredValue(config.widgetId, "leadSubmitted", "1");
    setShowLeadCard(false);
  }, [config.widgetId, config.embedOrigin, messages, sessionToken]);

  const handleLeadDismiss = useCallback(() => {
    setShowLeadCard(false);
    setLeadDismissed(true);
  }, []);

  const handleLeadLinkClick = useCallback(() => {
    setShowLeadCard(true);
    setLeadDismissed(false);
  }, []);

  // Lead timing (260917-mz6): the three-timing switch replaces the old
  // after-first-answer effect. phase derives from observable state:
  //   "start"       → panel open (mount), used when timing = "start"
  //   "limit"       → sessionLimitReached, used when timing = "end"
  //   "timeout-due" → the armed timer fired, used when timing = "timeout"
  // Timer behavior (documented): with timing = "timeout" a timer of
  // leadCaptureTimeoutSeconds arms when the first user message exists —
  // armed on mount when messages.length > 0, and when messages transition
  // 0 → 1. The timer lives ONLY while the panel is mounted (closed panel
  // disarms; reopening with messages re-arms — one full window per panel
  // session). leadSubmitted/leadDismissed gating stays below.
  const [leadTimeoutFired, setLeadTimeoutFired] = useState(false);
  const leadCaptureTiming = config.leadCaptureTiming ?? "end";

  useEffect(() => {
    if (!config.leadCaptureEnabled) return;
    if (leadSubmitted || leadDismissed) return;

    if (shouldShowLeadAtTiming(leadCaptureTiming, "start")) {
      // timing "start": the panel just opened — show immediately.
      setShowLeadCard(true);
      return;
    }

    if (shouldShowLeadAtTiming(leadCaptureTiming, "limit")) {
      // timing "end": show when the daily limit trips (alongside the contact
      // options card), after the first answer exists so there is a transcript.
      const hasAssistantAnswer = messages.some(m => m.role === "assistant" && m.content.trim() !== "");
      if (sessionLimitReached && (hasAssistantAnswer || messages.length > 0) && !isStreaming) {
        setShowLeadCard(true);
      }
      return;
    }

    // timing "timeout": arm the timer on mount when messages already exist,
    // and re-arm on the 0 → 1 transition. The timer lives only while the
    // panel is mounted (cleanup clears it).
    if (leadCaptureTiming === "timeout") {
      const seconds = config.leadCaptureTimeoutSeconds ?? 30;
      if (messages.length === 0) {
        setLeadTimeoutFired(false);
        return;
      }
      if (!leadTimeoutFired) {
        const timer = setTimeout(() => {
          setLeadTimeoutFired(true);
          setShowLeadCard(true);
        }, seconds * 1000);
        return () => clearTimeout(timer);
      }
    }
  }, [messages, isStreaming, config.leadCaptureEnabled, config.leadCaptureTiming, config.leadCaptureTimeoutSeconds, sessionLimitReached, leadSubmitted, leadDismissed, leadTimeoutFired]);

  // Auto-dismiss error after 5 seconds
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(clearError, 5000);
    return () => clearTimeout(timer);
  }, [error, clearError]);

  // Limit-funnel scroll (20261020-limit-scroll): when the question limit
  // is reached, the rate-limit notice and the final contact options render
  // BELOW the last messages — off-screen unless the pane itself scrolls.
  // On the surfaced transition the chat pane scrolls to its BOTTOM so the
  // buttons are visible; MessageArea's own messages scroll also clamps to
  // the bottom, so both scrolls agree. Latched: one scroll per surfaced
  // transition (no scroll-loop on unrelated re-renders); the latch re-arms
  // when the surfaced state clears, so a fresh trip scrolls again.
  const scrollPaneRef = useRef<HTMLDivElement>(null);
  const limitScrollDoneRef = useRef(false);
  useEffect(() => {
    const surfaced = sessionLimitReached || rateLimit !== null;
    if (!surfaced) {
      limitScrollDoneRef.current = false;
      return;
    }
    if (limitScrollDoneRef.current) return;
    limitScrollDoneRef.current = true;
    // The funnel renders in this same commit; the frame lets layout settle
    // before the scrollHeight read (streaming heights may still move).
    requestAnimationFrame(() => {
      scrollPaneRef.current?.scrollTo({
        top: scrollPaneRef.current.scrollHeight,
        behavior: "smooth",
      });
    });
  }, [rateLimit, sessionLimitReached]);

  const panelPositionClasses = position === "left"
    ? "left-5"
    : "right-5";

  return (
    <div
      role="dialog"
      aria-label={t("chatPanel.ariaLabel")}
      className={`
        fixed bottom-24 ${panelPositionClasses}
        w-[376px] h-[600px]
        max-w-[calc(100vw-40px)] max-h-[calc(100vh-120px)]
        flex flex-col
        bg-card
        rounded-t-[var(--widget-radius)]
        shadow-[var(--widget-shadow-lift)]
        animate-in fade-in zoom-in-95 duration-200
        max-md:rounded-b-none
        overflow-hidden
        z-[999998]
      `}
    >
      <ChatHeader
        name={config.name}
        botName={config.botName}
        logoUrl={config.logoUrl}
        onClose={onClose}
      />

      {/* 131 UAT re-test: the 'Lascia i dati di contatto' affordance lives
          BELOW the top bar (not inside ChatHeader). Same visibility as the
          old header link — shown only after the lead card was dismissed and
          the lead was never submitted. */}
      {config.leadCaptureEnabled && !leadSubmitted && leadDismissed && (
        <LeadBanner onClick={handleLeadLinkClick} />
      )}

      {/* 131-05 (G-131-16): the contact-received indicator lives in a
          dismissable banner BELOW the top bar (not inside ChatHeader). The
          banner slots between ChatHeader and ErrorBar so errors still render
          'just below' it. Dismissal persists via the loader handshake. */}
      {leadSubmitted && !contactBannerDismissed && (
        <ContactBanner onDismiss={handleContactBannerDismiss} />
      )}

      {error && <ErrorBar error={error} onDismiss={clearError} />}

      <div ref={scrollPaneRef} className="flex-1 overflow-y-auto relative">
        {messages.length === 0 && !isStreaming ? (
          <WelcomeScreen
            config={config}
            onQuestionClick={handleSuggestedQuestion}
            onInputFocus={handleInputFocus}
          />
        ) : (
          <MessageArea
            messages={messages}
            isStreaming={isStreaming}
            fallbackMessage={config.fallbackMessage}
            avatarUrl={config.avatarUrl}
          />
        )}
        {/* Phase 212 (WIDGET-04, D-04): the compact limit notice mounts
            ABOVE the contact options card — the deliberate reversal of the
            260917-mz6 order. The notice is the funnel: a quiet single banner
            ("you can still reach us") steering the visitor down into the
            contact choices below. The gating predicate and the lead-capture
            arm are untouched. */}
        {rateLimit && (
          <RateLimitNotice rateLimit={rateLimit} sessionLimitReached={sessionLimitReached} />
        )}
        {shouldShowContactOptions(sessionLimitReached, config.contactConfig, config.leadCaptureEnabled, leadSubmitted) && (
          <ContactOptionsCard
            contactConfig={config.contactConfig}
            leadAvailable={config.leadCaptureEnabled && !leadSubmitted}
            onOpenLeadCard={() => {
              setShowLeadCard(true);
              setLeadDismissed(false);
            }}
          />
        )}
        {/* Phase 212 (WIDGET-05, D-05): the sanitized HTML booking frame —
            inside the contact funnel, AFTER the entries card (the frame is
            part of the limit/contact region, never an always-on surface —
            T-212-11). Renders NOTHING when contactHtml is not configured
            (the no-empty-frame pin). The frame carries the payload bytes
            verbatim inside the origin-isolated sandbox — no client-side
            mutation, no raw-HTML escape (SEC-04 discipline). */}
        {/* Quick 261020-v7b (BOOKING-TIMING): the booking HTML frame's
            display mode — "inline" (default): unconditional-in-config (the
            pre-v7b behavior); "end": after the conversation (≥1 message,
            stream closed); "question": after a suggested-question click.
            The frame always sits at the bottom of the scroll pane; the
            no-empty-frame contract lives in ContactHtmlFrame. */}
        {(config.contactHtml || null) && (
          (config.bookingShowMode === "end"
            ? messages.length > 0 && !isStreaming
            : config.bookingShowMode === "question"
              ? bookingArmed && !isStreaming
              : true)
        ) && <ContactHtmlFrame html={config.contactHtml ?? ""} />}
      </div>

      {showLeadCard && config.leadCaptureEnabled && !leadSubmitted && (
        <LeadCaptureCard
          onSubmit={handleLeadSubmit}
          onDismiss={handleLeadDismiss}
          promptText={config.leadCapturePrompt || undefined}
          // 260917-qoh: the per-widget privacy URL for the consent link.
          privacyUrl={config.privacyUrl}
        />
      )}

      {showPIIPrompt && !hasConsented && (
        <PIIWarningPrompt onConsent={handleConsent} body={config.piiConsent} />
      )}

      <InputBar
        onSend={handleSend}
        onAbort={abortStream}
        isStreaming={isStreaming}
        // 151-02 (G-151-1b): the daily message limit is a hard per-visitor
        // cap — the user must not be able to write or send at all.
        disabled={!hasConsented || sessionLimitReached}
        onFocus={handleInputFocus}
        placeholder={config.placeholder || undefined}
      />

      {/* 188-03 (WGTA-03, D-12/D-13): product attribution links — the row sits
          ABOVE the credits footer so the credits row keeps its LAST-CHILD
          position (Pitfall 5 — the seam tests pin the footer 50/50 rhythm and
          the credits container byte-identically). Visibility is the single
          shouldShowLinks predicate: Community (whiteLabel false) shows,
          enterprise white-label removes (D-12 — no new flag, no Widget field).
          The two URLs are product constants (REQUIREMENTS.md WGTA-03 canonical
          spellings), NEVER admin-supplied (D-13a — no XSS surface). The anchor
          KEEPS href for semantics but onClick owns the open (preventDefault +
          notifyCreditsOpen — the sandboxed iframe cannot window.open itself,
          Pattern 4). Same touch-target discipline as the credits anchor:
          min-h-[44px] + line-clamp-2 on an INNER span. */}
      {shouldShowLinks(config.whiteLabel) && (
        <div className="flex items-center justify-between px-4 pb-2">
          <a
            href="https://www.studiosimos.it"
            onClick={(e) => {
              e.preventDefault();
              notifyCreditsOpen("https://www.studiosimos.it");
            }}
            className="w-1/2 text-xs text-muted-foreground underline underline-offset-2 hover:text-[var(--widget-primary)] min-h-[44px] inline-flex items-center justify-start text-left"
          >
            <span className="line-clamp-2">studiosimos.it</span>
          </a>
          <a
            href="https://www.simmetricchat.com"
            onClick={(e) => {
              e.preventDefault();
              notifyCreditsOpen("https://www.simmetricchat.com");
            }}
            className="w-1/2 text-xs text-muted-foreground underline underline-offset-2 hover:text-[var(--widget-primary)] min-h-[44px] inline-flex items-center justify-end text-right"
          >
            <span className="line-clamp-2">Simmetric Chat</span>
          </a>
        </div>
      )}

      {/* 130-01 (D-01/D-04): credits footer line — the LAST child after
          <InputBar>, always visible when the panel is open. Visibility is the
          single shouldShowCredits predicate (D-03, Pitfall 5: Community always
          shows). The anchor KEEPS href for semantics/accessibility but onClick
          owns the open (preventDefault + bridge — the sandbox blocks real
          navigation, D-02). Label resolves at render time via t() — never
          baked into DEFAULT_CONFIG (Pitfall 4). line-clamp-2 on the INNER
          span, never the flex anchor (129 CR-01 lesson); min-h-[44px] touch
          target (frontend AGENTS.md 44px convention).
          131-04 (real-embed UAT): the footer is restyled to two 50% blocks —
          "generato con IA" (left, text-left) + credits link (right,
          text-right) — with justify-between + lateral padding (px-4), per the
          user's reported defect #4/#5. */}
      {config.creditsVisible && (
        <div className="flex items-center justify-between px-4 pb-2">
          <span className="w-1/2 text-xs text-muted-foreground text-left">{t("credits.aiGenerated")}</span>
          <a
            href={config.credits?.url || "https://simmetric.chat"}
            onClick={(e) => {
              e.preventDefault();
              notifyCreditsOpen(config.credits?.url || "https://simmetric.chat");
            }}
            className="w-1/2 text-xs text-muted-foreground underline underline-offset-2 hover:text-[var(--widget-primary)] min-h-[44px] inline-flex items-center justify-end text-right"
          >
            <span className="line-clamp-2">{config.credits?.label || t("credits.poweredBy")}</span>
          </a>
        </div>
      )}
    </div>
  );
}
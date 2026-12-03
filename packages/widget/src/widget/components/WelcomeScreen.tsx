// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { WidgetConfig } from "../hooks/useWidgetConfig";
import { t } from "../i18n";
import ProductMark from "./ProductMark";

interface WelcomeScreenProps {
  config: WidgetConfig;
  onQuestionClick: (question: string) => void;
  onInputFocus?: () => void;
}

export default function WelcomeScreen({ config, onQuestionClick }: WelcomeScreenProps) {
  // 20261015-icon-squash (D-01): min-h-full REPLACES h-full — the column is a
  // child of the flex-1 overflow-y-auto scroll area; on short panels (admin
  // preview ~400px iframe, small phones, or the at-open PII prompt eating
  // height) h-full fixes the box at the shrunk area height and the overflowing
  // flex-col then COMPRESSES its children (flex-shrink:1 default — the avatar
  // circle collapsed to 0px tall, reproduced in headless: welcomeIcon [48,0]).
  // min-h-full keeps the 100% centering when there is room and lets the box
  // GROW to fit content when there is not (the scroll area scrolls instead of
  // clipping). The avatar circle additionally carries shrink-0 so the icon is
  // exempt from flex compression in every layout.
  return (
    <div className="flex flex-col items-center justify-center min-h-full px-6 py-6">
      {/* Widget avatar — 188-03 (WGTA-02, D-10 restyle-not-rebuild): when the
          admin avatarUrl is absent the primary-colored circle renders the
          product fallback mark (self-contained Preact Monogram copy) instead
          of the generic chat-bubble glyph; the circle geometry is preserved. */}
      <div
        className="w-12 h-12 shrink-0 rounded-full flex items-center justify-center mb-4 overflow-hidden"
        style={{ backgroundColor: "var(--widget-primary)" }}
      >
        {config.avatarUrl ? (
          <img
            src={config.avatarUrl}
            alt={config.botName}
            className="w-12 h-12 rounded-full object-contain"
          />
        ) : (
          <ProductMark size={36} color="#973C00" className="rounded-md" />
        )}
      </div>

      {/* Welcome message (WCORE-05 display) */}
      <p className="text-xl font-semibold text-foreground text-center mb-2 leading-tight" style={{ maxWidth: "280px" }}>
        {config.welcomeMessage}
      </p>

      {/* 261020-gn7: the admin-authored welcome message carries the same
          AI-generation caption as every response — the key is the
          message.aiNote chrome key (localized ×8), never admin copy. */}
      {config.welcomeMessage && (
        <p className="text-[10px] text-muted-foreground/80 m-0 -mt-1 mb-2" style={{ maxWidth: "280px" }}>
          {t("message.aiNote")}
        </p>
      )}

      {/* AI disclosure subtitle */}
      <p className="text-xs text-muted-foreground mb-6">{t("welcome.aiSubtitle")}</p>

      {/* Suggested question chips (WCORE-05) */}
      {config.suggestedQuestions.length > 0 && (
        <div className="flex flex-col gap-2 w-[80%]" style={{ maxWidth: "320px" }}>
          {config.suggestedQuestions.slice(0, 3).map((question, i) => (
            <button
              key={i}
              type="button"
              role="button"
              aria-label={question}
              onClick={() => onQuestionClick(question)}
              className="sc-reveal-item px-4 py-2 rounded-full border text-sm cursor-pointer bg-transparent hover:bg-accent/40 active:bg-accent text-center leading-snug min-h-[44px] flex items-center justify-center"
              style={{ borderColor: "var(--widget-primary)", color: "var(--widget-primary)", "--sc-i": i }}
            >
              {/* CR-01 (G-129-1): line-clamp-2 lives on this inner span, NOT the
                  button — combining flex with line-clamp-2 on one element is
                  defeated in the compiled bundle (.flex{display:flex} overrides
                  .line-clamp-2{display:-webkit-box} at equal specificity, making
                  -webkit-line-clamp inert). The span renders {question} as text
                  only — no dangerouslySetInnerHTML (T-129-04-01). */}
              <span className="line-clamp-2">{question}</span>
            </button>
          ))}
        </div>
      )}

      {/* PII notice text — CONTENT piiConsent wins (D-03); chrome key is the fallback */}
      <p className="text-xs text-muted-foreground mt-6 text-center leading-relaxed" style={{ maxWidth: "280px" }}>
        {config.piiConsent || t("welcome.piiNotice")}
      </p>
    </div>
  );
}
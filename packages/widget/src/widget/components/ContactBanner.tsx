// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { t } from "../i18n";

// 131-05 (G-131-16): the 'Dati contatto ricevuti' indicator moved OUT of the
// ChatHeader top bar into this dismissable banner, rendered between ChatHeader
// and ErrorBar in ChatPanel. Dismissal is owned by ChatPanel (persisted via
// the loader handshake — sc-widget-{id}-contact-banner-dismissed), so this
// component is a pure presentational bar with a single onDismiss callback.
// The X button mirrors ErrorBar's geometry (BUG-03 convention): 16px viewBox,
// two lines, strokeWidth 2, muted stroke (var(--widget-cursor)), aria-hidden on the svg.
interface ContactBannerProps {
  onDismiss: () => void;
}

export default function ContactBanner({ onDismiss }: ContactBannerProps) {
  return (
    <div className="animate-in fade-in slide-in-from-top-2 duration-200 flex items-center justify-between px-4 py-2 bg-muted border-b border-[var(--widget-border)] shrink-0">
      <span className="text-xs text-foreground">{t("chatHeader.contactReceived")}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("lead.dismissLabel")}
        className="bg-transparent border-none cursor-pointer p-1 rounded hover:bg-accent/40 text-muted-foreground"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ stroke: "var(--widget-cursor)" }} strokeWidth="2" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
          <line x1="3" y1="3" x2="13" y2="13" />
          <line x1="13" y1="3" x2="3" y2="13" />
        </svg>
      </button>
    </div>
  );
}

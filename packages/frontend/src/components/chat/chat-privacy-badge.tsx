// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Globe, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { MessageMetadata } from "@/lib/chat-types";
import { cn } from "@/lib/utils";

/**
 * The run's privacy aggregate as a compact badge. Absent metadata renders
 * nothing: an old message never shows an invented state.
 *
 * Mute by default: without `onSelect` it stays the informational `role="note"`
 * span every existing caller (the document chip) relies on. With `onSelect` it
 * becomes a button that opens the chat Console on that request's ledger.
 */
export function ChatPrivacyBadge({
  privacy,
  onSelect,
}: {
  privacy?: MessageMetadata["privacy"] | null;
  onSelect?: () => void;
}) {
  const { t } = useTranslation();
  if (!privacy || typeof privacy.online !== "boolean") return null;

  const online = privacy.online;
  const state = online ? t("chat.privacy.online") : t("chat.privacy.airGapped");
  const badgeClasses = cn(
    "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-none",
    // A11y (UAT 264, 2026-12-08): `text-brand` on `bg-brand/10` measured
    // 1.92:1 in dark/hacker (brand as a dark accent on a dark card) — far
    // under the 4.5:1 AA floor for 10px text. The brand identity stays in the
    // border + tint; the label uses the theme foreground, readable on every
    // brand colour.
    online
      ? "border-brand/30 bg-brand/10 text-foreground"
      : "border-border bg-surface text-muted-foreground",
    onSelect && "cursor-pointer hover:opacity-80",
  );
  const title = t("chat.privacy.tooltip");
  const label = `${title}: ${state}`;
  const content = (
    <>
      {online ? (
        <Globe className="h-2.5 w-2.5" aria-hidden="true" />
      ) : (
        <ShieldCheck className="h-2.5 w-2.5" aria-hidden="true" />
      )}
      <span>{state}</span>
    </>
  );

  if (!onSelect) {
    return (
      <span
        role="note"
        data-testid="privacy-badge"
        title={title}
        aria-label={label}
        className={badgeClasses}
      >
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid="privacy-badge"
      title={title}
      aria-label={label}
      className={badgeClasses}
    >
      {content}
    </button>
  );
}

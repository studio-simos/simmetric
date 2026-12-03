// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useState } from "preact/hooks";
import type { RateLimitInfo } from "../hooks/useWidgetChat";
import { t } from "../i18n";

interface RateLimitNoticeProps {
  rateLimit: RateLimitInfo;
  /** 151-02 (G-151-1b): daily MESSAGE limit reached — a hard per-visitor
   *  cap. When true the panel is a persistent full-panel blocking state and
   *  the 60s auto-clear is suppressed (the budget resets only when the
   *  server's 24h window rolls over; auto-hiding a daily block would be
   *  wrong — the input stays disabled either way via sessionLimitReached). */
  sessionLimitReached?: boolean;
}

export default function RateLimitNotice({ rateLimit, sessionLimitReached }: RateLimitNoticeProps) {
  const [visible, setVisible] = useState(true);

  const isDaily = sessionLimitReached
    || (rateLimit.dailyRemaining !== undefined && rateLimit.dailyRemaining <= 0);
  const isHourly = rateLimit.hourlyRemaining !== undefined && rateLimit.hourlyRemaining <= 0;

  // 20261014-limit-ux (user pin): the notice must REMAIN until the limit
  // actually resets. The 60s timer was hiding the box while the visitor was
  // still blocked: the budget clears only when the server window / the 24h
  // rolls over — or when a LATER send attempt changes the state (the hook
  // clears the rateLimit on each send, so a success clears the box and a new
  // 429 re-mounts it persistently). The auto-clear now survives ONLY for the
  // informational arm (remaining counts above zero — the visitor CAN send).
  const isBlocking = isDaily || isHourly || rateLimit.retryAfter !== undefined;

  useEffect(() => {
    if (isBlocking) return;
    const timer = setTimeout(() => setVisible(false), 60000);
    return () => clearTimeout(timer);
  }, [isBlocking]);

  if (!visible) return null;

  const heading = t("rateLimit.heading");
  let body = t("rateLimit.bodyDefault");

  if (isDaily) {
    body = t("rateLimit.bodyDaily");
  } else if (isHourly) {
    body = t("rateLimit.bodyHourly");
  }

  // Show remaining counts when available
  if (rateLimit.hourlyRemaining !== undefined && rateLimit.hourlyRemaining > 0) {
    body = t("rateLimit.messagesRemaining", { count: rateLimit.hourlyRemaining });
  }
  if (rateLimit.dailyRemaining !== undefined && rateLimit.dailyRemaining > 0) {
    body = t("rateLimit.conversationsRemaining", { count: rateLimit.dailyRemaining });
  }

  // Show retry time if available (daily case: "tomorrow" — no minute math)
  if (rateLimit.retryAfter && !isDaily) {
    body += ` ${t("rateLimit.retryIn", { minutes: Math.ceil(rateLimit.retryAfter / 60) })}`;
  }

  // Phase 212 (WIDGET-04, D-04): ONE compact single-line banner — the old
  // two-branch rendering (big centered daily panel vs hourly block) collapses
  // into a quiet banner so the contact choices below stay visible (the notice
  // mounts first in ChatPanel and funnels down via the contactHint line).
  // The daily case keeps its red tint and its persistent semantics; only the
  // SHAPE changed — the 151-02 suppression branch above is byte-identical.
  return (
    <div
      data-testid="rate-limit-notice"
      data-compact="true"
      role="status"
      className={`mx-3 mb-2 rounded-lg border px-4 py-3 text-center ${
        isDaily ? "border-[var(--widget-destructive-soft)] bg-[var(--widget-destructive-soft)]" : "border-[var(--widget-border)] bg-muted"
      }`}
    >
      <p className="text-sm font-semibold text-foreground m-0 inline-flex items-center gap-1.5">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          style={{ stroke: isDaily ? "var(--widget-destructive)" : "var(--widget-cursor)" }}
          strokeWidth="2"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          className="shrink-0"
        >
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
        {heading}
      </p>
      <p className="text-xs text-muted-foreground m-0 mt-1">{body}</p>
      {isDaily && rateLimit.retryAfter && (
        <p className="text-xs text-[var(--widget-destructive)] m-0 mt-1">{t("rateLimit.resetsTomorrow")}</p>
      )}
      {/* D-04: the hint that points the visitor to the contact choices the
          card below carries (widget i18n chrome — ×8 locale parity). */}
      <p className="text-xs text-muted-foreground m-0 mt-1">{t("rateLimit.contactHint")}</p>
    </div>
  );
}

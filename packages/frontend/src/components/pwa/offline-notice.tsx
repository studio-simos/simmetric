// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { WifiOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useOnlineStatus } from "@/hooks/use-online-status";

/**
 * PWA-03 / UI-SPEC §1: offline is a neutral connectivity state, not a warning.
 * The notice mirrors the chat banner geometry, keeps the icon in
 * `--muted-foreground`, and lets long translations wrap. Visible only when the
 * browser reports no network.
 */
export function OfflineNotice() {
  const { t } = useTranslation();
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4">
      <div
        role="status"
        aria-live="polite"
        className="mb-2 flex items-start gap-2 rounded-xl border bg-surface px-3 py-2 text-xs text-muted-foreground"
      >
        <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="leading-relaxed">{t("pwa.offline.notice")}</span>
      </div>
    </div>
  );
}

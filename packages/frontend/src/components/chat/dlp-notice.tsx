// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { MessageMetadata } from "@/lib/chat-types";

/**
 * A compact warning when the run's content tripped DLP. The admin-only
 * breakdown and text reveal are a later surface: this is the member view.
 */
export function DlpNotice({ matches }: { matches?: MessageMetadata["dlpMatches"] | null }) {
  const { t } = useTranslation();
  if (!matches || matches.length === 0) return null;
  // SEC-05 (252-01, D-04): the aggregate carries { type, count }; the badge
  // reports the summed occurrence count, not the number of distinct types.
  const count = matches.reduce((total, match) => total + match.count, 0);

  return (
    <div
      role="status"
      aria-live="polite"
      className="mt-2 flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300"
    >
      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
      <span>{t("chat.dlp.notice", { count })}</span>
    </div>
  );
}

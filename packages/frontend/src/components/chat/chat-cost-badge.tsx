// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { formatCurrencyAmount } from "@/lib/currency";
import type { ChatCostData } from "@/lib/chat-types";

/**
 * The charged amount for one answer. Server truth only: N/A (no priced total
 * or no currency) renders nothing rather than a fabricated zero.
 */
export function ChatCostBadge({ cost }: { cost?: ChatCostData | null | undefined }) {
  const { t, i18n } = useTranslation();
  if (!cost || cost.totalCost == null || !cost.currency) return null;

  const charged = cost.billedCost ?? cost.totalCost;
  const label = formatCurrencyAmount(charged, cost.currency, i18n.language);
  const aria = t("chat.cost.label", { amount: label });

  return (
    <span
      title={aria}
      className="inline-flex cursor-default items-center font-mono text-xs text-muted-foreground"
    >
      ≈ {label}
    </span>
  );
}

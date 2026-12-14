// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { formatSpendAmount } from "@simmetric-chat/shared/utils/formatSpend";

import type { ChatCostData } from "@/lib/chat-types";

/**
 * The charged amount for one answer. Server truth only: an existing cost whose
 * amount or currency is missing renders the translated N/D rather than
 * vanishing (D-09), so an unpriced run is distinguishable from a run with no
 * cost surface at all. An absent cost object still renders nothing.
 */
export function ChatCostBadge({ cost }: { cost?: ChatCostData | null | undefined }) {
  const { t, i18n } = useTranslation();
  if (!cost) return null;

  const charged = cost.billedCost ?? cost.totalCost;
  const formatted = formatSpendAmount(charged, cost.currency, { locale: i18n.language });
  const label = formatted ?? t("common.notAvailable");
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

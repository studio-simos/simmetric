// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import type { SynthesisBudget } from "@/lib/synthesis-types";

export function SynthesisBudgetBar({ budget }: { budget: SynthesisBudget }) {
  const { t } = useTranslation();
  const items = [
    {
      key: "pagesRead",
      label: t("knowledge.synthesis.detail.budget.pagesRead"),
      value: budget.pagesRead,
    },
    {
      key: "pagesWritten",
      label: t("knowledge.synthesis.detail.budget.pagesWritten"),
      value: budget.pagesWritten,
    },
    {
      key: "tokens",
      label: t("knowledge.synthesis.detail.budget.tokens"),
      value: budget.tokensUsed,
    },
    {
      key: "llmCalls",
      label: t("knowledge.synthesis.detail.budget.llmCalls"),
      value: budget.llmCallsUsed,
    },
  ];

  return (
    <dl className="grid grid-cols-2 gap-3 rounded-xl border p-4 sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.key}>
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="text-lg font-semibold tabular-nums">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

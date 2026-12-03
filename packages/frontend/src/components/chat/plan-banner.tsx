// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ListChecks } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AgentPlan } from "@/lib/chat-types";

/** The agent's plan for the answer being streamed, when the server sends one. */
export function PlanBanner({ plan }: { plan: AgentPlan | null }) {
  const { t } = useTranslation();
  if (!plan) return null;
  return (
    <div className="rounded-xl border bg-surface px-4 py-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {t("chat.plan")}
      </p>
      <p className="mt-1 flex items-center gap-2 text-sm font-medium">
        <ListChecks className="h-4 w-4 text-brand" />
        <span>{plan.goal}</span>
      </p>
      {plan.steps.length > 0 ? (
        <ol className="mt-2 space-y-1 text-xs text-muted-foreground">
          {plan.steps.map((step) => (
            <li key={step.step}>
              {step.step}. {step.action}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

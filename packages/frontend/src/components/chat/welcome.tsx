// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Code2, Lightbulb, Mail, GraduationCap } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SimmetricLogo } from "./simmetric-logo";

const SUGGESTIONS = [
  { icon: Mail, key: "email" },
  { icon: GraduationCap, key: "explain" },
  { icon: Code2, key: "code" },
  { icon: Lightbulb, key: "brainstorm" },
] as const;

export function Welcome({ onPick }: { onPick?: (prompt: string) => void }) {
  const { t } = useTranslation();

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center px-4 py-10">
      <SimmetricLogo className="h-14 w-14 animate-in zoom-in-50 duration-500" iconClassName="h-7 w-7" />
      <h2 className="mt-5 text-center text-2xl font-semibold tracking-tight sm:text-3xl">
        {t("chat.welcome.title")}
      </h2>
      <div className="mt-10 grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
        {SUGGESTIONS.map(({ icon: Icon, key }) => {
          const title = t(`chat.welcome.${key}.title`);
          return (
            <button
              key={key}
              type="button"
              onClick={() => onPick?.(t(`chat.welcome.${key}.prompt`))}
              disabled={!onPick}
              className="group flex items-start gap-3 rounded-2xl border bg-transparent p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:bg-surface disabled:cursor-default disabled:hover:translate-y-0 disabled:hover:bg-transparent animate-in fade-in slide-in-from-bottom-3"
            >
              <Icon className="mt-0.5 h-5 w-5 text-muted-foreground transition-colors group-hover:text-brand" />
              <span>
                <span className="block text-sm font-medium">{title}</span>
                <span className="block text-sm text-muted-foreground">
                  {t(`chat.welcome.${key}.hint`)}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WIDGET_LOCALES, type WidgetFormState } from "@/lib/widgets-detail";

const MAX_QUESTIONS = 10;

/** The suggested questions a visitor sees before typing, per locale. */
export function WidgetQuestionsTab({
  form,
  patch,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
}) {
  const { t } = useTranslation();
  const [locale, setLocale] = useState<string>(form.fallbackLocale);
  const rows = form.suggestedQuestions[locale] ?? [];

  const setRows = (next: string[]) => {
    const cleaned = next.map((row) => row.slice(0, 200));
    patch({ suggestedQuestions: { ...form.suggestedQuestions, [locale]: cleaned } });
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="questions-locale">{t("widgets.form.questionsLocale")}</Label>
        <Select value={locale} onValueChange={setLocale}>
          <SelectTrigger id="questions-locale" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WIDGET_LOCALES.map((code) => (
              <SelectItem key={code} value={code}>
                {t(`widgets.locale.${code}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t("widgets.form.questionsHint")}</p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("widgets.form.questionsEmpty")}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row, index) => (
            <li key={index} className="flex items-center gap-2">
              <Input
                value={row}
                aria-label={t("widgets.form.questionLabel", { number: index + 1 })}
                onChange={(event) => {
                  const next = [...rows];
                  next[index] = event.target.value;
                  setRows(next);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("widgets.form.removeQuestion")}
                onClick={() => setRows(rows.filter((_, position) => position !== index))}
              >
                <X className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={rows.length >= MAX_QUESTIONS}
        onClick={() => setRows([...rows, ""])}
      >
        <Plus className="h-4 w-4" /> {t("widgets.form.addQuestion")}
      </Button>
      <p className="text-xs text-muted-foreground">
        {t("widgets.form.questionsCount", { count: rows.length, max: MAX_QUESTIONS })}
      </p>
    </div>
  );
}

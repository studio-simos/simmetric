// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import type { ChatMemoryMode } from "@simmetric-chat/shared";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { LimitMode, WidgetFormState } from "@/lib/widgets-detail";

/**
 * Two per-widget ceilings. The tri-state is the server's own contract:
 * "default" sends `null` (the instance setting applies), "unlimited" sends
 * `0`, "custom" sends the number.
 */
function LimitField({
  id,
  label,
  hint,
  mode,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  mode: LimitMode;
  value: string;
  onChange: (mode: LimitMode, value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Label htmlFor={`${id}-value`}>{label}</Label>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {(["default", "unlimited", "custom"] as const).map((option) => (
          <label key={option} className="flex items-center gap-1.5">
            <input
              type="radio"
              name={id}
              checked={mode === option}
              onChange={() => onChange(option, value)}
            />
            {t(`widgets.form.limit.${option}`)}
          </label>
        ))}
        {mode === "custom" ? (
          <Input
            id={`${id}-value`}
            inputMode="numeric"
            value={value}
            onChange={(event) => onChange(mode, event.target.value)}
            className="w-24"
          />
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/**
 * Quick 261116-prz: the four-way chat-memory window. Unlike LimitField this is
 * not a tri-state — the server contract is a mode plus a count, where the
 * count exists only for the two time-based modes. The window is CLIENT-side
 * (what the widget restores); the server never deletes the chat row.
 */
function ChatMemoryField({
  form,
  patch,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
}) {
  const { t } = useTranslation();
  const options: Array<{ value: ChatMemoryMode; label: string }> = [
    { value: "never", label: t("widgets.form.chatMemory.never") },
    { value: "hours", label: t("widgets.form.chatMemory.hours") },
    { value: "days", label: t("widgets.form.chatMemory.days") },
    { value: "session", label: t("widgets.form.chatMemory.session") },
  ];
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Label htmlFor="widget-chat-memory-value">{t("widgets.form.chatMemory")}</Label>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {options.map((option) => (
          <label key={option.value} className="flex items-center gap-1.5">
            <input
              type="radio"
              name="widget-chat-memory"
              checked={form.chatMemoryMode === option.value}
              onChange={() => patch({ chatMemoryMode: option.value })}
            />
            {option.label}
          </label>
        ))}
        {form.chatMemoryMode === "hours" || form.chatMemoryMode === "days" ? (
          <Input
            id="widget-chat-memory-value"
            inputMode="numeric"
            value={form.chatMemoryValue}
            onChange={(event) => patch({ chatMemoryValue: event.target.value })}
            className="w-24"
          />
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{t("widgets.form.chatMemoryHint")}</p>
    </div>
  );
}

export function WidgetLimitsTab({
  form,
  patch,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <LimitField
        id="widget-session-limit"
        label={t("widgets.form.sessionLimit")}
        hint={t("widgets.form.sessionLimitHint")}
        mode={form.sessionLimitMode}
        value={form.sessionLimitValue}
        onChange={(mode, value) => patch({ sessionLimitMode: mode, sessionLimitValue: value })}
      />
      <LimitField
        id="widget-rate-limit"
        label={t("widgets.form.rateLimit")}
        hint={t("widgets.form.rateLimitHint")}
        mode={form.rateLimitMode}
        value={form.rateLimitValue}
        onChange={(mode, value) => patch({ rateLimitMode: mode, rateLimitValue: value })}
      />
      <ChatMemoryField form={form} patch={patch} />
    </div>
  );
}

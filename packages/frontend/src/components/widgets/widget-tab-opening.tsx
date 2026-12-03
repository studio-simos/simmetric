// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import type { WidgetFormState } from "@/lib/widgets-detail";
import { SwitchRow, TextAreaField, TextField } from "@/components/ui/form-field";

/**
 * When the widget shows up by itself. Both triggers are independent: the URL
 * patterns and the timer only apply when their toggle is on, and an empty list
 * with the toggle on is a mistake the hint calls out.
 */
export function WidgetOpeningTab({
  form,
  patch,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
}) {
  const { t } = useTranslation();
  const urlEnabled = form.autoOpenUrlPatterns.trim().length > 0;

  return (
    <div className="space-y-4">
      <SwitchRow
        id="widget-open-url"
        label={t("widgets.form.autoOpenByUrl")}
        hint={t("widgets.form.autoOpenByUrlHint")}
        checked={urlEnabled}
        onCheckedChange={(checked) => {
          if (!checked) patch({ autoOpenUrlPatterns: "" });
        }}
      />
      {urlEnabled ? (
        <TextAreaField
          id="widget-url-patterns"
          label={t("widgets.form.urlPatterns")}
          value={form.autoOpenUrlPatterns}
          onChange={(value) => patch({ autoOpenUrlPatterns: value })}
          rows={4}
          mono
          hint={t("widgets.form.urlPatternsHint")}
        />
      ) : null}

      <TextField
        id="widget-auto-open"
        label={t("widgets.form.autoOpenDelay")}
        value={form.autoOpenDelay}
        placeholder={t("widgets.form.autoOpenPlaceholder")}
        onChange={(value) => patch({ autoOpenDelay: value })}
        hint={t("widgets.form.autoOpenHint")}
      />

      <SwitchRow
        id="widget-exit-intent"
        label={t("widgets.form.exitIntent")}
        hint={t("widgets.form.exitIntentHint")}
        checked={form.exitIntentEnabled}
        onCheckedChange={(checked) => patch({ exitIntentEnabled: checked })}
      />
      {form.exitIntentEnabled ? (
        <TextField
          id="widget-exit-cooldown"
          label={t("widgets.form.exitCooldown")}
          value={form.exitIntentCooldownMin}
          onChange={(value) => patch({ exitIntentCooldownMin: value })}
          hint={t("widgets.form.exitCooldownHint")}
        />
      ) : null}

      <TextAreaField
        id="widget-origins"
        label={t("widgets.form.allowedOrigins")}
        value={form.allowedOrigins}
        onChange={(value) => patch({ allowedOrigins: value })}
        rows={3}
        mono
        hint={t("widgets.form.allowedOriginsHint")}
      />
    </div>
  );
}

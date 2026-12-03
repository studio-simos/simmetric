// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import type { WidgetFormState } from "@/lib/widgets-detail";
import { SwitchRow, TextField } from "@/components/ui/form-field";

/**
 * The credits footer shown by the widget (admin only). An enabled footer needs
 * both a label and an http(s) URL — the server rejects a partial blob, so the
 * form asks for both instead of failing at save time.
 */
export function WidgetCreditsTab({
  form,
  patch,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <SwitchRow
        id="widget-credits-enabled"
        label={t("widgets.form.creditsEnabled")}
        hint={t("widgets.form.creditsEnabledHint")}
        checked={form.creditsEnabled}
        onCheckedChange={(checked) => patch({ creditsEnabled: checked })}
      />
      {form.creditsEnabled ? (
        <>
          <TextField
            id="widget-credits-label"
            label={t("widgets.form.creditsLabel")}
            value={form.creditsLabel}
            onChange={(value) => patch({ creditsLabel: value })}
            hint={t("widgets.form.creditsLabelHint")}
          />
          <TextField
            id="widget-credits-url"
            label={t("widgets.form.creditsUrl")}
            value={form.creditsUrl}
            placeholder="https://…"
            onChange={(value) => patch({ creditsUrl: value })}
            mono
          />
        </>
      ) : null}
    </div>
  );
}

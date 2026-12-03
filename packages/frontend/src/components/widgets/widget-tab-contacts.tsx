// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BOOKING_MODES, LEAD_TIMINGS, type WidgetFormState } from "@/lib/widgets-detail";
import { SwitchRow, TextAreaField, TextField } from "@/components/ui/form-field";

export function WidgetContactsTab({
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
        id="widget-lead-capture"
        label={t("widgets.form.leadCapture")}
        hint={t("widgets.form.leadCaptureHint")}
        checked={form.leadCaptureEnabled}
        onCheckedChange={(checked) => patch({ leadCaptureEnabled: checked })}
      />

      {form.leadCaptureEnabled ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="widget-lead-timing">{t("widgets.form.leadTiming")}</Label>
              <Select
                value={form.leadCaptureTiming}
                onValueChange={(value) =>
                  patch({ leadCaptureTiming: value as WidgetFormState["leadCaptureTiming"] })
                }
              >
                <SelectTrigger id="widget-lead-timing" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LEAD_TIMINGS.map((timing) => (
                    <SelectItem key={timing} value={timing}>
                      {t(`widgets.form.leadTiming.${timing}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <TextField
              id="widget-lead-timeout"
              label={t("widgets.form.leadTimeout")}
              value={form.leadCaptureTimeoutSeconds}
              placeholder="30"
              onChange={(value) => patch({ leadCaptureTimeoutSeconds: value })}
              hint={t("widgets.form.leadTimeoutHint")}
            />
          </div>

          <TextField
            id="widget-lead-prompt"
            label={t("widgets.form.leadPrompt")}
            value={form.leadCapturePrompt}
            placeholder={t("widgets.form.leadPromptPlaceholder")}
            onChange={(value) => patch({ leadCapturePrompt: value })}
            hint={t("widgets.form.leadPromptHint")}
          />
        </>
      ) : null}

      <TextField
        id="widget-privacy-url"
        label={t("widgets.form.privacyUrl")}
        value={form.privacyUrl}
        placeholder="https://…/privacy"
        onChange={(value) => patch({ privacyUrl: value })}
        mono
        hint={t("widgets.form.privacyUrlHint")}
      />

      <div className="space-y-1">
        <Label htmlFor="widget-booking-mode">{t("widgets.form.bookingMode")}</Label>
        <Select
          value={form.bookingShowMode}
          onValueChange={(value) =>
            patch({ bookingShowMode: value as WidgetFormState["bookingShowMode"] })
          }
        >
          <SelectTrigger id="widget-booking-mode" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BOOKING_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {t(`widgets.form.bookingMode.${mode}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t("widgets.form.bookingModeHint")}</p>
      </div>

      <div className="space-y-3 rounded-lg border p-3">
        <div>
          <h3 className="text-sm font-medium">{t("widgets.form.contactTitle")}</h3>
          <p className="text-xs text-muted-foreground">{t("widgets.form.contactHint")}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            id="widget-contact-form"
            label={t("widgets.form.contactFormUrl")}
            value={form.contactFormUrl}
            placeholder="https://…/form"
            onChange={(value) => patch({ contactFormUrl: value })}
            mono
          />
          <TextField
            id="widget-contact-booking"
            label={t("widgets.form.contactBookingUrl")}
            value={form.contactBookingUrl}
            placeholder="https://…/booking"
            onChange={(value) => patch({ contactBookingUrl: value })}
            mono
          />
          <TextField
            id="widget-contact-email"
            label={t("widgets.form.contactEmail")}
            value={form.contactEmail}
            placeholder="support@example.com"
            onChange={(value) => patch({ contactEmail: value })}
            mono
          />
          <TextField
            id="widget-contact-url"
            label={t("widgets.form.contactCustomUrl")}
            value={form.contactCustomUrl}
            placeholder="https://…"
            onChange={(value) => patch({ contactCustomUrl: value })}
            mono
          />
          <TextField
            id="widget-contact-label"
            label={t("widgets.form.contactCustomLabel")}
            value={form.contactCustomLabel}
            onChange={(value) => patch({ contactCustomLabel: value })}
          />
        </div>
        <TextAreaField
          id="widget-contact-warning"
          label={t("widgets.form.contactWarning")}
          value={form.contactWarning}
          onChange={(value) => patch({ contactWarning: value })}
          rows={2}
        />
      </div>
    </div>
  );
}

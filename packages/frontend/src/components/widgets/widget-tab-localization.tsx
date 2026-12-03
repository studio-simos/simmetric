// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  EMPTY_LOCALE_TEXTS,
  WIDGET_LOCALES,
  type LocaleTexts,
  type WidgetFormState,
} from "@/lib/widgets-detail";
import { TextAreaField, TextField } from "@/components/ui/form-field";

/**
 * The texts the widget shows, per locale. The top-level welcome/fallback stay
 * the default; a locale entry overrides them for that language only. Empty
 * fields are not stored, so a locale carries only what was actually written.
 */
export function WidgetLocalizationTab({
  form,
  patch,
}: {
  form: WidgetFormState;
  patch: (partial: Partial<WidgetFormState>) => void;
}) {
  const { t } = useTranslation();
  const [locale, setLocale] = useState<string>(form.fallbackLocale);
  const entry: LocaleTexts = form.localizedTexts[locale] ?? EMPTY_LOCALE_TEXTS;

  const update = (field: keyof LocaleTexts, value: string) => {
    patch({
      localizedTexts: {
        ...form.localizedTexts,
        [locale]: { ...entry, [field]: value },
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="widget-fallback-locale">{t("widgets.form.fallbackLocale")}</Label>
          <Select
            value={form.fallbackLocale}
            onValueChange={(value) => patch({ fallbackLocale: value })}
          >
            <SelectTrigger id="widget-fallback-locale" className="w-full">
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
          <p className="text-xs text-muted-foreground">{t("widgets.form.fallbackLocaleHint")}</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="widget-locale">{t("widgets.form.editingLocale")}</Label>
          <Select value={locale} onValueChange={setLocale}>
            <SelectTrigger id="widget-locale" className="w-full">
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
          <p className="text-xs text-muted-foreground">{t("widgets.form.editingLocaleHint")}</p>
        </div>
      </div>

      <TextField
        id="locale-bot-name"
        label={t("widgets.form.botName")}
        value={entry.botName}
        onChange={(value) => update("botName", value)}
      />
      <TextAreaField
        id="locale-welcome"
        label={t("widgets.form.welcomeMessage")}
        value={entry.welcomeMessage}
        onChange={(value) => update("welcomeMessage", value)}
        rows={2}
      />
      <TextAreaField
        id="locale-fallback"
        label={t("widgets.form.fallbackMessage")}
        value={entry.fallbackMessage}
        onChange={(value) => update("fallbackMessage", value)}
        rows={2}
      />
      <TextField
        id="locale-placeholder"
        label={t("widgets.form.placeholder")}
        value={entry.placeholder}
        onChange={(value) => update("placeholder", value)}
      />
      <TextField
        id="locale-pii-consent"
        label={t("widgets.form.piiConsent")}
        value={entry.piiConsent}
        onChange={(value) => update("piiConsent", value)}
      />
      <TextField
        id="locale-lead-prompt"
        label={t("widgets.form.leadPrompt")}
        value={entry.leadPrompt}
        onChange={(value) => update("leadPrompt", value)}
      />
      <TextField
        id="locale-privacy-url"
        label={t("widgets.form.privacyUrl")}
        value={entry.privacyUrl}
        onChange={(value) => update("privacyUrl", value)}
        mono
      />

      <div className="space-y-2 rounded-lg border p-3">
        <p className="text-sm font-medium">{t("widgets.form.localeContacts")}</p>
        <TextField
          id="locale-contact-form"
          label={t("widgets.form.contactFormUrl")}
          value={entry.contactFormUrl}
          onChange={(value) => update("contactFormUrl", value)}
          mono
        />
        <TextField
          id="locale-contact-booking"
          label={t("widgets.form.contactBookingUrl")}
          value={entry.contactBookingUrl}
          onChange={(value) => update("contactBookingUrl", value)}
          mono
        />
        <TextField
          id="locale-contact-email"
          label={t("widgets.form.contactEmail")}
          value={entry.contactEmail}
          onChange={(value) => update("contactEmail", value)}
          mono
        />
        <TextField
          id="locale-contact-custom-url"
          label={t("widgets.form.contactCustomUrl")}
          value={entry.contactCustomUrl}
          onChange={(value) => update("contactCustomUrl", value)}
          mono
        />
        <TextField
          id="locale-contact-custom-label"
          label={t("widgets.form.contactCustomLabel")}
          value={entry.contactCustomLabel}
          onChange={(value) => update("contactCustomLabel", value)}
        />
        <TextAreaField
          id="locale-contact-warning"
          label={t("widgets.form.contactWarning")}
          value={entry.contactWarning}
          onChange={(value) => update("contactWarning", value)}
          rows={2}
        />
      </div>

      <TextAreaField
        id="locale-booking-html"
        label={t("widgets.form.bookingHtml")}
        value={entry.contactBookingHtml}
        onChange={(value) => update("contactBookingHtml", value)}
        rows={6}
        mono
        hint={t("widgets.form.bookingHtmlHint")}
      />
    </div>
  );
}

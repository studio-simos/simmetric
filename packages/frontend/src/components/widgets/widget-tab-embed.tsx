// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  buildEmbedSnippet,
  buildEmbedUrl,
  resolveWidgetServiceUrl,
  type EmbedStyle,
} from "@/lib/embed-snippet";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import type { WidgetFormState } from "@/lib/widgets-detail";
import { useSystemSettings } from "@/queries/use-system-settings";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

/**
 * The snippet the operator copies onto their site. It is built from the form's
 * current values, so the code matches what will be saved — with a note that a
 * widget that is not saved yet cannot be embedded.
 */
export function WidgetEmbedTab({
  form,
  widgetId,
}: {
  form: WidgetFormState;
  /** `null` = the widget has not been created yet. */
  widgetId: string | null;
}) {
  const { t } = useTranslation();
  const settings = useSystemSettings(true);
  const [style, setStyle] = useState<EmbedStyle>("iframe");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const branding = useMemo(() => {
    const map = settingsValueMap(settings.data ?? []);
    const appName = map.get("BRANDING_APP_NAME")?.value.trim() ?? "";
    const color = map.get("BRANDING_PRIMARY_COLOR")?.value.trim() ?? "";
    return { appName: appName === "" ? null : appName, fallbackColor: color === "" ? null : color };
  }, [settings.data]);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const serviceUrl = resolveWidgetServiceUrl(null, origin);
  const isNew = widgetId === null;
  const summary = {
    id: widgetId ?? "WIDGET_ID",
    name: form.name.trim() === "" ? (branding.appName ?? t("app.name")) : form.name.trim(),
    isActive: true,
    position: form.position,
    primaryColor: form.primaryColor.trim() === "" ? null : form.primaryColor.trim(),
    logoUrl: form.logoUrl.trim() === "" ? null : form.logoUrl.trim(),
    botName: form.botName.trim() === "" ? null : form.botName.trim(),
    costAttributionUserId: null,
  };

  const snippet = useMemo(
    () =>
      buildEmbedSnippet({
        style,
        widget: summary,
        serviceUrl,
        appName: branding.appName,
        fallbackColor: branding.fallbackColor,
      }),
    // `summary` is rebuilt every render; its fields are the dependencies.
    // eslint-disable-next-line react-compiler/react-compiler -- exhaustive-deps suppression is intentional; summary is rebuilt per render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      style,
      widgetId,
      form.name,
      form.position,
      form.primaryColor,
      form.logoUrl,
      form.botName,
      serviceUrl,
      branding,
    ],
  );

  const previewUrl =
    widgetId === null
      ? ""
      : buildEmbedUrl({
          widget: summary,
          serviceUrl,
          fallbackColor: branding.fallbackColor,
        });

  useKeyedReset(snippet, () => setCopyState("idle"));

  const copy = async () => {
    try {
      const clipboard = navigator.clipboard as Clipboard | undefined;
      if (!clipboard) throw new Error("clipboard unavailable");
      await clipboard.writeText(snippet);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {isNew ? t("widgets.embed.newHint") : t("widgets.embed.description")}
      </p>

      <div className="flex gap-4">
        {(["iframe", "script"] as const).map((option) => (
          <label key={option} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="widget-form-embed-style"
              checked={style === option}
              onChange={() => setStyle(option)}
            />
            {option === "iframe" ? t("widgets.embed.styleIframe") : t("widgets.embed.styleScript")}
          </label>
        ))}
      </div>

      <pre className="overflow-x-auto rounded-md border bg-background p-4 text-xs whitespace-pre-wrap">
        {snippet}
      </pre>
      <div className="flex items-center gap-3">
        <Button type="button" size="sm" onClick={() => void copy()}>
          {t("widgets.embed.copy")}
        </Button>
        {copyState === "copied" ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("widgets.embed.copied")}
          </p>
        ) : null}
        {copyState === "failed" ? (
          <p role="alert" className="text-xs text-muted-foreground">
            {t("widgets.embed.copyFailed")}
          </p>
        ) : null}
      </div>

      {isNew ? null : (
        <div>
          <p className="mb-1 text-sm font-medium">{t("widgets.embed.preview")}</p>
          {/* The preview is loaded from the admin UI origin, which is not
              necessarily in the widget's allowedOrigins; suppressing the
              referrer makes the request "cannot decide" (allowed), exactly
              like an embedder that sets no-referrer. This keeps the preview
              usable without inventing a bypass flag. */}
          <iframe
            src={previewUrl}
            title={t("widgets.embed.previewTitle", { name: form.name })}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            className="h-[400px] w-full max-w-[400px] rounded-md border"
          />
        </div>
      )}
    </div>
  );
}

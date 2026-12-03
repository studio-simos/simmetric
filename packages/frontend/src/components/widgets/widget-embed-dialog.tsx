// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  buildEmbedSnippet,
  buildEmbedUrl,
  resolveWidgetServiceUrl,
  type EmbedStyle,
} from "@/lib/embed-snippet";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import type { WidgetSummary } from "@/lib/widgets-normalize";
import { useSystemSettings } from "@/queries/use-system-settings";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

type CopyState = "idle" | "copied" | "failed";

/**
 * The embed code for one widget. Branding comes from the installation settings
 * only when they are readable: a value we could not read is left out of the
 * snippet rather than replaced by an invented default.
 */
export function WidgetEmbedDialog({
  widget,
  open,
  onOpenChange,
}: {
  widget: WidgetSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const settings = useSystemSettings(open);
  const [style, setStyle] = useState<EmbedStyle>("iframe");
  const [copyState, setCopyState] = useState<CopyState>("idle");

  const branding = useMemo(() => {
    const map = settingsValueMap(settings.data ?? []);
    const appName = map.get("BRANDING_APP_NAME")?.value.trim() ?? "";
    const color = map.get("BRANDING_PRIMARY_COLOR")?.value.trim() ?? "";
    return { appName: appName === "" ? null : appName, fallbackColor: color === "" ? null : color };
  }, [settings.data]);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const serviceUrl = resolveWidgetServiceUrl(null, origin);
  const summary = widget;

  const snippet =
    summary === null
      ? ""
      : buildEmbedSnippet({
          style,
          widget: summary,
          serviceUrl,
          appName: branding.appName,
          fallbackColor: branding.fallbackColor,
        });

  const previewUrl =
    summary === null
      ? ""
      : buildEmbedUrl({
          widget: summary,
          serviceUrl,
          fallbackColor: branding.fallbackColor,
        });

  useKeyedReset(snippet, () => setCopyState("idle"));

  const copy = async () => {
    if (snippet === "") return;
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("widgets.embed.title", { name: widget?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("widgets.embed.description")}</DialogDescription>
        </DialogHeader>

        {summary === null ? null : (
          <div className="space-y-4">
            <div className="flex gap-4">
              {(["iframe", "script"] as const).map((option) => (
                <label key={option} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="widget-embed-style"
                    checked={style === option}
                    onChange={() => setStyle(option)}
                  />
                  {option === "iframe"
                    ? t("widgets.embed.styleIframe")
                    : t("widgets.embed.styleScript")}
                </label>
              ))}
            </div>

            <div>
              <p className="mb-1 text-sm font-medium">{t("widgets.embed.codeLabel")}</p>
              <pre className="overflow-x-auto rounded-md border bg-background p-4 text-xs whitespace-pre-wrap">
                {snippet}
              </pre>
              <div className="mt-2 flex items-center gap-3">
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
              {!widget?.isActive ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("widgets.embed.inactiveHint")}
                </p>
              ) : null}
            </div>

            {style === "iframe" ? (
              <div>
                <p className="mb-1 text-sm font-medium">{t("widgets.embed.preview")}</p>
                {/* The preview is loaded from the admin UI origin, which is not
                    necessarily in the widget's allowedOrigins; suppressing the
                    referrer makes the request "cannot decide" (allowed),
                    exactly like an embedder that sets no-referrer. This keeps
                    the preview usable without inventing a bypass flag. */}
                <iframe
                  src={previewUrl}
                  title={t("widgets.embed.previewTitle", { name: widget?.name ?? "" })}
                  sandbox="allow-scripts allow-forms"
                  referrerPolicy="no-referrer"
                  className="h-[400px] w-full max-w-[400px] rounded-md border"
                />
              </div>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

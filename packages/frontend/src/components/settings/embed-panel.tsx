// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  buildEmbedSnippet,
  buildEmbedUrl,
  resolveWidgetServiceUrl,
  type EmbedStyle,
} from "@/lib/embed-snippet";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { useMe } from "@/queries/use-auth";
import { useSystemSettings } from "@/queries/use-system-settings";
import { useWidgets } from "@/queries/use-widgets";
import { NativeSelect } from "@/components/ui/native-select";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

const ADMIN_PERMISSION = "admin:settings";

type CopyState = "idle" | "copied" | "failed";

/**
 * Settings → Embed. The section generates a snippet; it never writes, so it
 * needs no license flag: `GET /widgets` is the one widget route that stays open
 * on Community (every non-GET answers 402 without `widget_enabled`).
 *
 * The branding comes from the settings only when they are readable: an app
 * name or a global colour we could not read is left out of the snippet rather
 * than replaced with a default that would misname the installation.
 */
export function EmbedPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const widgetsQuery = useWidgets(isAdmin);
  const settingsQuery = useSystemSettings(isAdmin);

  const [selectedId, setSelectedId] = useState("");
  const [style, setStyle] = useState<EmbedStyle>("iframe");
  const [copyState, setCopyState] = useState<CopyState>("idle");

  const branding = useMemo(() => {
    const map = settingsValueMap(settingsQuery.data ?? []);
    const appName = map.get("BRANDING_APP_NAME")?.value.trim() ?? "";
    const fallbackColor = map.get("BRANDING_PRIMARY_COLOR")?.value.trim() ?? "";
    return {
      appName: appName === "" ? null : appName,
      fallbackColor: fallbackColor === "" ? null : fallbackColor,
    };
  }, [settingsQuery.data]);

  const read = widgetsQuery.data;
  const widgets = read?.widgets ?? [];
  const selected = widgets.find((widget) => widget.id === selectedId) ?? null;
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const serviceUrl = resolveWidgetServiceUrl(null, origin);
  const snippet = selected
    ? buildEmbedSnippet({
        style,
        widget: selected,
        serviceUrl,
        appName: branding.appName,
        fallbackColor: branding.fallbackColor,
      })
    : "";
  const previewUrl = selected
    ? buildEmbedUrl({
        widget: selected,
        serviceUrl,
        fallbackColor: branding.fallbackColor,
      })
    : "";

  // A copy notice describes the snippet that was on screen. When that text
  // changes — a rename, a branding value arriving late, a refetch — the notice
  // would be about something else, so it goes away.
  useKeyedReset(snippet, () => setCopyState("idle"));

  // A selection that no longer names a widget is not a selection: clearing it
  // keeps the stored id from silently re-selecting a widget that comes back.
  const widgetIds = read?.widgets.map((widget) => widget.id).join(",") ?? "";
  useKeyedReset(widgetIds, () => {
    if (selectedId !== "" && !read?.widgets.some((widget) => widget.id === selectedId)) {
      setSelectedId("");
    }
  });

  if (me.isLoading || (isAdmin && (widgetsQuery.isLoading || settingsQuery.isLoading))) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.embed.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  if (widgetsQuery.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.embed.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void widgetsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (read === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.embed.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void widgetsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  if (read === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (widgets.length === 0) {
    // An array the normalizer rejected row by row is not an empty list: the
    // server did return widgets, and saying "create one" would invite a
    // duplicate.
    return (
      <p className="text-sm text-muted-foreground">
        {read.skipped > 0
          ? t("settings.embed.allUnreadable", { count: read.skipped })
          : t("settings.embed.empty")}
      </p>
    );
  }

  const copy = async () => {
    if (snippet === "") return;
    try {
      const clipboard = navigator.clipboard as Clipboard | undefined;
      // A browser that refuses the clipboard is an outcome, not a success.
      if (!clipboard) throw new Error("clipboard unavailable");
      await clipboard.writeText(snippet);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("settings.embed.hint")}</p>

      <div>
        <label htmlFor="embed-widget" className="mb-1 block text-sm font-medium">
          {t("settings.embed.widgetLabel")}
        </label>
        <NativeSelect
          id="embed-widget"
          value={selected ? selectedId : ""}
          onChange={(event) => setSelectedId(event.target.value)}
          className="w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="">{t("settings.embed.selectWidget")}</option>
          {widgets.map((widget) => (
            <option key={widget.id} value={widget.id}>
              {widget.isActive ? widget.name : `${widget.name} (${t("settings.embed.inactive")})`}
            </option>
          ))}
        </NativeSelect>
      </div>

      {read.skipped > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("settings.embed.skipped", { count: read.skipped })}
        </p>
      ) : null}

      {selected ? (
        <>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">{t("settings.embed.styleLabel")}</legend>
            <div className="flex gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="embed-style"
                  checked={style === "iframe"}
                  onChange={() => setStyle("iframe")}
                />
                {t("settings.embed.styleIframe")}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="embed-style"
                  checked={style === "script"}
                  onChange={() => setStyle("script")}
                />
                {t("settings.embed.styleScript")}
              </label>
            </div>
          </fieldset>

          <div>
            <p className="mb-1 text-sm font-medium">{t("settings.embed.codeLabel")}</p>
            <pre
              data-testid="embed-snippet"
              className="overflow-x-auto whitespace-pre-wrap rounded-md border border-input bg-background p-4 text-xs"
            >
              {snippet}
            </pre>
            <div className="mt-2 flex items-center gap-3">
              <Button type="button" size="sm" onClick={() => void copy()}>
                {t("settings.embed.copy")}
              </Button>
              {copyState === "copied" ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {t("settings.embed.copied")}
                </p>
              ) : null}
              {copyState === "failed" ? (
                <p role="alert" className="text-xs text-muted-foreground">
                  {t("settings.embed.copyFailed")}
                </p>
              ) : null}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t("settings.embed.pasteHint")}</p>
          </div>

          {style === "iframe" ? (
            <div>
              <p className="mb-1 text-sm font-medium">{t("settings.embed.preview")}</p>
              <iframe
                src={previewUrl}
                title={t("settings.embed.previewTitle", { name: selected.name })}
                sandbox="allow-scripts allow-forms"
                className="h-[400px] w-full max-w-[400px] rounded-md border border-input"
              />
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

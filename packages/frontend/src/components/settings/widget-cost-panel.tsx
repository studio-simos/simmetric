// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useMe } from "@/queries/use-auth";
import { useLicenseFeature } from "@/queries/use-license-feature";
import { useWidgets } from "@/queries/use-widgets";
import { useUpdateWidgetAttribution, useWidgetUserSearch } from "@/queries/use-widget-attribution";
import { NativeSelect } from "@/components/ui/native-select";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { LicenseOffNotice } from "./license-off-notice";

const ADMIN_PERMISSION = "admin:settings";
const SEARCH_PERMISSION = "widget:manage";
/** The select's sentinel: it maps to `null`, the server's default resolution. */
const DEFAULT_SENTINEL = "__default__";

type Outcome = "idle" | "saved" | "unknown" | "failed" | "license" | "forbidden" | "rejected";

interface Pick {
  id: string;
  username: string;
}

/**
 * The draft choice. `untouched` keeps the stored value; `default` explicitly
 * asks for `null` — the two must stay apart, or re-selecting "Default" would
 * collapse back onto the stored id.
 */
type Choice = { kind: "untouched" } | { kind: "default" } | { kind: "user"; pick: Pick };

/**
 * Settings → Attribuzione spese widget. The read is open (`GET /widgets`); the
 * write needs the `widget_enabled` licence flag AND `admin:settings` on the
 * server. The flag is read before the form is shown: rendering an editor that
 * could only ever answer 402 would be the same lie, told earlier.
 *
 * `widget:manage` gates only the user search, so an administrator without it
 * can still restore the default — the editor stays, the search does not.
 */
export function WidgetCostPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const permissions = me.data?.permissions ?? [];
  const isAdmin = permissions.includes(ADMIN_PERMISSION);
  const canSearch = permissions.includes(SEARCH_PERMISSION);

  const widgetsQuery = useWidgets(isAdmin);
  const licenseQuery = useLicenseFeature("widget_enabled", isAdmin);

  const [selectedId, setSelectedId] = useState("");
  const [choice, setChoice] = useState<Choice>({ kind: "untouched" });
  const [query, setQuery] = useState("");
  const [outcome, setOutcome] = useState<Outcome>("idle");

  const widgets = widgetsQuery.data?.widgets ?? [];
  const selected = widgets.find((widget) => widget.id === selectedId) ?? null;
  const widgetEnabled = licenseQuery.data ?? null;
  const searchEnabled = isAdmin && widgetEnabled === true && canSearch && selected !== null;
  const usersQuery = useWidgetUserSearch(query, searchEnabled);
  const update = useUpdateWidgetAttribution();

  const selectedIdRef = useRef(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // A selection that no longer names a widget is not a selection: drop the
  // whole draft with it, so a widget that comes back does not restore a choice
  // nobody made any more.
  const widgetIds = widgetsQuery.data?.widgets.map((widget) => widget.id).join(",") ?? "";
  useKeyedReset(widgetIds, () => {
    if (
      selectedId !== "" &&
      !widgetsQuery.data?.widgets.some((widget) => widget.id === selectedId)
    ) {
      setSelectedId("");
      setChoice({ kind: "untouched" });
      setQuery("");
      setOutcome("idle");
    }
  });

  if (me.isLoading || (isAdmin && (widgetsQuery.isLoading || licenseQuery.isLoading))) {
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
        <p className="text-sm text-muted-foreground">{t("settings.widgetCost.sessionError")}</p>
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
        <p className="text-sm text-muted-foreground">{t("settings.widgetCost.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void widgetsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const read = widgetsQuery.data;
  if (read === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.widgetCost.unreadable")}</p>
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

  if (read.widgets.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {read.skipped > 0
          ? t("settings.widgetCost.allUnreadable", { count: read.skipped })
          : t("settings.widgetCost.empty")}
      </p>
    );
  }

  const stored = selected?.costAttributionUserId ?? null;
  const storedChoice = stored ?? DEFAULT_SENTINEL;
  const effective =
    choice.kind === "untouched"
      ? storedChoice
      : choice.kind === "default"
        ? DEFAULT_SENTINEL
        : choice.pick.id;
  const unchanged = effective === storedChoice;
  const candidates = usersQuery.data ?? [];
  const storedOutsideProbe =
    stored !== null && !candidates.some((candidate) => candidate.id === stored);
  const anchoredPick =
    choice.kind === "user" && !candidates.some((candidate) => candidate.id === choice.pick.id)
      ? choice.pick
      : null;
  const editorAvailable = widgetEnabled === true;

  const selectWidget = (id: string) => {
    selectedIdRef.current = id;
    setSelectedId(id);
    setChoice({ kind: "untouched" });
    setQuery("");
    setOutcome("idle");
  };

  const save = async () => {
    if (!selected || unchanged || update.isPending) return;
    const targetId = selected.id;
    setOutcome("idle");
    try {
      const { confirmed } = await update.mutateAsync({
        id: targetId,
        userId: effective === DEFAULT_SENTINEL ? null : effective,
      });
      if (selectedIdRef.current === targetId) setOutcome(confirmed ? "saved" : "unknown");
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 402) {
          // The licence was on when we read it and is off now: re-read it
          // rather than leaving an editor the server keeps refusing.
          void licenseQuery.refetch();
          if (selectedIdRef.current === targetId) setOutcome("license");
        } else if (error.status === 400) {
          if (selectedIdRef.current === targetId) setOutcome("rejected");
        } else if (error.status === 403) {
          if (selectedIdRef.current === targetId) setOutcome("forbidden");
        } else if (selectedIdRef.current === targetId) {
          setOutcome("failed");
        }
      } else if (selectedIdRef.current === targetId) {
        // Not an HTTP answer: the write may or may not have landed.
        setOutcome("unknown");
      }
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("settings.widgetCost.hint")}</p>

      <div>
        <label htmlFor="widget-cost-widget" className="mb-1 block text-sm font-medium">
          {t("settings.widgetCost.widgetLabel")}
        </label>
        <NativeSelect
          id="widget-cost-widget"
          value={selected ? selectedId : ""}
          disabled={update.isPending}
          onChange={(event) => selectWidget(event.target.value)}
          className="w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="">{t("settings.widgetCost.selectWidget")}</option>
          {widgets.map((widget) => (
            <option key={widget.id} value={widget.id}>
              {widget.name}
            </option>
          ))}
        </NativeSelect>
      </div>

      {read.skipped > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("settings.widgetCost.skipped", { count: read.skipped })}
        </p>
      ) : null}

      {selected ? (
        <>
          <div>
            <p className="text-sm font-medium">{t("settings.widgetCost.currentLabel")}</p>
            <p data-testid="widget-cost-current" className="text-sm text-muted-foreground">
              {stored === null ? t("settings.widgetCost.defaultValue") : `#${stored.slice(0, 8)}…`}
            </p>
          </div>

          {widgetEnabled === false ? (
            <LicenseOffNotice messageKey="settings.widgetCost.licenseOff" />
          ) : null}
          {widgetEnabled === null && licenseQuery.isError ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-muted-foreground">
                {t("settings.widgetCost.licenseError")}
              </p>
              <Button type="button" size="sm" onClick={() => void licenseQuery.refetch()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : null}
          {widgetEnabled === null && !licenseQuery.isError ? (
            <p className="text-sm text-muted-foreground">
              {t("settings.widgetCost.licenseUnknown")}
            </p>
          ) : null}

          {editorAvailable ? (
            <>
              {canSearch ? (
                <>
                  <div>
                    <label htmlFor="widget-cost-search" className="mb-1 block text-sm font-medium">
                      {t("settings.widgetCost.searchLabel")}
                    </label>
                    <input
                      id="widget-cost-search"
                      type="search"
                      value={query}
                      maxLength={100}
                      placeholder={t("settings.widgetCost.searchPlaceholder")}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setOutcome("idle");
                      }}
                      className="w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 text-sm"
                    />
                  </div>

                  {usersQuery.isError ? (
                    usersQuery.error.status === 403 ? (
                      <p className="text-xs text-muted-foreground">
                        {t("settings.widgetCost.searchPermission")}
                      </p>
                    ) : (
                      <div className="flex items-center gap-3">
                        <p className="text-xs text-muted-foreground">
                          {t("settings.widgetCost.searchFailed")}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void usersQuery.refetch()}
                        >
                          {t("common.retry")}
                        </Button>
                      </div>
                    )
                  ) : null}
                  {usersQuery.data === null ? (
                    <p className="text-xs text-muted-foreground">
                      {t("settings.widgetCost.searchUnreadable")}
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("settings.widgetCost.searchPermission")}
                </p>
              )}

              <div>
                <label htmlFor="widget-cost-user" className="mb-1 block text-sm font-medium">
                  {t("settings.widgetCost.userLabel")}
                </label>
                <NativeSelect
                  id="widget-cost-user"
                  value={effective}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === DEFAULT_SENTINEL) {
                      setChoice({ kind: "default" });
                    } else if (value === stored) {
                      setChoice({ kind: "untouched" });
                    } else {
                      const candidate = candidates.find((entry) => entry.id === value);
                      setChoice(
                        candidate
                          ? {
                              kind: "user",
                              pick: { id: candidate.id, username: candidate.username },
                            }
                          : { kind: "untouched" },
                      );
                    }
                    setOutcome("idle");
                  }}
                  className="w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value={DEFAULT_SENTINEL}>{t("settings.widgetCost.defaultOption")}</option>
                  {storedOutsideProbe ? (
                    <option value={stored}>#{stored.slice(0, 8)}…</option>
                  ) : null}
                  {anchoredPick ? (
                    <option value={anchoredPick.id}>@{anchoredPick.username}</option>
                  ) : null}
                  {candidates.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      @{candidate.username}
                    </option>
                  ))}
                </NativeSelect>
              </div>

              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  size="sm"
                  disabled={unchanged || update.isPending}
                  onClick={() => void save()}
                >
                  {update.isPending
                    ? t("settings.widgetCost.saving")
                    : t("settings.widgetCost.save")}
                </Button>
                {outcome === "saved" ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    {t("settings.widgetCost.saved")}
                  </p>
                ) : null}
                {outcome === "unknown" ? (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {t("settings.widgetCost.unknown")}
                  </p>
                ) : null}
                {outcome === "license" ? (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {t("settings.widgetCost.licenseOnSave")}
                  </p>
                ) : null}
                {outcome === "forbidden" ? (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {t("settings.widgetCost.forbidden")}
                  </p>
                ) : null}
                {outcome === "rejected" ? (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {t("settings.widgetCost.rejected")}
                  </p>
                ) : null}
                {outcome === "failed" ? (
                  <p role="alert" className="text-xs text-muted-foreground">
                    {t("settings.widgetCost.saveFailed")}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

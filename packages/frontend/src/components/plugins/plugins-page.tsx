// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, KeyRound, Power, PowerOff, RotateCw, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ApiError } from "@/lib/api";
import { canManageLicense, canUninstall, isManageable } from "@/lib/plugin-normalize";
import type { PluginRow } from "@/lib/plugin-types";
import { useMe } from "@/queries/use-auth";
import {
  usePlugins,
  useRestartServer,
  useTogglePlugin,
  useUninstallPlugin,
  useUploadPlugin,
} from "@/queries/use-plugins";
import { PluginLicenseDialog } from "./plugin-license-dialog";

const MANAGE_PERMISSION = "plugins:manage";

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "loaded") return "default";
  if (status === "failed") return "destructive";
  if (status === "disabled") return "outline";
  return "secondary";
}

function failureText(error: unknown, t: (key: string) => string, prefix: string): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return t("plugins.forbidden");
    if (error.status === 409) return t(`${prefix}.conflict`);
    if (error.status === 402) return t(`${prefix}.licenseRequired`);
    if (error.status === 400) return t(`${prefix}.rejected`);
  }
  return t(`${prefix}.failed`);
}

/** Strumenti → Plugin: what is installed, what is loaded, and what is licensed. */
export function PluginsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const permitted = (me.data?.permissions ?? []).includes(MANAGE_PERMISSION);
  const query = usePlugins(me.isSuccess && permitted);
  const toggle = useTogglePlugin();
  const upload = useUploadPlugin();
  const remove = useUninstallPlugin();
  const restart = useRestartServer();
  const fileInput = useRef<HTMLInputElement>(null);

  const [licenseFor, setLicenseFor] = useState<PluginRow | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<PluginRow | null>(null);
  const [restartOpen, setRestartOpen] = useState(false);
  const [restartSent, setRestartSent] = useState(false);

  const list = query.data;
  const plugins = list?.plugins ?? [];
  const busy = toggle.isPending || remove.isPending || upload.isPending || restart.isPending;

  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      await upload.mutateAsync(file);
      toast.success(t("plugins.upload.installed", { name: file.name }));
    } catch (error) {
      toast.error(failureText(error, t, "plugins.upload"));
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const doToggle = async (plugin: PluginRow) => {
    try {
      await toggle.mutateAsync({ id: plugin.id, enabled: !plugin.enabled });
      toast.success(
        plugin.enabled
          ? t("plugins.toggle.disabled", { name: plugin.displayName ?? plugin.packageName })
          : t("plugins.toggle.enabled", { name: plugin.displayName ?? plugin.packageName }),
      );
    } catch (error) {
      toast.error(failureText(error, t, "plugins.toggle"));
    }
  };

  const doUninstall = async () => {
    const plugin = pendingUninstall;
    setPendingUninstall(null);
    if (!plugin) return;
    try {
      await remove.mutateAsync({ id: plugin.id });
      toast.success(
        t("plugins.uninstall.done", { name: plugin.displayName ?? plugin.packageName }),
      );
    } catch (error) {
      toast.error(failureText(error, t, "plugins.uninstall"));
    }
  };

  const doRestart = async () => {
    setRestartOpen(false);
    try {
      await restart.mutateAsync();
      setRestartSent(true);
    } catch {
      // A connection dropped mid-response is the expected shape here: the
      // process is going down, so "sent" is the only honest report either way.
      setRestartSent(true);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("plugins.title") }]} />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-4xl space-y-5 px-4 pb-14">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="max-w-2xl text-sm text-muted-foreground">{t("plugins.subtitle")}</p>
            {list ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {list.restartMode === "supervisor"
                  ? t("plugins.restartMode.supervisor")
                  : t("plugins.restartMode.manual")}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(event) => void onUpload(event.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              disabled={!permitted || busy}
              onClick={() => fileInput.current?.click()}
            >
              <Upload className="h-4 w-4" /> {t("plugins.upload.button")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!permitted || busy}
              onClick={() => setRestartOpen(true)}
            >
              <RotateCw className="h-4 w-4" /> {t("plugins.restart.button")}
            </Button>
          </div>
        </div>

        {restartSent ? (
          <p role="status" className="rounded-lg border border-border px-3 py-2 text-sm">
            {t("plugins.restart.sent")}
          </p>
        ) : null}

        {me.isLoading ? (
          <Skeleton className="h-28 w-full" />
        ) : me.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("plugins.sessionError")}</p>
            <Button type="button" size="sm" onClick={() => void me.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : !permitted ? (
          <p className="text-sm text-muted-foreground">{t("plugins.permission")}</p>
        ) : query.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : query.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              {query.error instanceof ApiError && query.error.status === 403
                ? t("plugins.forbidden")
                : t("plugins.loadError")}
            </p>
            <Button type="button" size="sm" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : plugins.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t("plugins.empty")}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border">
            {plugins.map((plugin) => {
              const name = plugin.displayName ?? plugin.packageName;
              return (
                <li key={plugin.id} className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{name}</span>
                    <span className="text-xs text-muted-foreground">{plugin.packageName}</span>
                    {plugin.version ? (
                      <span className="text-xs text-muted-foreground">v{plugin.version}</span>
                    ) : null}
                    <Badge variant="outline">
                      {plugin.source === "native"
                        ? t("plugins.source.native")
                        : t("plugins.source.managed")}
                    </Badge>
                    <Badge variant={statusVariant(plugin.status)}>
                      {t(`plugins.status.${plugin.status}`, { defaultValue: plugin.status })}
                    </Badge>
                    {canManageLicense(plugin) ? (
                      <Badge
                        variant={plugin.licenseStatus === "verified" ? "secondary" : "outline"}
                      >
                        {plugin.licenseStatus === "verified"
                          ? t("plugins.license.badgeVerified")
                          : t("plugins.license.badgeMissing")}
                      </Badge>
                    ) : null}
                  </div>

                  {plugin.lastError ? (
                    <p className="flex items-start gap-1.5 text-xs text-destructive">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="break-all">{plugin.lastError}</span>
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2">
                    {isManageable(plugin) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void doToggle(plugin)}
                      >
                        {plugin.enabled ? (
                          <>
                            <PowerOff className="h-3.5 w-3.5" /> {t("plugins.toggle.disable")}
                          </>
                        ) : (
                          <>
                            <Power className="h-3.5 w-3.5" /> {t("plugins.toggle.enable")}
                          </>
                        )}
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {t("plugins.nativeHint")}
                      </span>
                    )}

                    {canManageLicense(plugin) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setLicenseFor(plugin)}
                      >
                        <KeyRound className="h-3.5 w-3.5" /> {t("plugins.license.button")}
                      </Button>
                    ) : null}

                    {canUninstall(plugin) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setPendingUninstall(plugin)}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> {t("plugins.uninstall.button")}
                      </Button>
                    ) : isManageable(plugin) && plugin.enabled ? (
                      <span className="text-xs text-muted-foreground">
                        {t("plugins.uninstall.disableFirst")}
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      {licenseFor ? (
        <PluginLicenseDialog
          pluginId={licenseFor.id}
          pluginName={licenseFor.displayName ?? licenseFor.packageName}
          open
          onOpenChange={(open) => {
            if (!open) setLicenseFor(null);
          }}
        />
      ) : null}

      <AlertDialog
        open={pendingUninstall !== null}
        onOpenChange={(open) => !open && setPendingUninstall(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("plugins.uninstall.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("plugins.uninstall.confirmBody", {
                name: pendingUninstall?.displayName ?? pendingUninstall?.packageName ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void doUninstall()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("plugins.uninstall.button")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={restartOpen} onOpenChange={setRestartOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("plugins.restart.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("plugins.restart.confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void doRestart()}>
              {t("plugins.restart.button")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

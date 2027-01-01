// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Search, Store, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { MCP_CATEGORY_IDS } from "@simmetric-chat/shared/constants/mcpCategories";
import type { McpCategoryId } from "@simmetric-chat/shared/constants/mcpCategories";

import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { availabilityVariant, catalogCategories, filterCatalog } from "@/lib/marketplace-normalize";
import type { MarketplaceEntry } from "@/lib/marketplace-types";
import { MarketplaceInstallDialog } from "@/components/marketplace/marketplace-install-dialog";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { useMe } from "@/queries/use-auth";
import {
  useDeleteMarketplaceEntry,
  useInstallMarketplaceEntry,
  useMarketplaceCatalog,
  useUninstallMarketplaceEntry,
} from "@/queries/use-marketplace";
import { useWorkspaces } from "@/queries/use-workspaces";
const ADMIN_PERMISSION = "admin:settings";

/** A status line for the outcomes the server distinguishes. */
function failureKey(error: unknown, prefix: string): string {
  // Phase 293 (MCP-03, D-14): the server's 409 gate for a non-available entry
  // carries this machine-readable code — map it before the status arms.
  if (error instanceof ApiError && error.code === "provider_unavailable") {
    return "marketplace.toast.install.unavailable";
  }
  if (error instanceof ApiError) {
    if (error.status === 409) return `${prefix}.conflict`;
    if (error.status === 403) return `${prefix}.forbidden`;
    if (error.status === 404) return `${prefix}.missing`;
  }
  return `${prefix}.failed`;
}

function tierVariant(tier: string): "default" | "secondary" | "outline" {
  if (tier === "official") return "default";
  if (tier === "verified_community") return "secondary";
  return "outline";
}

function healthVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "healthy") return "secondary";
  if (status === "down") return "destructive";
  return "outline";
}

/**
 * Strumenti → MCP Marketplace. The catalog is browsable by everyone; install,
 * uninstall, create and delete are admin actions on the server, so the page
 * only offers them to an administrator and never pretends otherwise.
 */
export function MarketplacePage() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const workspacesQuery = useWorkspaces();
  const workspaces = useMemo(() => workspacesQuery.data ?? [], [workspacesQuery.data]);
  const { workspaceId } = useCurrentWorkspace(workspaces);
  const catalog = useMarketplaceCatalog(workspaceId, me.isSuccess);
  const install = useInstallMarketplaceEntry();
  const uninstall = useUninstallMarketplaceEntry();
  const remove = useDeleteMarketplaceEntry();

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<McpCategoryId | null>(null);
  const [pendingInstall, setPendingInstall] = useState<MarketplaceEntry | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<MarketplaceEntry | null>(null);
  const [pendingDelete, setPendingDelete] = useState<MarketplaceEntry | null>(null);

  const entries = catalog.data ?? [];
  const categories = catalogCategories(entries);
  const visible = filterCatalog(entries, query, category);
  const sections = MCP_CATEGORY_IDS.map((id) => ({
    id,
    entries: visible.filter((entry) => entry.categoryId === id),
  })).filter((section) => section.entries.length > 0);
  const workspaceName = workspaces.find((workspace) => workspace.id === workspaceId)?.name ?? null;

  // quick 261117-stu: the install confirmation dialog also prompts for a static
  // entry's write-only credential.
  const confirmInstall = async (credential?: string) => {
    const entry = pendingInstall;
    if (!entry || !workspaceId) return;
    try {
      await install.mutateAsync({
        entryId: entry.id,
        workspaceId,
        ...(credential !== undefined ? { credential } : {}),
      });
      toast.success(
        entry.authType === "oauth"
          ? t("marketplace.toast.installedOauth", { name: entry.name })
          : t("marketplace.toast.installed", { name: entry.name }),
      );
    } catch (error) {
      toast.error(t(failureKey(error, "marketplace.toast.install")));
    } finally {
      setPendingInstall(null);
    }
  };

  const doUninstall = async () => {
    const entry = pendingUninstall;
    setPendingUninstall(null);
    if (!entry || !workspaceId) return;
    try {
      await uninstall.mutateAsync({ entryId: entry.id, workspaceId });
      toast.success(t("marketplace.toast.uninstalled", { name: entry.name }));
    } catch (error) {
      toast.error(t(failureKey(error, "marketplace.toast.uninstall")));
    }
  };

  const doDelete = async () => {
    const entry = pendingDelete;
    setPendingDelete(null);
    if (!entry) return;
    try {
      await remove.mutateAsync({ entryId: entry.id });
      toast.success(t("marketplace.toast.deleted", { name: entry.name }));
    } catch (error) {
      toast.error(t(failureKey(error, "marketplace.toast.delete")));
    }
  };

  const busy = install.isPending || uninstall.isPending || remove.isPending;

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <PageBreadcrumbs items={[{ label: t("marketplace.title") }]} />
      </PageHeader>

      <div className="mx-auto w-full max-w-5xl space-y-5 px-4 pt-4 pb-14">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="max-w-2xl text-sm text-muted-foreground">{t("marketplace.subtitle")}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {workspaceName
                ? t("marketplace.workspaceHint", { workspace: workspaceName })
                : t("marketplace.workspaceMissing")}
            </p>
          </div>
          {isAdmin ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" variant="secondary">
                <Link to="/mcp-connections" data-testid="marketplace-connections-cta">
                  {t("marketplace.connectionsLink")}
                </Link>
              </Button>
              <Button asChild type="button">
                <Link to="/mcp-marketplace/new">{t("marketplace.create.open")}</Link>
              </Button>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("marketplace.search")}
              aria-label={t("marketplace.search")}
              className="pl-9"
            />
          </div>
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label={t("marketplace.categoriesFilter")}
          >
            <Button
              type="button"
              size="sm"
              variant={category === null ? "secondary" : "ghost"}
              onClick={() => setCategory(null)}
            >
              {t("marketplace.allCategories")}
            </Button>
            {categories.map((item) => (
              <Button
                key={item}
                type="button"
                size="sm"
                variant={category === item ? "secondary" : "ghost"}
                onClick={() => setCategory(item)}
              >
                {t(`marketplace.category.${item}`, { defaultValue: item })}
              </Button>
            ))}
          </div>
        </div>

        {me.isLoading || catalog.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="grid gap-3 sm:grid-cols-2">
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-36 w-full" />
          </div>
        ) : me.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("marketplace.sessionError")}</p>
            <Button type="button" size="sm" onClick={() => void me.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : catalog.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("marketplace.loadError")}</p>
            <Button type="button" size="sm" onClick={() => void catalog.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {t("marketplace.empty")}
          </p>
        ) : visible.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {t("marketplace.noMatch")}
          </p>
        ) : (
          <div className="space-y-6">
            {sections.map((section) => (
              <section
                key={section.id}
                aria-labelledby={`marketplace-category-${section.id}`}
                className="space-y-2"
              >
                <h2
                  id={`marketplace-category-${section.id}`}
                  className="break-words text-sm font-semibold"
                >
                  {t(`marketplace.category.${section.id}`, { defaultValue: section.id })}
                </h2>
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {section.entries.map((entry) => {
                    const available = entry.availabilityStatus === "available";
                    const legacyRaw =
                      entry.categoryId === "other" &&
                      entry.categoryRaw !== null &&
                      entry.categoryRaw !== "other";
                    return (
                      <li
                        key={entry.id}
                        className="flex min-w-0 flex-col gap-3 rounded-2xl border p-4"
                      >
                        <div className="flex items-start gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary">
                            <Store className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Link
                                to="/mcp-marketplace/$entryId"
                                params={{ entryId: entry.id }}
                                className="truncate text-sm font-medium hover:underline"
                              >
                                {entry.name}
                              </Link>
                              {entry.isInstalled ? (
                                <Badge variant="secondary">
                                  {t("marketplace.installedBadge")}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                              {entry.description ?? t("marketplace.noDescription")}
                            </p>
                            {!available && entry.availabilityNote ? (
                              <p
                                id={`marketplace-availability-${entry.id}`}
                                className="break-words text-xs text-muted-foreground"
                              >
                                {entry.availabilityNote}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={tierVariant(entry.verificationTier)}>
                            {t(`marketplace.tier.${entry.verificationTier}`, {
                              defaultValue: entry.verificationTier,
                            })}
                          </Badge>
                          <Badge variant={healthVariant(entry.healthStatus)}>
                            {t(`marketplace.health.${entry.healthStatus}`, {
                              defaultValue: entry.healthStatus,
                            })}
                          </Badge>
                          {entry.authType === "oauth" ? (
                            <Badge variant="outline">
                              {t("marketplace.oauthBadge", {
                                provider: entry.oauthProvider ?? "OAuth",
                              })}
                            </Badge>
                          ) : null}
                          {!available ? (
                            <Badge variant={availabilityVariant(entry.availabilityStatus)}>
                              {t(`marketplace.availability.${entry.availabilityStatus}`)}
                            </Badge>
                          ) : null}
                          {entry.categoryRaw !== null ? (
                            <Badge variant="outline">
                              {t(`marketplace.category.${entry.categoryId}`, {
                                defaultValue: entry.categoryId,
                              })}
                            </Badge>
                          ) : null}
                          {legacyRaw ? (
                            <span className="break-words text-xs text-muted-foreground">
                              {entry.categoryRaw}
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                          <span className="truncate text-xs text-muted-foreground">
                            {[entry.version ? `v${entry.version}` : null, entry.author]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button asChild size="sm" variant="ghost">
                              <Link to="/mcp-marketplace/$entryId" params={{ entryId: entry.id }}>
                                {t("marketplace.details")}
                              </Link>
                            </Button>
                            {isAdmin && workspaceId ? (
                              entry.isInstalled ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => setPendingUninstall(entry)}
                                >
                                  {t("marketplace.uninstall")}
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={busy || !workspaceId || !available}
                                  {...(!available && entry.availabilityNote
                                    ? {
                                        "aria-describedby": `marketplace-availability-${entry.id}`,
                                      }
                                    : {})}
                                  onClick={() => {
                                    if (available) setPendingInstall(entry);
                                  }}
                                >
                                  {t("marketplace.install")}
                                </Button>
                              )
                            ) : null}
                            {isAdmin ? (
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                aria-label={t("marketplace.deleteEntry")}
                                title={t("marketplace.deleteEntry")}
                                disabled={busy}
                                onClick={() => setPendingDelete(entry)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}

        {!isAdmin && !me.isLoading && !me.isError ? (
          <p className="text-xs text-muted-foreground">{t("marketplace.adminOnlyHint")}</p>
        ) : null}
      </div>

      <MarketplaceInstallDialog
        entry={pendingInstall}
        workspaceId={workspaceId}
        open={pendingInstall !== null}
        onOpenChange={(open) => !open && setPendingInstall(null)}
        onConfirm={confirmInstall}
        busy={install.isPending}
      />

      <AlertDialog
        open={pendingUninstall !== null}
        onOpenChange={(open) => !open && setPendingUninstall(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("marketplace.uninstallConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("marketplace.uninstallConfirmBody", {
                name: pendingUninstall?.name ?? "",
                workspace: workspaceName ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void doUninstall()}>
              {t("marketplace.uninstall")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("marketplace.deleteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("marketplace.deleteConfirmBody", { name: pendingDelete?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void doDelete()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("marketplace.deleteEntry")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

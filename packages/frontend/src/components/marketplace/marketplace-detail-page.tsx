// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";

import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageActions } from "@/components/layout/page-actions";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import { availabilityVariant } from "@/lib/marketplace-normalize";
import type { MarketplaceEntry } from "@/lib/marketplace-types";
import { MarketplaceInstallDialog } from "@/components/marketplace/marketplace-install-dialog";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { useMe } from "@/queries/use-auth";
import {
  useInstallMarketplaceEntry,
  useMarketplaceEntry,
  useTestMarketplaceEntry,
  useUninstallMarketplaceEntry,
} from "@/queries/use-marketplace";
import { useWorkspaces } from "@/queries/use-workspaces";

const ADMIN_PERMISSION = "admin:settings";

/** Strumenti → MCP Marketplace → dettaglio di una voce del catalogo. */
export function MarketplaceDetailPage() {
  const { t } = useTranslation();
  const reach = useBreadcrumbReachability();
  const { entryId } = useParams({ from: "/mcp-marketplace/$entryId" });
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const workspacesQuery = useWorkspaces();
  const workspaces = useMemo(() => workspacesQuery.data ?? [], [workspacesQuery.data]);
  const { workspaceId } = useCurrentWorkspace(workspaces);
  const entryQuery = useMarketplaceEntry(entryId, workspaceId, me.isSuccess);
  const install = useInstallMarketplaceEntry();
  const uninstall = useUninstallMarketplaceEntry();
  const probe = useTestMarketplaceEntry();

  const entry = entryQuery.data;
  const notFound =
    entryQuery.isError && entryQuery.error instanceof ApiError && entryQuery.error.status === 404;

  // quick 261117-stu: install goes through a confirmation dialog so a static
  // entry can prompt for its write-only credential.
  const [pendingInstall, setPendingInstall] = useState<MarketplaceEntry | null>(null);

  const act = async (kind: "uninstall") => {
    if (!entry || !workspaceId) return;
    try {
      await uninstall.mutateAsync({ entryId: entry.id, workspaceId });
      toast.success(t("marketplace.toast.uninstalled", { name: entry.name }));
    } catch (error) {
      const key =
        error instanceof ApiError && error.status === 409
          ? "marketplace.toast.uninstall.conflict"
          : error instanceof ApiError && error.status === 403
            ? "marketplace.toast.uninstall.forbidden"
            : "marketplace.toast.uninstall.failed";
      toast.error(t(key));
    }
  };

  const confirmInstall = async (credential?: string) => {
    const target = pendingInstall;
    if (!target || !workspaceId) return;
    try {
      await install.mutateAsync({
        entryId: target.id,
        workspaceId,
        ...(credential !== undefined ? { credential } : {}),
      });
      toast.success(
        target.authType === "oauth"
          ? t("marketplace.toast.installedOauth", { name: target.name })
          : t("marketplace.toast.installed", { name: target.name }),
      );
    } catch (error) {
      // Phase 293 (MCP-03, D-14): the server's 409 gate for a non-available
      // entry carries this machine-readable code — map it before the status arms.
      const key =
        error instanceof ApiError && error.code === "provider_unavailable"
          ? "marketplace.toast.install.unavailable"
          : error instanceof ApiError && error.status === 409
            ? "marketplace.toast.install.conflict"
            : error instanceof ApiError && error.status === 403
              ? "marketplace.toast.install.forbidden"
              : "marketplace.toast.install.failed";
      toast.error(t(key));
    } finally {
      setPendingInstall(null);
    }
  };

  const busy = install.isPending || uninstall.isPending;
  const available = entry?.availabilityStatus === "available";

  const runTest = async () => {
    if (!entry) return;
    try {
      const result = await probe.mutateAsync({ entryId: entry.id });
      if (!result.success) {
        toast.error(result.error ?? t("marketplace.testFailed"));
      } else {
        toast.success(
          result.toolCount === null
            ? t("marketplace.testOkUnknown")
            : t("marketplace.testOk", { count: result.toolCount }),
        );
      }
    } catch (error) {
      toast.error(
        error instanceof ApiError && error.message
          ? error.message
          : t("marketplace.testFailed"),
      );
    } finally {
      // The probe writes healthStatus/lastHealthError/consecutiveFailures
      // server-side; the badge must re-read them. The mutation's invalidation
      // is a second safety net, not a substitute.
      await entryQuery.refetch();
    }
  };

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <PageBreadcrumbs
          items={[
            breadcrumbLink(breadcrumbTargets.marketplace, t, reach),
            { label: entry?.name ?? t("marketplace.detailFallbackTitle") },
          ]}
        />
      </PageHeader>

      <div className="mx-auto w-full max-w-3xl space-y-5 px-4 pt-4 pb-14">
        <Button asChild variant="ghost" size="sm" className="gap-1">
          <Link to="/mcp-marketplace">
            <ArrowLeft className="h-4 w-4" /> {t("marketplace.backToCatalog")}
          </Link>
        </Button>

        {entryQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : notFound ? (
          <p className="text-sm text-muted-foreground">{t("marketplace.detailNotFound")}</p>
        ) : entryQuery.isError || !entry ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("marketplace.loadError")}</p>
            <Button type="button" size="sm" onClick={() => void entryQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {entry.isInstalled ? (
                  <Badge variant="secondary">{t("marketplace.installedBadge")}</Badge>
                ) : null}
                {!available ? (
                  <Badge variant={availabilityVariant(entry.availabilityStatus)}>
                    {t(`marketplace.availability.${entry.availabilityStatus}`)}
                  </Badge>
                ) : null}
                <Badge variant="outline">
                  {t(`marketplace.tier.${entry.verificationTier}`, {
                    defaultValue: entry.verificationTier,
                  })}
                </Badge>
                <Badge variant="outline">
                  {t(`marketplace.health.${entry.healthStatus}`, {
                    defaultValue: entry.healthStatus,
                  })}
                </Badge>
              </div>
              <p className="text-sm text-muted-foreground">
                {entry.description ?? t("marketplace.noDescription")}
              </p>
              {entry.availabilityNote ? (
                <p
                  id="marketplace-detail-availability-note"
                  className="break-words text-xs text-muted-foreground"
                >
                  {entry.availabilityNote}
                </p>
              ) : null}
            </div>

            <dl className="grid gap-3 rounded-xl border p-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("marketplace.availabilityLabel")}
                </dt>
                <dd>{t(`marketplace.availability.${entry.availabilityStatus}`)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("marketplace.field.url")}</dt>
                <dd className="break-all font-mono text-xs">{entry.url}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("marketplace.field.transport")}
                </dt>
                <dd>{entry.transportType}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("marketplace.field.auth")}</dt>
                <dd>
                  {entry.authType === "oauth"
                    ? t("marketplace.field.authOauth", {
                        provider: entry.oauthProvider ?? "OAuth",
                      })
                    : t("marketplace.field.authNone")}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("marketplace.field.category")}</dt>
                <dd className="break-words">
                  {entry.categoryRaw === null ? (
                    t("marketplace.field.unknown")
                  ) : (
                    <>
                      {t(`marketplace.category.${entry.categoryId}`, {
                        defaultValue: entry.categoryId,
                      })}
                      {entry.categoryId === "other" && entry.categoryRaw !== "other"
                        ? ` · ${entry.categoryRaw}`
                        : null}
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("marketplace.field.version")}</dt>
                <dd>{entry.version ?? t("marketplace.field.unknown")}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t("marketplace.field.author")}</dt>
                <dd>{entry.author ?? t("marketplace.field.unknown")}</dd>
              </div>
            </dl>

            {entry.lastHealthError ? (
              <div className="rounded-xl border border-border p-3">
                <p className="text-xs text-muted-foreground">
                  {t("marketplace.field.lastHealthError")}
                </p>
                <p className="mt-1 font-mono text-xs break-all">{entry.lastHealthError}</p>
              </div>
            ) : null}

            {isAdmin ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={probe.isPending}
                  onClick={() => void runTest()}
                >
                  {probe.isPending ? t("marketplace.testing") : t("marketplace.test")}
                </Button>
                {entry.isInstalled ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !workspaceId}
                    onClick={() => void act("uninstall")}
                  >
                    {t("marketplace.uninstall")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    disabled={busy || !workspaceId || !available}
                    {...(!available && entry.availabilityNote
                      ? { "aria-describedby": "marketplace-detail-availability-note" }
                      : {})}
                    onClick={() => {
                      if (available) setPendingInstall(entry);
                    }}
                  >
                    {t("marketplace.install")}
                  </Button>
                )}
                {!workspaceId ? (
                  <span className="text-xs text-muted-foreground">
                    {t("marketplace.workspaceMissing")}
                  </span>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t("marketplace.adminOnlyHint")}</p>
            )}
          </>
        )}
      </div>

      <MarketplaceInstallDialog
        entry={pendingInstall}
        workspaceId={workspaceId}
        open={pendingInstall !== null}
        onOpenChange={(open) => !open && setPendingInstall(null)}
        onConfirm={confirmInstall}
        busy={install.isPending}
      />
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TFunction } from "i18next";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import {
  isDesktopShell,
  isOauthLoopbackReady,
  openSystemBrowser,
} from "@/lib/desktop-bridge";
import type {
  McpConnection,
  McpOauthProviderReadiness,
} from "@/lib/mcp-types";
import { isMcpErrorCode } from "@/lib/mcp-types";
import { queryKeys } from "@/lib/query-keys";
import type { OauthReturn } from "@/lib/settings-panel-props";
import { cn } from "@/lib/utils";
import { useMe } from "@/queries/use-auth";
import {
  useDeleteMcpConnection,
  useMcpConnectionList,
  useMcpOauthProviders,
  useReconnectMcpConnection,
  useRevokeMcpOauth,
  useStartMcpOauth,
  useTestMcpConnection,
  useToggleMcpConnection,
  isStalePendingMcpConnection,
} from "@/queries/use-mcp-connections";
import { useProjects } from "@/queries/use-projects";
import { useDeletedWorkspaces, useWorkspaces } from "@/queries/use-workspaces";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * Every MCP route is mounted behind `requireAdmin`, reading included, so the
 * whole page is gated — and a person without it is told why rather than shown
 * a 403. Nothing is fetched in that case.
 *
 * Create and edit live on their own pages: the list only links to them.
 */
export function McpConnectionsPage({
  oauth,
  onOauthConsumed,
}: {
  oauth?: OauthReturn;
  onOauthConsumed?: () => void;
} = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  // Phase 270 (D-06, Pitfall 6): OAuth lifecycle routes require their own
  // permission, separate from the admin:settings monolith.
  const canManageOauth = (me.data?.permissions ?? []).includes("mcp:oauth:manage");
  const query = useMcpConnectionList(isAdmin, { polling: isAdmin });
  const providersQuery = useMcpOauthProviders(isAdmin && canManageOauth);
  const [desktop] = useState(() => isDesktopShell());
  const [desktopLoopbackReady, setDesktopLoopbackReady] = useState<boolean | null>(() =>
    desktop ? null : false,
  );
  const consumedOauth = useRef<OauthReturn | undefined>(undefined);

  // Phase 270 (D-14): on desktop the shell owns the fixed loopback listener,
  // so readiness must be read from the Tauri command before any Connect is
  // offered. Until it settles (null) readiness is false, never optimistically
  // true — no dead Connect button.
  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void isOauthLoopbackReady().then((ready) => {
      if (!cancelled) setDesktopLoopbackReady(ready);
    });
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  type DesktopReadiness = "loading" | "error" | "unavailable" | "ready";
  const desktopReadiness: DesktopReadiness = !desktop
    ? "ready"
    : providersQuery.isError
      ? "error"
      : desktopLoopbackReady === false
        ? "unavailable"
        : desktopLoopbackReady === null || providersQuery.isLoading
          ? "loading"
          : providersQuery.data?.desktop?.redirectUriConfigured === true
            ? "ready"
            : "unavailable";

  // D-01/D-02: `?oauth=` is presentation only — it drives a localized outcome
  // toast plus a statuses refresh, then is stripped with replace so a reload
  // does not repeat it. Authorization truth stays `oauthStatus` from
  // /statuses; nothing here derives a credential or status from the param.
  useEffect(() => {
    if (oauth === undefined) {
      consumedOauth.current = undefined;
      return;
    }
    if (consumedOauth.current === oauth) return;
    // Wait for the profile read before invalidating: the list hook is only
    // enabled for admins, and a refetch before that would be a wasted request.
    if (me.isLoading) return;
    // Let the initial list read settle so the invalidation actually refreshes
    // a settled result instead of coalescing into the in-flight request.
    if (isAdmin && query.isFetching) return;
    consumedOauth.current = oauth;
    if (oauth === "authorized") {
      toast.success(t("settings.mcp.oauthResult.authorized"));
    } else {
      toast.error(t("settings.mcp.oauthResult.error"));
    }
    if (isAdmin) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcp.all });
      void query.refetch();
    }
    onOauthConsumed?.();
  }, [oauth, me.isLoading, isAdmin, query, queryClient, onOauthConsumed, t]);
  // The destination lists are admin data as well: a person without the
  // permission must not cause these reads either.
  const projectsQuery = useProjects(isAdmin);
  const workspacesQuery = useWorkspaces(isAdmin);
  const deletedWorkspacesQuery = useDeletedWorkspaces(isAdmin);
  const projects = projectsQuery.data ?? [];
  const workspaces = workspacesQuery.data ?? [];
  const destinationsLoading =
    projectsQuery.isLoading || workspacesQuery.isLoading || deletedWorkspacesQuery.isLoading;
  const { workspaceId: activeWorkspaceId } = useCurrentWorkspace(workspacesQuery.data);
  // A connection can outlive its workspace (the webstudio seed points at
  // soft-deleted ones), so the deleted half is what lets a row say
  // "Elegregio (eliminato)" instead of looking identical to its neighbours.
  const workspaceNames = new Map<string, { name: string; deleted: boolean }>();
  for (const workspace of workspaces) {
    workspaceNames.set(workspace.id, { name: workspace.name, deleted: false });
  }
  for (const workspace of deletedWorkspacesQuery.data ?? []) {
    if (!workspaceNames.has(workspace.id)) {
      workspaceNames.set(workspace.id, { name: workspace.name, deleted: true });
    }
  }
  const activeWorkspace = workspaces.find((workspace) => workspace.id === activeWorkspaceId);
  const [showAll, setShowAll] = useState(false);

  const body = (() => {
    if (me.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }

    if (me.isError) {
      // A failed read is not a missing permission: saying "restricted" here
      // would send an administrator looking for a problem that is not theirs.
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.mcp.sessionError")}</p>
          <Button type="button" size="sm" onClick={() => void me.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (!isAdmin) {
      return <p className="text-sm text-muted-foreground">{t("settings.mcp.adminOnly")}</p>;
    }

    if (query.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }

    if (query.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.mcp.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (query.data === null) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.mcp.unreadable")}</p>
          <Button type="button" size="sm" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    const connections = query.data?.connections ?? [];
    // The default is the workspace the rest of the app is looking at (the
    // marketplace already scopes installations that way); "all" is there for
    // the administrator who has to clean up another workspace's connection.
    const visibleConnections =
      showAll || activeWorkspaceId === null
        ? connections
        : connections.filter(
            (connection) =>
              connection.workspaceId === activeWorkspaceId ||
              (activeWorkspace !== undefined && connection.projectId === activeWorkspace.projectId),
          );

    if (visibleConnections.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.mcp.empty")}</p>;
    }

    return (
      <ul className="divide-y overflow-hidden rounded-xl border px-4">
        {visibleConnections.map((connection) => (
          <McpRow
            key={connection.id}
            connection={connection}
            destinationLabel={destinationLabel(
              connection,
              projects,
              workspaceNames,
              destinationsLoading,
              t,
            )}
            canManageOauth={canManageOauth}
            providers={providersQuery.data?.providers}
            providersLoading={providersQuery.isLoading}
            providersError={providersQuery.isError}
            desktop={desktop}
            desktopReadiness={desktopReadiness}
          />
        ))}
      </ul>
    );
  })();

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <PageBreadcrumbs items={[{ label: t("routeMeta.mcpConnections.title") }]} />
      </PageHeader>

      <div className="mx-auto w-full max-w-4xl space-y-5 px-4 pt-4 pb-12">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-2xl text-sm text-muted-foreground">
            {t("routeMeta.mcpConnections.description")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                checked={showAll}
                onCheckedChange={setShowAll}
                aria-label={t("settings.mcp.allWorkspaces")}
              />
              {t("settings.mcp.allWorkspaces")}
            </label>
            <Button asChild size="sm" variant="secondary">
              <Link to="/mcp-marketplace">{t("settings.mcp.available")}</Link>
            </Button>
            {isAdmin && !me.isLoading ? (
              <Button asChild size="sm">
                <Link to="/mcp-connections/new">
                  <Plus className="h-4 w-4" /> {t("settings.mcp.add")}
                </Link>
              </Button>
            ) : null}
          </div>
        </div>

        {body}
      </div>
    </div>
  );
}

function destinationLabel(
  connection: McpConnection,
  projects: ReadonlyArray<{ id: string; name: string }>,
  workspaceNames: ReadonlyMap<string, { name: string; deleted: boolean }>,
  loading: boolean,
  t: TFunction,
): string {
  if (!connection.projectId && !connection.workspaceId) return t("settings.mcp.targetUnknown");
  if (connection.workspaceId) {
    const workspace = workspaceNames.get(connection.workspaceId);
    if (workspace) {
      return workspace.deleted
        ? t("settings.mcp.targetDeletedWorkspace", { name: workspace.name })
        : t("settings.mcp.targetWorkspace", { name: workspace.name });
    }
  }
  const project = connection.projectId
    ? projects.find((entry) => entry.id === connection.projectId)
    : undefined;
  if (project) return t("settings.mcp.targetProject", { name: project.name });
  // Not resolved yet is not the same as unresolvable: while the lists are in
  // flight the row must not claim the destination is unknown.
  return loading ? t("common.loading") : t("settings.mcp.targetUnknown");
}

type ProviderReadiness = "loading" | "error" | "unconfigured" | "ready";

/**
 * Phase 270 (D-06): readiness is true only when the provider entry exists and
 * is configured. Loading and failed reads are distinct states so the row never
 * reports a read failure as missing server configuration.
 */
function providerReadiness(
  provider: string | null,
  providers: McpOauthProviderReadiness[] | undefined,
  loading: boolean,
  error: boolean,
): ProviderReadiness {
  if (loading) return "loading";
  if (error) return "error";
  if (provider && (providers ?? []).some((entry) => entry.id === provider && entry.configured)) {
    return "ready";
  }
  return "unconfigured";
}

function providerLabel(provider: string | null, t: TFunction): string {
  // Phase 293 (MCP-02, D-08/D-09): every registry provider id renders its
  // localized label; an id without a key falls back to the raw id, never to
  // the key path.
  return provider ? t(`settings.mcp.oauth.provider.${provider}`, { defaultValue: provider }) : "";
}

function McpRow({
  connection,
  destinationLabel,
  canManageOauth,
  providers,
  providersLoading,
  providersError,
  desktop,
  desktopReadiness,
}: {
  connection: McpConnection;
  destinationLabel: string;
  canManageOauth: boolean;
  providers: McpOauthProviderReadiness[] | undefined;
  providersLoading: boolean;
  providersError: boolean;
  desktop: boolean;
  desktopReadiness: "loading" | "error" | "unavailable" | "ready";
}) {
  const { t, i18n } = useTranslation();
  const toggle = useToggleMcpConnection();
  const probe = useTestMcpConnection();
  const reconnect = useReconnectMcpConnection();
  const remove = useDeleteMcpConnection();
  const oauthStart = useStartMcpOauth();
  const oauthRevoke = useRevokeMcpOauth();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const isOauth = connection.authType === "oauth";
  const stalePending = isStalePendingMcpConnection(connection);
  const providerState = providerReadiness(
    connection.oauthProvider,
    providers,
    providersLoading,
    providersError,
  );
  const providerConfigured = providerState === "ready";
  // Phase 293 (MCP-01, D-03/D-05): the row override makes the client usable
  // even when the provider env is unset; the server still authorizes start.
  const clientReady = providerConfigured || connection.clientConfigured;
  // Phase 270 (Pitfall 13, D-14): desktop has no native/loopback path for
  // Slack, and readiness requires both the bound loopback listener and a
  // configured desktop redirect URI. Either fail disables the action with an
  // explanation instead of a dead Connect button. Loading/error are kept
  // distinct from "unavailable" so a pending read never claims the desktop is
  // unready.
  const slackUnsupportedOnDesktop = desktop && connection.oauthProvider === "slack";
  const desktopLoading = desktop && desktopReadiness === "loading";
  const desktopError = desktop && desktopReadiness === "error";
  const desktopBlocked = desktop && desktopReadiness === "unavailable";
  const providerReady = desktop
    ? !slackUnsupportedOnDesktop && desktopReadiness === "ready" && clientReady
    : clientReady;
  const oauthStatus = connection.oauthStatus;
  const showConnect = oauthStatus === "none";
  const showReauthorize =
    oauthStatus === "authorized" || oauthStatus === "expiring" || oauthStatus === "error";
  const showRetry = oauthStatus === "error" || oauthStatus === "pending";
  const showRevoke =
    oauthStatus === "authorized" ||
    oauthStatus === "expiring" ||
    oauthStatus === "pending" ||
    oauthStatus === "error";

  const startOauth = () => {
    if (!providerReady) return;
    oauthStart.mutate(connection.id, {
      onSuccess: async ({ authorizeUrl }) => {
        // Phase 270 (D-06, D-14): desktop opens consent in the system browser
        // (never the webview); the web keeps the full-page navigation.
        if (desktop) {
          const opened = await openSystemBrowser(authorizeUrl);
          if (!opened) toast.error(t("settings.mcp.oauth.browserOpenFailed"));
          return;
        }
        window.location.assign(authorizeUrl);
      },
      onError: (error) => toast.error(messageFor(error, t("settings.mcp.oauth.startError"))),
    });
  };

  const confirmRevoke = () => {
    oauthRevoke.mutate(connection.id, {
      onSuccess: () => {
        setRevokeOpen(false);
        toast.success(t("settings.mcp.oauth.revoked"));
      },
      onError: (error) => {
        setRevokeOpen(false);
        toast.error(messageFor(error, t("settings.mcp.oauth.revokeError")));
      },
    });
  };

  const runTest = () => {
    probe.mutate(connection.id, {
      onSuccess: (result) => {
        if (!result.success) {
          // Phase 290 (DIAG-02, D-10): localized hint from the validated code;
          // the raw server message is never shown.
          toast.error(
            result.code
              ? t(`settings.mcp.errorHint.${result.code}`)
              : t("settings.mcp.testFailed"),
          );
          return;
        }
        if (result.toolCount === 0 || result.code === "empty_tools") {
          toast.warning(t("settings.mcp.errorHint.empty_tools"));
          return;
        }
        toast.success(
          result.toolCount === null
            ? t("settings.mcp.testOkUnknown")
            : t("settings.mcp.testOk", { count: result.toolCount }),
        );
      },
      onError: (error) => toast.error(messageFor(error, t("settings.mcp.testFailed"))),
    });
  };

  const runReconnect = () => {
    reconnect.mutate(connection.id, {
      onSuccess: (result) => {
        if (result.success) {
          if (result.toolCount === 0 || result.code === "empty_tools") {
            toast.warning(t("settings.mcp.errorHint.empty_tools"));
            return;
          }
          toast.success(t("settings.mcp.reconnected"));
          return;
        }
        toast.error(
          result.code
            ? t(`settings.mcp.errorHint.${result.code}`)
            : t("settings.mcp.reconnectFailed"),
        );
      },
      onError: (error) =>
        toast.error(
          error instanceof ApiError && error.code && isMcpErrorCode(error.code)
            ? t(`settings.mcp.errorHint.${error.code}`)
            : t("settings.mcp.reconnectFailed"),
        ),
    });
  };

  const confirmDelete = () => {
    remove.mutate(connection.id, {
      onSuccess: () => {
        setConfirmOpen(false);
        toast.success(t("settings.mcp.deleted"));
      },
      onError: (error) => {
        setConfirmOpen(false);
        toast.error(messageFor(error, t("settings.mcp.deleteError")));
      },
    });
  };

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">{connection.name}</p>
          {isOauth ? (
            <Badge variant={connection.oauthStatus === "authorized" ? "default" : "outline"}>
              {t(`settings.mcp.oauth.status.${connection.oauthStatus}`)}
            </Badge>
          ) : (
            <Badge variant={connection.liveStatus === "connected" ? "default" : "outline"}>
              {t(`settings.mcp.status.${connection.liveStatus}`)}
            </Badge>
          )}
        </div>
        <p className="mt-1 break-all text-sm text-muted-foreground">{connection.url}</p>
        <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span>{t(`settings.mcp.transport.${connection.transportType}`)}</span>
          <span aria-hidden>·</span>
          <span>{destinationLabel}</span>
          <span aria-hidden>·</span>
          <span>{t("settings.mcp.toolCount", { count: connection.toolCount })}</span>
        </p>
        {isOauth && connection.oauthErrorSummary ? (
          <p className="mt-1 text-xs text-destructive">{connection.oauthErrorSummary}</p>
        ) : null}
        {connection.lastErrorCode || connection.lastError ? (
          <>
            {connection.lastErrorCode ? (
              <p className="mt-1 break-words text-xs text-destructive">
                {t(`settings.mcp.errorHint.${connection.lastErrorCode}`)}
              </p>
            ) : null}
            {connection.lastError ? (
              <p
                className={cn(
                  "mt-1 break-words text-xs",
                  connection.lastErrorCode ? "text-muted-foreground" : "text-destructive",
                )}
              >
                {t("settings.mcp.lastError", { message: connection.lastError })}
                {connection.lastErrorAt ? (
                  <>
                    {" · "}
                    <time dateTime={connection.lastErrorAt}>
                      {new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
                        dateStyle: "short",
                        timeStyle: "short",
                      }).format(new Date(connection.lastErrorAt))}
                    </time>
                  </>
                ) : null}
              </p>
            ) : null}
          </>
        ) : null}
        {isOauth && stalePending ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.mcp.oauth.stalePendingHint")}
          </p>
        ) : null}
        {isOauth ? (
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">
              {t("settings.mcp.oauth.scopes")}
            </summary>
            {connection.oauthScopes.length > 0 ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {connection.oauthScopes.map((scope) => (
                  <li key={scope} className="break-all">
                    {scope}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1">{t("settings.mcp.oauth.noScopes")}</p>
            )}
          </details>
        ) : null}
        {isOauth && !canManageOauth ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.mcp.oauth.permissionRequired")}
          </p>
        ) : null}
        {isOauth && canManageOauth && slackUnsupportedOnDesktop ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.mcp.oauth.desktopProviderUnsupported")}
          </p>
        ) : null}
        {isOauth && canManageOauth && !slackUnsupportedOnDesktop && desktopLoading ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.mcp.oauth.providerReadinessLoading")}
          </p>
        ) : null}
        {isOauth && canManageOauth && !slackUnsupportedOnDesktop && desktopError ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.mcp.oauth.providerReadinessError")}
          </p>
        ) : null}
        {isOauth && canManageOauth && !slackUnsupportedOnDesktop && desktopBlocked ? (
          <>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("settings.mcp.oauth.desktopUnavailable")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("settings.mcp.oauth.desktopWebFallback")}
            </p>
          </>
        ) : null}
        {isOauth &&
        canManageOauth &&
        !slackUnsupportedOnDesktop &&
        !desktopLoading &&
        !desktopError &&
        !desktopBlocked ? (
          providerState === "loading" ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("settings.mcp.oauth.providerReadinessLoading")}
            </p>
          ) : providerState === "error" ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("settings.mcp.oauth.providerReadinessError")}
            </p>
          ) : providerState === "unconfigured" && !connection.clientConfigured ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("settings.mcp.oauth.providerNotConfigured", {
                provider: providerLabel(connection.oauthProvider, t) || "OAuth",
              })}
            </p>
          ) : null
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Switch
          aria-label={connection.name}
          checked={connection.enabled}
          disabled={toggle.isPending}
          onCheckedChange={(enabled) =>
            toggle.mutate(
              { id: connection.id, enabled },
              { onError: (error) => toast.error(messageFor(error, t("settings.mcp.toggleError"))) },
            )
          }
        />
        {isOauth && canManageOauth && showConnect ? (
          <Button
            type="button"
            size="sm"
            disabled={oauthStart.isPending || !providerReady}
            onClick={startOauth}
          >
            {t("settings.mcp.oauth.connect")}
          </Button>
        ) : null}
        {isOauth && canManageOauth && showReauthorize ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={oauthStart.isPending || !providerReady}
            onClick={startOauth}
          >
            {t("settings.mcp.oauth.reauthorize")}
          </Button>
        ) : null}
        {isOauth && canManageOauth && showRetry ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={oauthStart.isPending || !providerReady}
            onClick={startOauth}
          >
            {t("settings.mcp.oauth.retry")}
          </Button>
        ) : null}
        {isOauth && canManageOauth && showRevoke ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={oauthRevoke.isPending}
            onClick={() => setRevokeOpen(true)}
          >
            {t("settings.mcp.oauth.revoke")}
          </Button>
        ) : null}
        {connection.enabled &&
        (!isOauth || oauthStatus === "authorized" || oauthStatus === "expiring") ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={reconnect.isPending}
            onClick={runReconnect}
          >
            {t("settings.mcp.reconnect", { name: connection.name })}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={probe.isPending}
          onClick={runTest}
        >
          {t("settings.mcp.test", { name: connection.name })}
        </Button>
        <Button size="sm" variant="secondary" asChild>
          <Link to="/mcp-connections/$connectionId/edit" params={{ connectionId: connection.id }}>
            {t("settings.mcp.edit", { name: connection.name })}
          </Link>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-muted-foreground hover:text-destructive"
          disabled={remove.isPending}
          onClick={() => setConfirmOpen(true)}
        >
          {t("settings.mcp.delete", { name: connection.name })}
        </Button>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.mcp.deleteTitle", { name: connection.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("settings.mcp.deleteDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              {t("settings.mcp.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={revokeOpen} onOpenChange={setRevokeOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.mcp.oauth.revokeTitle", { name: connection.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.mcp.oauth.revokeDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={oauthRevoke.isPending} onClick={confirmRevoke}>
              {t("settings.mcp.oauth.revokeConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

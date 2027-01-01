// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { ApiError } from "@/lib/api";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import { MCP_TRANSPORTS, type McpConnection, type McpTransport } from "@/lib/mcp-types";
import { useMe } from "@/queries/use-auth";
import {
  useCreateMcpConnection,
  useMcpConnectionList,
  useMcpOauthProviders,
  useUpdateMcpConnection,
} from "@/queries/use-mcp-connections";
import { useProjects } from "@/queries/use-projects";
import { useWorkspaces } from "@/queries/use-workspaces";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

interface HeaderRow {
  name: string;
  value: string;
}

const EMPTY_SCOPE_OPTIONS: Record<string, string[]> = {};

function destinationOf(connection: McpConnection | null): string {
  if (connection?.projectId) return `project:${connection.projectId}`;
  if (connection?.workspaceId) return `workspace:${connection.workspaceId}`;
  return "";
}

/**
 * Create and edit an MCP connection. This used to be a dialog owned by the
 * list; the fields, validation rules and submit bodies are unchanged, only the
 * frame is a page. Edit reads the connection from the list every screen reads
 * and selects it by id, so a missing row is a distinct not-found state.
 *
 * A connection belongs to exactly one project or one workspace — the server's
 * schema rejects both and neither — so the destination is a single choice
 * whose value carries which of the two it is. The update schema cannot move a
 * connection between scopes (nor clear one), so an existing row keeps the
 * destination read-only.
 */
export function McpConnectionFormPage({ connectionId }: { connectionId?: string }): ReactNode {
  const { t } = useTranslation();
  const reach = useBreadcrumbReachability();
  const navigate = useNavigate();
  const me = useMe();
  const isEdit = connectionId !== undefined;
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");

  const list = useMcpConnectionList(isAdmin && isEdit);
  const projectsQuery = useProjects(isAdmin);
  const workspacesQuery = useWorkspaces(isAdmin);
  const create = useCreateMcpConnection();
  const update = useUpdateMcpConnection();

  const connection = isEdit
    ? (list.data?.connections.find((entry) => entry.id === connectionId) ?? null)
    : null;
  // A row the reply named but could not be read is not a missing connection.
  const skipped = list.data?.skipped ?? 0;

  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [transport, setTransport] = useState<McpTransport>("sse");
  const [destination, setDestination] = useState("");
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  // quick 261117-stu: static auth. The credential is ALWAYS an empty input —
  // it is never seeded from the row (the server never returns it); an empty
  // value on save means "keep the stored one".
  const [authMode, setAuthMode] = useState<"none" | "static" | "oauth">("none");
  const [oauthProvider, setOauthProvider] = useState("");
  const [oauthScopes, setOauthScopes] = useState<string[]>([]);
  // Phase 293 (MCP-01, D-05): per-connection OAuth client credentials. The
  // client id is non-secret and seeded from the row; the secret is write-only
  // and ALWAYS an empty input — never seeded, cached or persisted.
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [clearOAuthClientCredentials, setClearOAuthClientCredentials] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [credential, setCredential] = useState("");
  const [authHeaderName, setAuthHeaderName] = useState("Authorization");
  const [authValuePrefix, setAuthValuePrefix] = useState("Bearer ");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const seededProviderRef = useRef<string | null>(null);
  const seededConnectionRef = useRef<string | null>(null);

  // The entity key reseeds the form on the render that first has the row,
  // never a frame later from an effect.
  useKeyedReset(
    connection?.id ?? (isEdit ? "" : "new"),
    () => {
      setName(connection?.name ?? "");
      setUrl(connection?.url ?? "");
      setTransport(connection?.transportType ?? "sse");
      setDestination(destinationOf(connection));
      setHeaders(
        Object.entries(connection?.headers ?? {}).map(([headerName, value]) => ({
          name: headerName,
          value,
        })),
      );
      setAuthMode(
        connection?.authType === "oauth"
          ? "oauth"
          : connection?.authType === "static"
            ? "static"
            : "none",
      );
      setOauthProvider(connection?.oauthProvider ?? "");
      setOauthScopes(connection ? [...connection.oauthScopes] : []);
      setOauthClientId(connection?.oauthClientId ?? "");
      setOauthClientSecret("");
      setClearOAuthClientCredentials(false);
      setClearOpen(false);
      setCredential("");
      setAuthHeaderName(connection?.authHeaderName ?? "Authorization");
      setAuthValuePrefix(connection?.authValuePrefix ?? "Bearer ");
      setError(null);
      setSaving(false);
    },
    { runOnMount: true },
  );

  // Phase 270 (CONN-04 D-08/D-09): provider readiness + non-secret scope
  // defaults. The hook is enabled only while OAuth mode is selected.
  const providersQuery = useMcpOauthProviders(isAdmin && authMode === "oauth");
  const scopeOptions = providersQuery.data?.scopeOptions ?? EMPTY_SCOPE_OPTIONS;
  const providerIds = (() => {
    const fromProviders = (providersQuery.data?.providers ?? []).map((provider) => provider.id);
    return fromProviders.length > 0 ? fromProviders : Object.keys(scopeOptions);
  })();
  const providerIdsKey = providerIds.join("|");
  const selectedScopeOptions = scopeOptions[oauthProvider] ?? [];

  // Seed the first provider + its default scopes once readiness arrives (or
  // preserve the stored row's reduced scopes on an existing OAuth edit), and
  // reset to defaults whenever the selected provider changes.
  useEffect(() => {
    if (authMode !== "oauth") return;
    const ids = providerIdsKey.length > 0 ? providerIdsKey.split("|") : [];
    if (ids.length === 0) return;
    // WR-04: the route can switch from one edit row to another without a
    // remount (same route component, different $connectionId). Reset the
    // seed marker for the new row so its stored reduced scopes are preserved
    // instead of being overwritten with provider defaults.
    const connectionKey = connection?.id ?? "new";
    if (seededConnectionRef.current !== connectionKey) {
      seededConnectionRef.current = connectionKey;
      seededProviderRef.current = null;
    }
    let target = oauthProvider;
    if (target === "") {
      target = ids[0] ?? "";
      if (target === "") return;
      setOauthProvider(target);
    }
    const marker = `${connection?.id ?? "new"}:${target}`;
    if (seededProviderRef.current === marker) return;
    const preserveExisting =
      seededProviderRef.current === null &&
      connection?.authType === "oauth" &&
      connection.oauthProvider === target &&
      connection.oauthScopes.length > 0;
    setOauthScopes(
      preserveExisting ? [...connection.oauthScopes] : [...(scopeOptions[target] ?? [])],
    );
    seededProviderRef.current = marker;
  }, [authMode, oauthProvider, providerIdsKey, scopeOptions, connection]);

  // OAuth credentials are not ours to rewrite from a rename: the field stays
  // off the wire entirely, so the stored row keeps what it had.
  const isOauthRow = connection?.authType === "oauth";
  // Phase 293 (MCP-01/MCP-02, D-05/D-09): selected provider readiness and the
  // public-client carve-out (`requiresSecret === false`); an unreadable or
  // missing readiness defaults to requiring a secret (fail-safe).
  const selectedProviderReadiness = (providersQuery.data?.providers ?? []).find(
    (entry) => entry.id === oauthProvider,
  );
  const requiresSecret = selectedProviderReadiness?.requiresSecret !== false;
  // WR-01: the row's saved secret belongs to the row's own provider — once the
  // selection moves to another provider it is no longer a valid secret to keep.
  const providerMatchesSaved =
    isOauthRow && oauthProvider === (connection?.oauthProvider ?? "");
  const providerChangedFromSaved = isOauthRow && !providerMatchesSaved;
  const hasOAuthClientSecret = connection?.hasOAuthClientSecret === true && providerMatchesSaved;
  const savedHasOAuthClientOverride = Boolean(
    connection?.oauthClientId || connection?.hasOAuthClientSecret,
  );

  const handleProviderChange = (next: string) => {
    setOauthProvider(next);
    setOauthScopes([...(scopeOptions[next] ?? [])]);
    seededProviderRef.current = `${connection?.id ?? "new"}:${next}`;
    // Phase 293 (MCP-05, D-05; WR-01): a provider switch always drops both
    // credential drafts — one provider's client credentials must never carry
    // over to another, including on a new connection with no saved row.
    setOauthClientId("");
    setOauthClientSecret("");
    const returningToSavedProvider =
      isOauthRow && next === (connection?.oauthProvider ?? "") && savedHasOAuthClientOverride;
    if (returningToSavedProvider) {
      // Round-trip back to the row's provider: restore the seeded id and do
      // not clear the saved credentials.
      setOauthClientId(connection?.oauthClientId ?? "");
      setClearOAuthClientCredentials(false);
    } else {
      setClearOAuthClientCredentials(savedHasOAuthClientOverride);
    }
  };
  const trimmedOAuthClientId = oauthClientId.trim();
  const rowHasSavedOAuthOverride =
    Boolean(connection?.oauthClientId) || hasOAuthClientSecret;
  const savedOAuthPairComplete =
    Boolean(connection?.oauthClientId) && (requiresSecret === false || hasOAuthClientSecret);
  const draftOAuthPairComplete =
    trimmedOAuthClientId !== "" &&
    (requiresSecret === false || oauthClientSecret !== "" || hasOAuthClientSecret);
  const oauthClientStatusCopy =
    !clearOAuthClientCredentials && (savedOAuthPairComplete || draftOAuthPairComplete)
      ? t("settings.mcp.dialog.oauthClientStatusRow")
      : selectedProviderReadiness?.configured === true
        ? t("settings.mcp.dialog.oauthClientStatusProvider")
        : t("settings.mcp.dialog.oauthClientStatusNone");
  // IN-04: only warn when a saved authorization would actually be cleared —
  // an OAuth row with no grant has nothing to lose.
  const hasSavedGrant =
    connection?.oauthStatus === "authorized" ||
    connection?.oauthStatus === "expiring" ||
    connection?.oauthStatus === "error";
  const credentialsDraftChanged =
    isOauthRow &&
    hasSavedGrant &&
    (trimmedOAuthClientId !== (connection?.oauthClientId ?? "").trim() ||
      oauthClientSecret !== "" ||
      clearOAuthClientCredentials);
  const showRemoveCredentials =
    connection !== null && rowHasSavedOAuthOverride && !clearOAuthClientCredentials;
  // WR-03: only a static row's stored blob is a reusable static credential —
  // an OAuth token blob is not, so an OAuth→static switch must type one.
  const hasReusableStaticCredential =
    connection?.authType === "static" && Boolean(connection.hasCredential);
  // Phase 270 (CONN-04 D-10): advisory warning only — the server PUT remains
  // authoritative and clears the grant in the same update.
  const oauthRetargetWarning =
    isOauthRow &&
    (url.trim() !== connection.url ||
      oauthProvider !== (connection.oauthProvider ?? "") ||
      authMode !== "oauth");
  const providersUnavailable =
    !providersQuery.isLoading && providerIds.length === 0;
  // The update schema cannot move a connection between scopes — and cannot
  // clear one — so an editable destination would promise a change that never
  // travels. It stays read-only on an existing row.
  const destinationsUnavailable = projectsQuery.isError || workspacesQuery.isError;
  const blocked = !connection && destinationsUnavailable;

  const submit = async () => {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (trimmedName.length === 0) {
      setError(t("settings.mcp.dialog.nameRequired"));
      return;
    }
    if (!isHttpUrl(trimmedUrl)) {
      setError(t("settings.mcp.dialog.urlInvalid"));
      return;
    }
    if (!connection && destination === "") {
      setError(t("settings.mcp.dialog.destinationRequired"));
      return;
    }
    if (blocked) {
      setError(t("settings.mcp.dialog.destinationsError"));
      return;
    }
    // quick 261117-stu: a static connection needs a credential the first time.
    // On edit, an existing STATIC blob means an empty input keeps it (WR-03:
    // an OAuth blob is not a static credential and cannot satisfy this).
    if (authMode === "static" && credential.length === 0 && !hasReusableStaticCredential) {
      setError(t("settings.mcp.dialog.credentialRequired"));
      return;
    }
    // Phase 270 (CONN-04 D-09): OAuth needs a provider before saving.
    if (authMode === "oauth" && oauthProvider.trim().length === 0) {
      setError(t("settings.mcp.dialog.oauthProviderRequired"));
      return;
    }
    // Phase 270 (WR-03): an empty selection must not fall back to all provider
    // defaults on create or silently keep the stored scopes on edit.
    if (authMode === "oauth" && oauthScopes.length === 0) {
      setError(t("settings.mcp.dialog.oauthScopesRequired"));
      return;
    }
    // Phase 293 (MCP-01, D-02/D-05): client-side pair validation is UX only;
    // the server create/update pair rules remain authoritative. Clearing is
    // always valid; a public client accepts a lone id; a row with a saved
    // secret accepts an id-only edit.
    if (authMode === "oauth" && !clearOAuthClientCredentials) {
      const typedId = trimmedOAuthClientId !== "";
      const typedSecret = oauthClientSecret !== "";
      if (requiresSecret !== false) {
        const anyTyped = typedId || typedSecret;
        if (anyTyped && !typedId) {
          setError(t("settings.mcp.dialog.oauthClientPartial"));
          return;
        }
        if (anyTyped && !typedSecret && !hasOAuthClientSecret) {
          setError(t("settings.mcp.dialog.oauthClientPartial"));
          return;
        }
      }
    }

    const headerMap: Record<string, string> = {};
    for (const row of headers) {
      const headerName = row.name.trim();
      if (headerName.length === 0) continue;
      headerMap[headerName] = row.value;
    }

    // quick 261117-stu: the credential is included only when typed (empty =
    // keep the stored blob); choosing "none" on a static row reaches the
    // server and clears it. Phase 270 (D-09): OAuth rows send authType +
    // provider + the explicit scope selection and omit headers/static fields
    // entirely. WR-03: always send the selection (validation above guarantees
    // it is non-empty), never omit it and let the server expand to defaults.
    // Phase 293 (MCP-01, D-02/D-05): the clear flag travels only when
    // clearing; otherwise a trimmed id and a non-empty secret are sent and an
    // empty secret is never sent (omitted = unchanged).
    const oauthClientCredentialFields = clearOAuthClientCredentials
      ? { clearOAuthClientCredentials: true }
      : {
          ...(trimmedOAuthClientId !== "" ? { oauthClientId: trimmedOAuthClientId } : {}),
          ...(oauthClientSecret !== "" ? { oauthClientSecret } : {}),
        };
    const authFields =
      authMode === "oauth"
        ? {
            authType: "oauth" as const,
            oauthProvider,
            oauthScopes: oauthScopes.join(" "),
            ...oauthClientCredentialFields,
          }
        : {
            authType: authMode,
            ...(authMode === "static"
              ? {
                  authHeaderName: authHeaderName.trim() || "Authorization",
                  authValuePrefix,
                }
              : {}),
            ...(authMode === "static" && credential.length > 0 ? { credential } : {}),
          };

    setError(null);
    setSaving(true);
    try {
      if (connection) {
        await update.mutateAsync({
          id: connection.id,
          name: trimmedName,
          url: trimmedUrl,
          transportType: transport,
          ...(authMode === "oauth" ? {} : { headers: headerMap }),
          ...authFields,
        });
        toast.success(t("settings.mcp.dialog.updated"));
      } else {
        const [kind, id] = destination.split(":");
        await create.mutateAsync({
          name: trimmedName,
          url: trimmedUrl,
          transportType: transport,
          ...(kind === "project" ? { projectId: id ?? "" } : { workspaceId: id ?? "" }),
          ...(authMode !== "oauth" && Object.keys(headerMap).length > 0
            ? { headers: headerMap }
            : {}),
          ...authFields,
        });
        toast.success(t("settings.mcp.dialog.created"));
      }
      void navigate({ to: "/mcp-connections" });
    } catch (err) {
      setError(
        messageFor(
          err,
          t(connection ? "settings.mcp.dialog.updateError" : "settings.mcp.dialog.createError"),
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const destinations = [
    ...(projectsQuery.data ?? []).map((project) => ({
      value: `project:${project.id}`,
      label: t("settings.mcp.targetProject", { name: project.name }),
    })),
    ...(workspacesQuery.data ?? []).map((workspace) => ({
      value: `workspace:${workspace.id}`,
      label: t("settings.mcp.targetWorkspace", { name: workspace.name }),
    })),
  ];

  // An existing connection keeps its destination even when the project and
  // workspace lists fail: without an option carrying its value the locked
  // select would fall back to "—" and deny a destination it still has.
  const connectionDestination = connection ? destinationOf(connection) : "";
  const destinationInList = destinations.some((entry) => entry.value === connectionDestination);
  const fallbackDestination =
    connection && connectionDestination !== "" && !destinationInList
      ? {
          value: connectionDestination,
          label: connection.projectId
            ? t("settings.mcp.targetProject", { name: connection.projectId })
            : t("settings.mcp.targetWorkspace", {
                name: connection.workspaceId ?? connectionDestination,
              }),
        }
      : null;

  const loading = me.isLoading || (isEdit && list.isLoading);

  let content: ReactNode;
  let footer: ReactNode = null;

  if (loading) {
    content = (
      <div role="status" aria-label={t("common.loading")} className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  } else if (me.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.mcp.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!isAdmin) {
    content = <p className="text-sm text-muted-foreground">{t("settings.mcp.adminOnly")}</p>;
  } else if (isEdit && list.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.mcp.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void list.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (isEdit && list.data === null) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.mcp.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void list.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (isEdit && !connection && skipped > 0) {
    // The id is absent, but the reply named rows it could not read: one of
    // them may be this connection, so "not found" would be a guess.
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.mcp.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void list.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (isEdit && !connection) {
    content = (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center">
        <p className="text-sm text-muted-foreground">{t("settings.mcp.notFound")}</p>
        <Link to="/mcp-connections" className="text-sm font-medium text-primary hover:underline">
          {t("settings.mcp.backToList")}
        </Link>
      </div>
    );
  } else {
    content = (
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="mcp-name">{t("settings.mcp.dialog.name")}</Label>
          <Input
            id="mcp-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="mcp-url">{t("settings.mcp.dialog.url")}</Label>
          <Input
            id="mcp-url"
            type="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            autoComplete="off"
          />
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">{t("settings.mcp.dialog.transport")}</p>
          <RadioGroup
            value={transport}
            onValueChange={(value) =>
              setTransport(value === "streamable-http" ? "streamable-http" : "sse")
            }
            aria-label={t("settings.mcp.dialog.transport")}
            className="flex gap-4"
          >
            {MCP_TRANSPORTS.map((value) => (
              <div key={value} className="flex items-center gap-2">
                <RadioGroupItem value={value} id={`mcp-transport-${value}`} />
                <Label htmlFor={`mcp-transport-${value}`}>
                  {t(`settings.mcp.transport.${value}`)}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </div>

        <div className="space-y-2">
          <Label htmlFor="mcp-destination">{t("settings.mcp.dialog.destination")}</Label>
          <NativeSelect
            id="mcp-destination"
            value={destination}
            disabled={connection !== null}
            onChange={(event) => setDestination(event.target.value)}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
          >
            <option value="">—</option>
            {fallbackDestination ? (
              <option value={fallbackDestination.value}>{fallbackDestination.label}</option>
            ) : null}
            {destinations.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </NativeSelect>
          {connection ? (
            <p className="text-xs text-muted-foreground">
              {t("settings.mcp.dialog.destinationLocked")}
            </p>
          ) : destinationsUnavailable ? (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-sm text-destructive">
                {t("settings.mcp.dialog.destinationsError")}
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  void projectsQuery.refetch();
                  void workspacesQuery.refetch();
                }}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : projectsQuery.isLoading || workspacesQuery.isLoading ? (
            <p className="text-xs text-muted-foreground">
              {t("settings.mcp.dialog.destinationsLoading")}
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">{t("settings.mcp.dialog.authentication")}</p>
          <RadioGroup
            value={authMode}
            onValueChange={(value) =>
              setAuthMode(value === "static" ? "static" : value === "oauth" ? "oauth" : "none")
            }
            aria-label={t("settings.mcp.dialog.authentication")}
            className="flex gap-4"
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="none" id="mcp-auth-none" />
              <Label htmlFor="mcp-auth-none">{t("settings.mcp.dialog.authNone")}</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="static" id="mcp-auth-static" />
              <Label htmlFor="mcp-auth-static">{t("settings.mcp.dialog.authStatic")}</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="oauth" id="mcp-auth-oauth" />
              <Label htmlFor="mcp-auth-oauth">{t("settings.mcp.dialog.authOauth")}</Label>
            </div>
          </RadioGroup>

          {authMode === "oauth" ? (
            <div className="space-y-3">
              <div className="space-y-2">
                <Label htmlFor="mcp-oauth-provider">
                  {t("settings.mcp.dialog.oauthProvider")}
                </Label>
                <NativeSelect
                  id="mcp-oauth-provider"
                  value={oauthProvider}
                  onChange={(event) => handleProviderChange(event.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="">—</option>
                  {oauthProvider !== "" && !providerIds.includes(oauthProvider) ? (
                    <option value={oauthProvider}>
                      {t(`settings.mcp.oauth.provider.${oauthProvider}`, {
                        defaultValue: oauthProvider,
                      })}
                    </option>
                  ) : null}
                  {providerIds.map((id) => (
                    <option key={id} value={id}>
                      {t(`settings.mcp.oauth.provider.${id}`, { defaultValue: id })}
                    </option>
                  ))}
                </NativeSelect>
                {providersUnavailable ? (
                  <p className="text-xs text-muted-foreground">
                    {t("settings.mcp.dialog.oauthProvidersUnavailable")}
                  </p>
                ) : null}
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">{t("settings.mcp.dialog.oauthScopes")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("settings.mcp.dialog.oauthScopesHint")}
                </p>
                {selectedScopeOptions.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("settings.mcp.oauth.noScopes")}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {selectedScopeOptions.map((scope, index) => {
                      const scopeId = `mcp-oauth-scope-${index}`;
                      return (
                        <div key={scope} className="flex items-center gap-2">
                          <Checkbox
                            id={scopeId}
                            checked={oauthScopes.includes(scope)}
                            onCheckedChange={(checked) =>
                              setOauthScopes((current) =>
                                checked === true
                                  ? current.includes(scope)
                                    ? current
                                    : [...current, scope]
                                  : current.filter((item) => item !== scope),
                              )
                            }
                          />
                          <Label htmlFor={scopeId} className="font-normal break-all">
                            {scope}
                          </Label>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">
                  {t("settings.mcp.dialog.oauthClientCredentials")}
                </p>
                <p
                  id="mcp-oauth-client-credentials-hint"
                  className="break-words text-xs text-muted-foreground"
                >
                  {t("settings.mcp.dialog.oauthClientCredentialsHint")}
                </p>
                <p
                  id="mcp-oauth-client-status"
                  className="break-words text-xs text-muted-foreground"
                >
                  {oauthClientStatusCopy}
                </p>
                <div className="space-y-2">
                  <Label htmlFor="mcp-oauth-client-id">
                    {t("settings.mcp.dialog.oauthClientId")}
                  </Label>
                  <Input
                    id="mcp-oauth-client-id"
                    value={oauthClientId}
                    onChange={(event) => {
                      setOauthClientId(event.target.value);
                      // WR-01: a pending provider change keeps the clear flag
                      // until the new provider has a complete pair (a
                      // secret-requiring provider needs the secret too; a
                      // public client is complete with the id alone).
                      if (
                        event.target.value.trim() !== "" &&
                        (!providerChangedFromSaved || requiresSecret === false)
                      ) {
                        setClearOAuthClientCredentials(false);
                      }
                    }}
                    autoComplete="off"
                    aria-describedby="mcp-oauth-client-credentials-hint mcp-oauth-client-status"
                  />
                </div>
                {requiresSecret !== false ? (
                  <div className="space-y-2">
                    <Label htmlFor="mcp-oauth-client-secret">
                      {t("settings.mcp.dialog.oauthClientSecret")}
                    </Label>
                    <Input
                      id="mcp-oauth-client-secret"
                      type="password"
                      autoComplete="new-password"
                      value={oauthClientSecret}
                      placeholder={
                        hasOAuthClientSecret
                          ? t("settings.mcp.dialog.oauthClientSecretPlaceholder")
                          : undefined
                      }
                      onChange={(event) => {
                        setOauthClientSecret(event.target.value);
                        if (event.target.value !== "") {
                          setClearOAuthClientCredentials(false);
                        }
                      }}
                      aria-describedby="mcp-oauth-client-secret-hint"
                    />
                    <p
                      id="mcp-oauth-client-secret-hint"
                      className="break-words text-xs text-muted-foreground"
                    >
                      {hasOAuthClientSecret
                        ? t("settings.mcp.dialog.oauthClientSecretConfiguredHint")
                        : t("settings.mcp.dialog.oauthClientSecretHint")}
                    </p>
                  </div>
                ) : (
                  <p className="break-words text-xs text-muted-foreground">
                    {t("settings.mcp.dialog.oauthPublicClientHint")}
                  </p>
                )}
                {clearOAuthClientCredentials ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    {t("settings.mcp.dialog.oauthClientClearPending")}
                  </p>
                ) : null}
                {showRemoveCredentials ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setClearOpen(true)}
                  >
                    {t("settings.mcp.dialog.oauthClientClear")}
                  </Button>
                ) : null}
                {connection !== null && rowHasSavedOAuthOverride ? (
                  <AlertDialog open={clearOpen} onOpenChange={setClearOpen}>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          {t("settings.mcp.dialog.oauthClientClearTitle")}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          {t("settings.mcp.dialog.oauthClientClearBody")}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => {
                            setClearOAuthClientCredentials(true);
                            setOauthClientId("");
                            setOauthClientSecret("");
                            setClearOpen(false);
                          }}
                        >
                          {t("settings.mcp.dialog.oauthClientClearConfirm")}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                ) : null}
              </div>
            </div>
          ) : authMode === "static" ? (
            <div className="space-y-2">
              <Label htmlFor="mcp-credential">
                {t("settings.mcp.dialog.credential")}
              </Label>
              <Input
                id="mcp-credential"
                type="password"
                autoComplete="new-password"
                value={credential}
                onChange={(event) => setCredential(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {hasReusableStaticCredential
                  ? t("settings.mcp.dialog.credentialConfigured")
                  : t("settings.mcp.dialog.credentialHint")}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="mcp-auth-header-name">
                    {t("settings.mcp.dialog.authHeaderName")}
                  </Label>
                  <Input
                    id="mcp-auth-header-name"
                    value={authHeaderName}
                    onChange={(event) => setAuthHeaderName(event.target.value)}
                    autoComplete="off"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="mcp-auth-value-prefix">
                    {t("settings.mcp.dialog.authValuePrefix")}
                  </Label>
                  <Input
                    id="mcp-auth-value-prefix"
                    value={authValuePrefix}
                    onChange={(event) => setAuthValuePrefix(event.target.value)}
                    autoComplete="off"
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("settings.mcp.dialog.authShapeHint")}
              </p>
            </div>
          ) : null}
        </div>

        {authMode !== "oauth" ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("settings.mcp.dialog.headers")}</p>
            {headers.map((row, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  aria-label={t("settings.mcp.dialog.headerName")}
                  value={row.name}
                  placeholder={t("settings.mcp.dialog.headerName")}
                  onChange={(event) =>
                    setHeaders((current) =>
                      current.map((item, i) =>
                        i === index ? { ...item, name: event.target.value } : item,
                      ),
                    )
                  }
                />
                <Input
                  aria-label={t("settings.mcp.dialog.headerValue")}
                  value={row.value}
                  placeholder={t("settings.mcp.dialog.headerValue")}
                  onChange={(event) =>
                    setHeaders((current) =>
                      current.map((item, i) =>
                        i === index ? { ...item, value: event.target.value } : item,
                      ),
                    )
                  }
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("settings.mcp.dialog.removeHeader", { index: index + 1 })}
                  onClick={() => setHeaders((current) => current.filter((_, i) => i !== index))}
                >
                  <X aria-hidden />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setHeaders((current) => [...current, { name: "", value: "" }])}
            >
              {t("settings.mcp.dialog.addHeader")}
            </Button>
          </div>
        ) : null}

        {oauthRetargetWarning ? (
          <p
            role="status"
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
          >
            {t("settings.mcp.dialog.oauthRetargetWarning")}
          </p>
        ) : null}

        {credentialsDraftChanged ? (
          <p
            role="status"
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
          >
            {t("settings.mcp.dialog.oauthCredentialsChangeWarning")}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );

    footer = (
      <>
        <Button
          type="button"
          variant="secondary"
          disabled={saving}
          onClick={() => void navigate({ to: "/mcp-connections" })}
        >
          {t("common.cancel")}
        </Button>
        <Button type="button" onClick={() => void submit()} disabled={saving || blocked}>
          {saving
            ? t("settings.mcp.dialog.saving")
            : t(connection ? "settings.mcp.dialog.submitEdit" : "settings.mcp.dialog.submitCreate")}
        </Button>
      </>
    );
  }

  return (
    <FormPage
      items={[
        breadcrumbLink(breadcrumbTargets.mcpConnections, t, reach),
        {
          label: isEdit
            ? (connection?.name ?? t("routeMeta.mcpConnectionEdit.title"))
            : t("routeMeta.mcpConnectionNew.title"),
        },
      ]}
      title={t(isEdit ? "routeMeta.mcpConnectionEdit.title" : "routeMeta.mcpConnectionNew.title")}
      description={t("settings.mcp.dialog.description")}
      footer={footer}
    >
      {content}
    </FormPage>
  );
}

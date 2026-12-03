// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { UserPlus, X } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import {
  WORKSPACE_ACCESS_ROLES,
  type WorkspaceAccessGrant,
  type WorkspaceAccessRole,
} from "@/lib/workspace-access-types";
import type { WorkspaceSummary } from "@/lib/workspace-types";
import { NativeSelect } from "@/components/ui/native-select";
import {
  useBulkGrantWorkspaceAccess,
  useGrantWorkspaceAccess,
  useRevokeWorkspaceAccess,
  useWorkspaceAccess,
  useWorkspaceUsers,
} from "@/queries/use-workspace-access";

function grantLabel(grant: WorkspaceAccessGrant): string {
  return grant.username ?? grant.userId;
}

function formatGrantedAt(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  // Same explicit locale as the rest of the knowledge area: the browser locale
  // must not decide how an Italian interface shows dates.
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString("it-IT");
}

/**
 * Access management for one workspace: who has a grant, granting a new one, and
 * revoking an existing one. The server owns authorization — this dialog only
 * reflects what it answers.
 */
export function WorkspaceAccessDialog({
  workspace,
  onClose,
}: {
  workspace: WorkspaceSummary;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accessQuery = useWorkspaceAccess(workspace.id);
  // The user picker only makes sense once the current grants are known: until
  // then every user looks available.
  const usersQuery = useWorkspaceUsers(accessQuery.isSuccess);
  const grantAccess = useGrantWorkspaceAccess(workspace.id);
  const bulkGrantAccess = useBulkGrantWorkspaceAccess(workspace.id);
  const revokeAccess = useRevokeWorkspaceAccess(workspace.id);
  const [error, setError] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedRole, setSelectedRole] = useState<WorkspaceAccessRole>("editor");
  const [bulkUserIds, setBulkUserIds] = useState<string[]>([]);
  const [bulkRole, setBulkRole] = useState<WorkspaceAccessRole>("viewer");
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);

  const grants = accessQuery.data ?? [];
  const grantedIds = new Set(grants.map((grant) => grant.userId));
  const candidates = (usersQuery.data ?? []).filter((user) => !grantedIds.has(user.id));
  // A selection only counts while the user is still grantable.
  const selectedBulkIds = bulkUserIds.filter((id) => candidates.some((user) => user.id === id));

  const handleGrant = async () => {
    if (!selectedUserId) return;
    setError(null);
    try {
      await grantAccess.mutateAsync({ userId: selectedUserId, role: selectedRole });
      setSelectedUserId("");
      toast.success(t("knowledge.workspaces.access.granted"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("knowledge.workspaces.access.grantError"));
    }
  };

  const handleBulkGrant = async () => {
    if (selectedBulkIds.length === 0) return;
    setError(null);
    setBulkNotice(null);
    try {
      const result = await bulkGrantAccess.mutateAsync({
        userIds: selectedBulkIds,
        role: bulkRole,
      });
      if (result.failed.length === 0) {
        setBulkUserIds([]);
        toast.success(t("knowledge.workspaces.access.granted"));
        return;
      }
      // A partial result is not a success: name who was left out and keep only
      // those selected, so the next click retries exactly them.
      const failedNames = result.failed.map(
        (failure) =>
          usersQuery.data?.find((user) => user.id === failure.userId)?.displayName ??
          failure.userId,
      );
      setBulkNotice(
        t("knowledge.workspaces.access.bulkPartial", { failed: failedNames.join(", ") }),
      );
      setBulkUserIds(
        selectedBulkIds.filter((id) => result.failed.some((failure) => failure.userId === id)),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("knowledge.workspaces.access.grantError"));
    }
  };

  const toggleBulkUser = (userId: string) => {
    setBulkUserIds((previous) =>
      previous.includes(userId) ? previous.filter((id) => id !== userId) : [...previous, userId],
    );
  };

  const handleRevoke = async (grant: WorkspaceAccessGrant) => {
    setError(null);
    try {
      await revokeAccess.mutateAsync(grant.userId);
      toast.success(t("knowledge.workspaces.access.revoked"));
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : t("knowledge.workspaces.access.revokeError"),
      );
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">
            {t("knowledge.workspaces.access.title", { name: workspace.name })}
          </DialogTitle>
          <DialogDescription>{t("knowledge.workspaces.access.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          {accessQuery.isSuccess ? (
            <div className="space-y-2">
              {usersQuery.isError ? (
                <div
                  data-testid="workspace-access-users-error"
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
                >
                  <span className="text-sm text-destructive">
                    {t("knowledge.workspaces.access.usersError")}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void usersQuery.refetch()}
                  >
                    {t("knowledge.workspaces.access.retryUsers")}
                  </Button>
                </div>
              ) : null}

              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <Label htmlFor="workspace-access-user">
                    {t("knowledge.workspaces.access.selectUser")}
                  </Label>
                  <NativeSelect
                    id="workspace-access-user"
                    value={selectedUserId}
                    onChange={(event) => setSelectedUserId(event.target.value)}
                    disabled={usersQuery.isLoading}
                    className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-ring/60"
                  >
                    <option value="">
                      {usersQuery.isLoading
                        ? t("common.loading")
                        : t("knowledge.workspaces.access.selectUserPlaceholder")}
                    </option>
                    {candidates.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.displayName}
                      </option>
                    ))}
                  </NativeSelect>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="workspace-access-role">
                    {t("knowledge.workspaces.access.role")}
                  </Label>
                  <NativeSelect
                    id="workspace-access-role"
                    value={selectedRole}
                    onChange={(event) => setSelectedRole(event.target.value as WorkspaceAccessRole)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none focus:border-ring/60"
                  >
                    {WORKSPACE_ACCESS_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {t(`knowledge.workspaces.access.roles.${role}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>

                <Button
                  type="button"
                  onClick={() => void handleGrant()}
                  disabled={!selectedUserId || grantAccess.isPending}
                >
                  <UserPlus className="mr-2 h-4 w-4" />
                  {t("knowledge.workspaces.access.grant")}
                </Button>
              </div>

              {!usersQuery.isError && !usersQuery.isLoading && usersQuery.data?.length === 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    {t("knowledge.workspaces.access.noUsers")}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void usersQuery.refetch()}
                  >
                    {t("knowledge.workspaces.access.reloadUsers")}
                  </Button>
                </div>
              ) : null}

              {!usersQuery.isError &&
              !usersQuery.isLoading &&
              (usersQuery.data?.length ?? 0) > 0 &&
              candidates.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("knowledge.workspaces.access.noCandidates")}
                </p>
              ) : null}
            </div>
          ) : null}

          {candidates.length > 0 ? (
            <div className="space-y-2 rounded-xl border p-3">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t("knowledge.workspaces.access.bulkTitle")}
              </p>
              <div className="max-h-32 space-y-1 overflow-y-auto">
                {candidates.map((user) => (
                  <label key={user.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedBulkIds.includes(user.id)}
                      onChange={() => toggleBulkUser(user.id)}
                      className="h-4 w-4 rounded border"
                    />
                    <span>{user.displayName}</span>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor="workspace-access-bulk-role">
                    {t("knowledge.workspaces.access.bulkRole")}
                  </Label>
                  <NativeSelect
                    id="workspace-access-bulk-role"
                    value={bulkRole}
                    onChange={(event) => setBulkRole(event.target.value as WorkspaceAccessRole)}
                    className="rounded-lg border px-3 py-2 text-sm outline-none focus:border-ring/60"
                  >
                    {WORKSPACE_ACCESS_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {t(`knowledge.workspaces.access.roles.${role}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleBulkGrant()}
                  disabled={selectedBulkIds.length === 0 || bulkGrantAccess.isPending}
                >
                  {t("knowledge.workspaces.access.bulkGrant")}
                </Button>
              </div>
              {bulkNotice ? (
                <p role="status" className="text-sm text-destructive">
                  {bulkNotice}
                </p>
              ) : null}
            </div>
          ) : null}

          <section className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t("knowledge.workspaces.access.listLabel")}
            </h3>

            {accessQuery.isLoading ? (
              <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
            ) : accessQuery.isError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 px-3 py-2"
              >
                <span className="text-sm text-destructive">
                  {accessQuery.error instanceof ApiError
                    ? accessQuery.error.message
                    : t("knowledge.workspaces.access.loadError")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void accessQuery.refetch()}
                >
                  {t("knowledge.workspaces.access.retry")}
                </Button>
              </div>
            ) : grants.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("knowledge.workspaces.access.empty")}
              </p>
            ) : (
              <ul
                aria-label={t("knowledge.workspaces.access.listLabel")}
                className="divide-y overflow-hidden rounded-xl border"
              >
                {grants.map((grant) => {
                  const label = grantLabel(grant);
                  const grantedAt = formatGrantedAt(grant.grantedAt);
                  return (
                    <li
                      key={grant.userId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm">{label}</p>
                        {grantedAt ? (
                          <p className="text-xs text-muted-foreground">{grantedAt}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {grant.role ? (
                          <Badge variant="outline">
                            {t(`knowledge.workspaces.access.roles.${grant.role}`)}
                          </Badge>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          aria-label={t("knowledge.workspaces.access.revoke", { name: label })}
                          disabled={revokeAccess.isPending}
                          onClick={() => void handleRevoke(grant)}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

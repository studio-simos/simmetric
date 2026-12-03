// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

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
import { ApiError } from "@/lib/api";
import { QUOTA_BAND_CLASS, quotaBand } from "@/lib/quota-band";
import type { AdminUser } from "@/lib/user-types";
import { useMe } from "@/queries/use-auth";
import { useUserQuota } from "@/queries/use-quota";
import { useAdminUsers, useDeleteUser } from "@/queries/use-users";
import { UserDialog } from "./user-dialog";
import { UserPasswordDialog } from "./user-password-dialog";
import { UserQuotaDialog } from "./user-quota-dialog";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The server gates every mutation below on `admin:settings` (its `requireAdmin`
 * seam), so that — and not `admin:users` — is what the buttons mirror. The list
 * itself is visible to anyone, already scoped by the server to who they may
 * see.
 */
export function UsersPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const usersQuery = useAdminUsers();
  const canWrite = (me.data?.permissions ?? []).includes("admin:settings");
  // The server gates GET/PUT /quota/:userId on this permission; the row must
  // mirror it so an unprivileged row issues no request at all.
  const canManageQuota = (me.data?.permissions ?? []).includes("agency:users:manage");
  const currentUserId = me.data?.id;
  const users = usersQuery.data ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [editUser, setEditUser] = useState<AdminUser | null>(null);
  const [passwordUser, setPasswordUser] = useState<AdminUser | null>(null);

  const body = (() => {
    if (usersQuery.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }

    if (usersQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.users.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void usersQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (users.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.users.empty")}</p>;
    }

    return (
      <ul className="divide-y">
        {users.map((user) => (
          <UserRow
            key={user.id}
            user={user}
            canWrite={canWrite}
            canManageQuota={canManageQuota}
            isSelf={user.id === currentUserId}
            onEdit={() => setEditUser(user)}
            onResetPassword={() => setPasswordUser(user)}
          />
        ))}
      </ul>
    );
  })();

  return (
    <div className="space-y-4">
      {canWrite ? (
        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
            {t("settings.users.create")}
          </Button>
        </div>
      ) : null}

      {body}

      {createOpen ? <UserDialog user={null} onClose={() => setCreateOpen(false)} /> : null}
      {editUser ? <UserDialog user={editUser} onClose={() => setEditUser(null)} /> : null}
      {passwordUser ? (
        <UserPasswordDialog user={passwordUser} onClose={() => setPasswordUser(null)} />
      ) : null}
    </div>
  );
}

function formatCreatedAt(value: string | null, locale: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

/** The server divides bytes by 1e9, so the row speaks decimal GB too. */
const BYTES_PER_GB = 1_000_000_000;

function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

function formatGb(bytes: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bytes / BYTES_PER_GB);
}

function UserRow({
  user,
  canWrite,
  canManageQuota,
  isSelf,
  onEdit,
  onResetPassword,
}: {
  user: AdminUser;
  canWrite: boolean;
  canManageQuota: boolean;
  isSelf: boolean;
  onEdit: () => void;
  onResetPassword: () => void;
}) {
  const { t, i18n } = useTranslation();
  const remove = useDeleteUser();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const createdAt = formatCreatedAt(user.createdAt, i18n.language);
  // `enabled` is what keeps a row the caller may not manage request-free.
  const quota = useUserQuota(user.id, canManageQuota);
  const usage = quota.data ?? null;

  const tokenLimit = usage?.tokens?.limit ?? null;
  const tokenUsed = usage?.tokens?.used ?? 0;
  const tokenUnset =
    usage?.tokens == null ||
    tokenLimit === null ||
    usage.tokens.source === "unlimited" ||
    usage.tokens.source === "unset";
  const tokenText =
    tokenUnset || tokenLimit === null
      ? "—"
      : `${formatNumber(tokenUsed, i18n.language)} / ${formatNumber(tokenLimit, i18n.language)}`;

  const storage = usage?.storage ?? null;
  const storageLimitBytes =
    storage?.limitGb != null ? storage.limitGb * BYTES_PER_GB : null;
  const storageUnset =
    storage == null ||
    storageLimitBytes === null ||
    storage.source === "unlimited" ||
    storage.source === "unset";
  const storageText =
    storage !== null && storageLimitBytes !== null && !storageUnset
      ? `${formatGb(storage.usedBytes, i18n.language)} / ${formatGb(storageLimitBytes, i18n.language)} GB`
      : "—";

  const confirmDelete = () => {
    remove.mutate(user.id, {
      onSuccess: () => {
        setConfirmOpen(false);
        toast.success(t("settings.users.deleted"));
      },
      onError: (err) => {
        setConfirmOpen(false);
        toast.error(messageFor(err, t("settings.users.deleteError")));
      },
    });
  };

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-medium">{user.username}</p>
        {user.email ? <p className="text-sm text-muted-foreground">{user.email}</p> : null}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          {/* A row with no roles has no roles: labelling it "user" would be a
              claim about permissions nobody made. */}
          {user.roles.length === 0 ? (
            <Badge variant="outline" className="text-muted-foreground">
              {t("settings.users.noRole")}
            </Badge>
          ) : (
            user.roles.map((role) => <Badge key={role.id}>{role.name}</Badge>)
          )}
          {user.permissions.includes("admin:settings") ? (
            <Badge variant="secondary">{t("settings.users.adminBadge")}</Badge>
          ) : null}
        </div>
        {canManageQuota ? (
          <div
            role="group"
            aria-label={t("settings.users.quota.indicatorFor", { name: user.username })}
            className="mt-1 flex flex-wrap items-center gap-2 text-xs"
          >
            {quota.isLoading ? (
              <span className="text-muted-foreground">…</span>
            ) : quota.isError ? (
              <span className="text-destructive">{t("settings.users.quota.loadFailed")}</span>
            ) : usage === null ? (
              <span className="text-muted-foreground">{t("settings.quota.unavailable")}</span>
            ) : (
              <>
                <span
                  className={QUOTA_BAND_CLASS[quotaBand(tokenUsed, tokenLimit)]}
                  title={tokenUnset ? t("settings.users.quota.unsetTitle") : undefined}
                >
                  {tokenText}
                </span>
                {storage !== null ? (
                  <span
                    className={QUOTA_BAND_CLASS[quotaBand(storage.usedBytes, storageLimitBytes)]}
                    title={storageUnset ? t("settings.users.quota.unsetTitle") : undefined}
                  >
                    {storageText}
                  </span>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {user.permissions.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.users.noPermissions")}
          </p>
        ) : (
          <p
            className="mt-1 text-xs text-muted-foreground"
            aria-label={t("settings.users.permissionsPreview", {
              list: user.permissions.join(", "),
            })}
          >
            {user.permissions.slice(0, 3).join(", ")}
            {user.permissions.length > 3 ? ` +${user.permissions.length - 3}` : ""}
          </p>
        )}
        {createdAt ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.users.createdAt", { date: createdAt })}
          </p>
        ) : null}
      </div>

      {canWrite || canManageQuota ? (
        <div className="flex flex-wrap items-center gap-2">
          {/* The quota action sits outside the admin:settings gate: a sponsor
              holding agency:users:manage manages storage without user CRUD. */}
          {canManageQuota ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={t("settings.users.quota.manageFor", { name: user.username })}
              onClick={() => setQuotaOpen(true)}
            >
              {t("settings.users.quota.manage")}
            </Button>
          ) : null}
          {canWrite ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                aria-label={t("settings.users.editFor", { name: user.username })}
                onClick={onEdit}
              >
                {t("settings.users.edit")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={t("settings.users.resetPasswordFor", { name: user.username })}
                onClick={onResetPassword}
              >
                {t("settings.users.resetPassword")}
              </Button>
              {/* The server refuses to delete your own account; offering the
                  button would be offering a guaranteed 400. */}
              {isSelf ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive"
                  disabled={remove.isPending}
                  aria-label={t("settings.users.deleteFor", { name: user.username })}
                  onClick={() => setConfirmOpen(true)}
                >
                  {t("settings.users.delete")}
                </Button>
              )}
            </>
          ) : null}
        </div>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.users.deleteTitle", { name: user.username })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("settings.users.deleteDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              {t("settings.users.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {quotaOpen ? (
        <UserQuotaDialog
          user={user}
          canEditLimits={canWrite}
          onClose={() => setQuotaOpen(false)}
        />
      ) : null}
    </li>
  );
}

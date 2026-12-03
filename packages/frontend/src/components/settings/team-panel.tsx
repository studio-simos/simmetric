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
import type { AgencySubUser, CreatedSubUser } from "@/lib/agency-types";
import { useMe, useMenuSections } from "@/queries/use-auth";
import {
  useAgencyCeiling,
  useAgencyUsers,
  useRemoveSubUser,
  useResetSubUserPassword,
  useSetSubUserDisabled,
} from "@/queries/use-agency-users";
import { AgencyPermissionsDialog } from "./agency-permissions-dialog";
import { AgencyTempPasswordDialog } from "./agency-temp-password-dialog";
import { AgencyUserDialog } from "./agency-user-dialog";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The agency's own sub-users. Every route is behind `agency:users:manage` —
 * deliberately not `requireAdmin` — so the panel gates on that permission and
 * fetches nothing for someone who would only get a 403. Creating needs one
 * thing more: the `team` section mustbe modifiable for this actor, which the
 * server enforces with `assertSectionModify`.
 */
export function TeamPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const sections = useMenuSections();
  const canRead = (me.data?.permissions ?? []).includes("agency:users:manage");
  const canCreate = canRead && (sections.data?.settingsModify ?? []).includes("team");

  const usersQuery = useAgencyUsers(canRead);
  const ceilingQuery = useAgencyCeiling(canRead);
  const users = usersQuery.data ?? [];
  const ceiling = ceilingQuery.data ?? null;

  const [createOpen, setCreateOpen] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [permissionsUser, setPermissionsUser] = useState<AgencySubUser | null>(null);

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    // A failed read is not a missing permission: saying "restricted" would send
    // an agency looking for a problem that is not theirs.
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.team.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!canRead) {
    return <p className="text-sm text-muted-foreground">{t("settings.team.reserved")}</p>;
  }

  const onCreated = (created: CreatedSubUser) => {
    toast.success(t("settings.team.created"));
    // The generated password exists only in this response: show it now.
    if (created.generatedPassword) setTempPassword(created.generatedPassword);
  };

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
          <p className="text-sm text-muted-foreground">{t("settings.team.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void usersQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (users.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.team.empty")}</p>;
    }

    return (
      <ul className="divide-y">
        {users.map((user) => (
          <TeamRow
            key={user.id}
            user={user}
            onReset={(password) => setTempPassword(password)}
            onEditPermissions={() => setPermissionsUser(user)}
          />
        ))}
      </ul>
    );
  })();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {ceiling ? (
          <Badge variant="outline">
            {ceiling.maxSponsoredUsers > 0
              ? t("settings.team.ceiling", {
                  active: ceiling.active,
                  max: ceiling.maxSponsoredUsers,
                })
              : // The server reports `null` as 0, and an administrator — the one
                // actor who overrides the ceiling — is exactly who has `null`.
                // Printing "3 di 0" would invent a quota they do not have.
                t("settings.team.ceilingActive", { active: ceiling.active })}
          </Badge>
        ) : (
          <span />
        )}
        {canCreate ? (
          <Button type="button" size="sm" onClick={() => setCreateOpen(true)}>
            {t("settings.team.create")}
          </Button>
        ) : null}
      </div>

      {sections.isLoading ? null : sections.isError ? (
        // A failed read is not a role that cannot modify the section: saying so
        // would send the person to their administrator for a server fault.
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">{t("settings.team.sectionsError")}</p>
          <Button type="button" variant="ghost" size="sm" onClick={() => void sections.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : !canCreate ? (
        <p className="text-xs text-muted-foreground">{t("settings.team.createLocked")}</p>
      ) : null}

      {body}

      {createOpen ? (
        <AgencyUserDialog onClose={() => setCreateOpen(false)} onCreated={onCreated} />
      ) : null}
      {tempPassword !== null ? (
        <AgencyTempPasswordDialog password={tempPassword} onClose={() => setTempPassword(null)} />
      ) : null}
      {permissionsUser ? (
        <AgencyPermissionsDialog user={permissionsUser} onClose={() => setPermissionsUser(null)} />
      ) : null}
    </div>
  );
}

function TeamRow({
  user,
  onReset,
  onEditPermissions,
}: {
  user: AgencySubUser;
  onReset: (password: string) => void;
  onEditPermissions: () => void;
}) {
  const { t } = useTranslation();
  const setDisabled = useSetSubUserDisabled();
  const resetPassword = useResetSubUserPassword();
  const removeUser = useRemoveSubUser();
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const disable = () => {
    setDisabled.mutate(
      { id: user.id, disabled: true },
      {
        onSuccess: () => toast.success(t("settings.team.disabledToast")),
        onError: (error) => toast.error(messageFor(error, t("settings.team.disableFailed"))),
      },
    );
  };

  const enable = () => {
    setDisabled.mutate(
      { id: user.id, disabled: false },
      {
        onSuccess: () => toast.success(t("settings.team.enabled")),
        onError: (error) => toast.error(messageFor(error, t("settings.team.enableFailed"))),
      },
    );
  };

  const reset = () => {
    resetPassword.mutate(user.id, {
      onSuccess: (result) => {
        onReset(result.tempPassword);
        // The dialog shows it; the MutationCache must not keep it afterwards.
        resetPassword.reset();
      },
      onError: (error) => toast.error(messageFor(error, t("settings.team.resetFailed"))),
    });
  };

  const remove = () => {
    removeUser.mutate(user.id, {
      onSuccess: () => toast.success(t("settings.team.removedToast")),
      onError: (error) => toast.error(messageFor(error, t("settings.team.removeFailed"))),
    });
  };

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{user.username}</span>
          {user.disabledAt ? (
            <Badge variant="outline">{t("settings.team.disabledBadge")}</Badge>
          ) : user.mustChangePassword ? (
            <Badge variant="outline">{t("settings.team.pendingBadge")}</Badge>
          ) : null}
        </div>
        <p className="truncate text-xs text-muted-foreground">{user.email}</p>
      </div>
      <div className="flex flex-wrap gap-1">
        {user.disabledAt ? (
          <Button type="button" variant="ghost" size="sm" onClick={enable}>
            {t("settings.team.enable")}
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDisable(true)}>
            {t("settings.team.disable")}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmReset(true)}>
          {t("settings.team.resetPassword")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onEditPermissions}>
          {t("settings.team.permissionsButton")}
        </Button>
        {/* Offered on EVERY row, active or suspended: a suspension still holds
            the seat, so removal is the one action that recovers it. */}
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmRemove(true)}>
          {t("settings.team.remove")}
        </Button>
      </div>

      <AlertDialog open={confirmDisable} onOpenChange={setConfirmDisable}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.team.disableTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.team.disableDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmDisable(false);
                disable();
              }}
            >
              {t("settings.team.disableConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.team.resetTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.team.resetDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmReset(false);
                reset();
              }}
            >
              {t("settings.team.resetConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.team.removeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.team.removeDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmRemove(false);
                remove();
              }}
            >
              {t("settings.team.removeConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

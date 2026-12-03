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
import type { RoleView } from "@/lib/role-view";
import { useMe } from "@/queries/use-auth";
import { useDeleteRole, useRoles } from "@/queries/use-roles";
import { RoleDialog } from "./role-dialog";
import { RoleVisibilityDialog } from "./role-visibility-dialog";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

export function RolesPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const rolesQuery = useRoles();
  // Every /roles route is requireAdmin, which the server defines as holding
  // admin:settings — not admin:roles, which exists in the vocabulary but is
  // checked nowhere.
  const canWrite = (me.data?.permissions ?? []).includes("admin:settings");
  const roles = rolesQuery.data ?? [];
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogRole, setDialogRole] = useState<RoleView | null>(null);
  const [visibilityRole, setVisibilityRole] = useState<RoleView | null>(null);

  const openDialog = (role: RoleView | null) => {
    setDialogRole(role);
    setDialogOpen(true);
  };

  const body = (() => {
    if (rolesQuery.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }

    if (rolesQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.roles.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void rolesQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (roles.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.roles.empty")}</p>;
    }

    return (
      <ul className="divide-y">
        {roles.map((role) => (
          <RoleRow
            key={role.id}
            role={role}
            canWrite={canWrite}
            onEdit={() => openDialog(role)}
            onEditVisibility={() => setVisibilityRole(role)}
          />
        ))}
      </ul>
    );
  })();

  return (
    <div className="space-y-4">
      {canWrite ? (
        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={() => openDialog(null)}>
            {t("settings.roles.create")}
          </Button>
        </div>
      ) : null}

      {body}

      {dialogOpen ? <RoleDialog role={dialogRole} onClose={() => setDialogOpen(false)} /> : null}
      {visibilityRole ? (
        <RoleVisibilityDialog role={visibilityRole} onClose={() => setVisibilityRole(null)} />
      ) : null}
    </div>
  );
}

function RoleRow({
  role,
  canWrite,
  onEdit,
  onEditVisibility,
}: {
  role: RoleView;
  canWrite: boolean;
  onEdit: () => void;
  onEditVisibility: () => void;
}) {
  const { t } = useTranslation();
  const remove = useDeleteRole();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const confirmDelete = () => {
    remove.mutate(role.id, {
      onSuccess: () => setConfirmOpen(false),
      onError: (err) => {
        setConfirmOpen(false);
        toast.error(messageFor(err, t("settings.roles.deleteError")));
      },
    });
  };

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">{role.name}</p>
          {role.isDefault ? <Badge>{t("settings.roles.default")}</Badge> : null}
        </div>
        {role.description ? (
          <p className="mt-1 text-sm text-muted-foreground">{role.description}</p>
        ) : null}
        <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span>{t("settings.roles.permissionCount", { count: role.permissions.length })}</span>
          <span aria-hidden>·</span>
          <span>{t("settings.roles.menuCount", { count: role.menuSections.length })}</span>
        </p>
      </div>

      {canWrite ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={t("settings.roles.editFor", { name: role.name })}
            onClick={onEdit}
          >
            {t("settings.roles.edit")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("settings.visibility.openFor", { name: role.name })}
            onClick={onEditVisibility}
          >
            {t("settings.visibility.open")}
          </Button>
          {role.isDefault ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive"
              disabled={remove.isPending}
              aria-label={t("settings.roles.deleteFor", { name: role.name })}
              onClick={() => setConfirmOpen(true)}
            >
              {t("settings.roles.delete")}
            </Button>
          )}
        </div>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.roles.deleteTitle", { name: role.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("settings.roles.deleteDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              {t("settings.roles.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

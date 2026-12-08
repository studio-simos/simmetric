// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { MENU_SECTIONS, PERMISSION_NAMES } from "@simmetric-chat/shared/constants/permissions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { PERMISSION_GROUPS } from "@/lib/permission-groups";
import type { RoleView } from "@/lib/role-view";
import { MenuSectionsError, useCreateRole, useRole, useUpdateRole } from "@/queries/use-roles";

const KNOWN_PERMISSIONS = new Set<string>(PERMISSION_NAMES);

function toggle(list: readonly string[], value: string, on: boolean): string[] {
  if (on) return list.includes(value) ? [...list] : [...list, value];
  return list.filter((entry) => entry !== value);
}

function DialogShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t("settings.roles.dialog.description")}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Editing re-reads the role first. Seeding the form from the list snapshot
 * would post a stale permission set back and silently revert a grant made
 * from another session in the meantime.
 */
export function RoleDialog({ role, onClose }: { role: RoleView | null; onClose: () => void }) {
  const { t } = useTranslation();
  const detail = useRole(role?.id ?? null);

  if (!role) return <RoleForm role={null} onClose={onClose} />;

  if (detail.isLoading) {
    return (
      <DialogShell
        title={t("settings.roles.dialog.editTitle", { name: role.name })}
        onClose={onClose}
      >
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </DialogShell>
    );
  }

  if (detail.isError || !detail.data) {
    return (
      <DialogShell
        title={t("settings.roles.dialog.editTitle", { name: role.name })}
        onClose={onClose}
      >
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.roles.dialog.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void detail.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      </DialogShell>
    );
  }

  return <RoleForm role={detail.data} onClose={onClose} />;
}

function RoleForm({ role, onClose }: { role: RoleView | null; onClose: () => void }) {
  const { t } = useTranslation();
  const createRole = useCreateRole();
  const updateRole = useUpdateRole();

  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  // A permission the client does not know must survive the save: dropping it
  // would silently revoke something a newer server granted.
  const [unknown] = useState<string[]>(
    (role?.permissions ?? []).filter((permission) => !KNOWN_PERMISSIONS.has(permission)),
  );
  const [permissions, setPermissions] = useState<string[]>(
    (role?.permissions ?? []).filter((permission) => KNOWN_PERMISSIONS.has(permission)),
  );
  const [menuSections, setMenuSections] = useState<string[]>(role?.menuSections ?? []);
  const [error, setError] = useState<string | null>(null);

  const busy = createRole.isPending || updateRole.isPending;

  const submit = () => {
    const nextName = name.trim();
    const nextDescription = description.trim();
    if (!nextName) {
      setError(t("settings.roles.dialog.nameRequired"));
      return;
    }
    setError(null);

    const allPermissions = [...permissions, ...unknown];
    const done = () => {
      toast.success(role ? t("settings.roles.dialog.updated") : t("settings.roles.dialog.created"));
      onClose();
    };
    const failed = (fallback: string) => (err: unknown) => {
      if (err instanceof MenuSectionsError) {
        setError(t("settings.roles.dialog.menuSectionsError"));
        return;
      }
      setError(err instanceof ApiError && err.message ? err.message : fallback);
    };

    if (role) {
      const menuChanged =
        menuSections.length !== role.menuSections.length ||
        menuSections.some((section) => !role.menuSections.includes(section));
      updateRole.mutate(
        {
          id: role.id,
          patch: {
            // The default role's name is referenced elsewhere: the server and
            // the UI both keep it fixed.
            ...(role.isDefault ? {} : { name: nextName }),
            description: nextDescription.length > 0 ? nextDescription : null,
            permissionNames: allPermissions,
          },
          menuSections: menuChanged ? menuSections : null,
        },
        { onSuccess: done, onError: failed(t("settings.roles.dialog.updateError")) },
      );
      return;
    }

    createRole.mutate(
      {
        name: nextName,
        ...(nextDescription.length > 0 ? { description: nextDescription } : {}),
        permissionNames: allPermissions,
        menuSections,
      },
      { onSuccess: done, onError: failed(t("settings.roles.dialog.createError")) },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {role
              ? t("settings.roles.dialog.editTitle", { name: role.name })
              : t("settings.roles.dialog.createTitle")}
          </DialogTitle>
          <DialogDescription>{t("settings.roles.dialog.description")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
            <div className="grid gap-1.5">
              <Label htmlFor="role-name">{t("settings.roles.dialog.name")}</Label>
              <Input
                id="role-name"
                value={name}
                maxLength={100}
                disabled={role?.isDefault === true}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="role-description">
                {t("settings.roles.dialog.descriptionLabel")}
              </Label>
              <Input
                id="role-description"
                value={description}
                maxLength={500}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
          </div>

          <section className="space-y-3">
            <h2 className="text-sm font-medium">{t("settings.roles.dialog.permissions")}</h2>
            {PERMISSION_GROUPS.map((group) => {
              const selected = group.permissions.filter((permission) =>
                permissions.includes(permission),
              );
              const allChecked = selected.length === group.permissions.length;
              const someChecked = selected.length > 0 && !allChecked;
              const title = t(`settings.roles.permissionGroup.${group.key}`);
              return (
                <div key={group.key} className="rounded-lg border p-3">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={`role-group-${group.key}`}
                      aria-label={t("settings.roles.dialog.selectGroup", { group: title })}
                      checked={allChecked ? true : someChecked ? "indeterminate" : false}
                      onCheckedChange={(checked) => {
                        setPermissions((current) => {
                          const without = current.filter(
                            (entry) => !group.permissions.includes(entry),
                          );
                          return checked === true ? [...without, ...group.permissions] : without;
                        });
                      }}
                    />
                    <Label htmlFor={`role-group-${group.key}`} className="text-sm font-medium">
                      {title}
                    </Label>
                  </div>
                  <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                    {group.permissions.map((permission) => (
                      <label key={permission} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          aria-label={permission}
                          checked={permissions.includes(permission)}
                          onCheckedChange={(checked) =>
                            setPermissions((current) =>
                              toggle(current, permission, checked === true),
                            )
                          }
                        />
                        <span className="font-mono text-xs">{permission}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-medium">{t("settings.roles.dialog.menuSections")}</h2>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {MENU_SECTIONS.map((section) => {
                const label = t(`settings.roles.menuSection.${section}`);
                return (
                  <label key={section} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      aria-label={label}
                      checked={menuSections.includes(section)}
                      onCheckedChange={(checked) =>
                        setMenuSections((current) => toggle(current, section, checked === true))
                      }
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>
          </section>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={submit} disabled={busy}>
            {busy
              ? t("settings.roles.dialog.saving")
              : role
                ? t("settings.roles.dialog.submitEdit")
                : t("settings.roles.dialog.submitCreate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

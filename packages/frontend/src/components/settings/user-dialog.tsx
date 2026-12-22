// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ApiError } from "@/lib/api";
import type { AdminUser } from "@/lib/user-types";
import { useRoles } from "@/queries/use-roles";
import {
  useCreateUser,
  useUpdateUser,
  useUpdateUserRoles,
  UserRolesError,
} from "@/queries/use-users";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * Create and edit share one form, but not one password: a password typed here
 * by an administrator is a password nobody can read back, so edits send the
 * person to the dedicated reset dialog instead of silently overwriting it.
 */
export function UserDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const { t } = useTranslation();
  const rolesQuery = useRoles();
  const roles = rolesQuery.data ?? [];
  const create = useCreateUser();
  const update = useUpdateUser();
  const updateRoles = useUpdateUserRoles();

  const [username, setUsername] = useState(user?.username ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [maxSponsoredUsers, setMaxSponsoredUsers] = useState(
    user?.maxSponsoredUsers == null ? "" : String(user.maxSponsoredUsers),
  );
  const [password, setPassword] = useState("");
  const [roleId, setRoleId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const defaultRoleId = roles.find((role) => role.isDefault)?.id ?? roles[0]?.id ?? "";
  /** The role the radio shows before anyone touches it. */
  const shownRoleId = user ? (user.roles[0]?.id ?? "") : defaultRoleId;
  const selectedRoleId = roleId ?? shownRoleId;
  const rolesUnavailable = rolesQuery.isLoading || rolesQuery.isError;

  const submit = async () => {
    const name = username.trim();
    const mail = email.trim();
    if (name.length < 3) {
      setError(t("settings.users.dialog.usernameTooShort"));
      return;
    }
    if (!mail.includes("@") || mail.length < 3) {
      setError(t("settings.users.dialog.emailInvalid"));
      return;
    }
    if (!user && password.length < 8) {
      setError(t("settings.users.dialog.passwordTooShort"));
      return;
    }
    if (rolesUnavailable) {
      // Creating without them would apply the server's default role while the
      // toast says "user created": a success message about a choice nobody made.
      setError(t("settings.users.dialog.rolesUnavailable"));
      return;
    }

    let parsedCeiling: number | null = null;
    if (user) {
      const raw = maxSponsoredUsers.trim();
      if (raw === "") {
        // Empty clears the ceiling to null; the server treats it as 0 fail-closed.
        parsedCeiling = null;
      } else if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) {
        parsedCeiling = Number(raw);
      } else {
        setError(t("settings.users.dialog.maxSponsoredUsersInvalid"));
        return;
      }
    }

    setError(null);
    setSaving(true);
    try {
      if (user) {
        await update.mutateAsync({
          id: user.id,
          username: name,
          email: mail,
          maxSponsoredUsers: parsedCeiling,
        });
        const held = new Set(user.roles.map((role) => role.id));
        const assign = selectedRoleId && !held.has(selectedRoleId) ? [selectedRoleId] : [];
        // Only the role the radio was showing may be revoked: the others were
        // never on screen, and a save that did not touch roles must not erase
        // an assignment nobody asked to remove.
        const revoke = shownRoleId !== "" && shownRoleId !== selectedRoleId ? [shownRoleId] : [];
        if (assign.length > 0 || revoke.length > 0) {
          await updateRoles.mutateAsync({ userId: user.id, assign, revoke });
        }
        toast.success(t("settings.users.dialog.updated"));
      } else {
        const roleName = roles.find((role) => role.id === selectedRoleId)?.name ?? "";
        await create.mutateAsync({ username: name, email: mail, password, roleName });
        toast.success(t("settings.users.dialog.created"));
      }
      onClose();
    } catch (err) {
      if (err instanceof UserRolesError) {
        // Both halves of the save are reported separately: after a failed
        // revocation the person holds the new role *and* the old one.
        setError(
          t(
            err.stage === "revoke"
              ? "settings.users.dialog.rolesRevokeError"
              : "settings.users.dialog.rolesError",
          ),
        );
        return;
      }
      setError(
        messageFor(
          err,
          t(user ? "settings.users.dialog.updateError" : "settings.users.dialog.createError"),
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {user
              ? t("settings.users.dialog.editTitle", { name: user.username })
              : t("settings.users.dialog.createTitle")}
          </DialogTitle>
          <DialogDescription>
            {t(
              user
                ? "settings.users.dialog.editDescription"
                : "settings.users.dialog.createDescription",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="user-username">{t("settings.users.dialog.username")}</Label>
            <Input
              id="user-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="user-email">{t("settings.users.dialog.email")}</Label>
            <Input
              id="user-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
            />
          </div>

          {user ? null : (
            <div className="space-y-2">
              <Label htmlFor="user-password">{t("settings.users.dialog.password")}</Label>
              <Input
                id="user-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
              />
            </div>
          )}

          {user ? (
            <div className="space-y-2">
              <Label htmlFor="user-max-sponsored-users">
                {t("settings.users.dialog.maxSponsoredUsers")}
              </Label>
              <Input
                id="user-max-sponsored-users"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={maxSponsoredUsers}
                onChange={(event) => setMaxSponsoredUsers(event.target.value)}
                aria-describedby="user-max-sponsored-users-hint"
                autoComplete="off"
              />
              <p id="user-max-sponsored-users-hint" className="text-xs text-muted-foreground">
                {t("settings.users.dialog.maxSponsoredUsersHint")}
              </p>
            </div>
          ) : null}

          {rolesQuery.isError ? (
            <div className="space-y-2">
              <p className="text-sm text-destructive">{t("settings.roles.loadError")}</p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void rolesQuery.refetch()}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : rolesQuery.isLoading ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("common.loading")}
            </p>
          ) : roles.length > 0 ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">{t("settings.users.dialog.role")}</p>
              <p className="text-xs text-muted-foreground">
                {t("settings.users.rolesLegend.description")}
              </p>
              <RadioGroup
                value={selectedRoleId}
                onValueChange={(value) => setRoleId(value)}
                aria-label={t("settings.users.dialog.role")}
              >
                {roles.map((role) => (
                  <div key={role.id} className="flex items-start gap-3">
                    <RadioGroupItem value={role.id} id={`user-role-${role.id}`} />
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Label htmlFor={`user-role-${role.id}`}>{role.name}</Label>
                        {role.isDefault ? (
                          <Badge variant="outline" className="text-xs">
                            {t("settings.users.rolesLegend.default")}
                          </Badge>
                        ) : null}
                      </div>
                      {role.description ? (
                        <p className="text-xs text-muted-foreground">{role.description}</p>
                      ) : null}
                    </div>
                  </div>
                ))}
              </RadioGroup>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={saving || rolesQuery.isError}
          >
            {saving
              ? t("settings.users.dialog.saving")
              : t(user ? "settings.users.dialog.submitEdit" : "settings.users.dialog.submitCreate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

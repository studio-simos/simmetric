// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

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
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { AgencySubUser } from "@/lib/agency-types";
import { queryKeys } from "@/lib/query-keys";
import { useDelegatablePermissions, useUpdateSubUserPermissions } from "@/queries/use-agency-users";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

/** Order-independent fingerprint of a grant set. */
function fingerprint(permissions: string[]): string {
  return [...permissions].sort().join("\u0000");
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The write is a full replace, so the picker must reopen on the grants the user
 * already holds — an empty start would wipe them on save. The options come from
 * the server: it, not the client, knows what this sponsor may delegate.
 */
export function AgencyPermissionsDialog({
  user,
  onClose,
}: {
  user: AgencySubUser;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const delegatableQuery = useDelegatablePermissions(true);
  const update = useUpdateSubUserPermissions();
  const delegatable = delegatableQuery.data ?? [];
  // What the picker started from — compared against the live list on save.
  const baseline = fingerprint(user.permissions);

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  useKeyedReset(
    `${JSON.stringify(delegatableQuery.data ?? null)}|${user.permissions.join(",")}`,
    () => {
      if (!delegatableQuery.data) return;
      const offered = new Set(delegatableQuery.data);
      setPicked(new Set(user.permissions.filter((permission) => offered.has(permission))));
    },
  );

  const orphans = delegatableQuery.data
    ? user.permissions.filter((permission) => !delegatable.includes(permission))
    : [];

  const toggle = (permission: string) => {
    setPicked((previous) => {
      const next = new Set(previous);
      if (next.has(permission)) next.delete(permission);
      else next.add(permission);
      return next;
    });
  };

  const submit = async () => {
    // Full replace: saving from a snapshot the list has since moved past would
    // delete a grant another session just made, silently.
    const live = client.getQueryData<AgencySubUser[]>(queryKeys.agency.users);
    const current = live?.find((row) => row.id === user.id);
    if (current && fingerprint(current.permissions) !== baseline) {
      setError(t("settings.team.permissionsStale"));
      return;
    }

    setError(null);
    try {
      await update.mutateAsync({ userId: user.id, permissions: [...picked] });
      onClose();
    } catch (err) {
      setError(messageFor(err, t("settings.team.permissionsSaveFailed")));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[70vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("settings.team.permissionsTitle")}</DialogTitle>
          <DialogDescription>
            {t("settings.team.permissionsDescription", { username: user.username })}
          </DialogDescription>
        </DialogHeader>

        {delegatableQuery.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-2">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-full" />
          </div>
        ) : delegatableQuery.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">
              {t("settings.team.permissionsLoadError")}
            </p>
            <Button type="button" size="sm" onClick={() => void delegatableQuery.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            {delegatable.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("settings.team.permissionsEmpty")}</p>
            ) : (
              delegatable.map((permission) => (
                <div key={permission} className="flex items-center gap-2">
                  <Checkbox
                    id={`perm-${permission}`}
                    checked={picked.has(permission)}
                    onCheckedChange={() => toggle(permission)}
                  />
                  <label htmlFor={`perm-${permission}`} className="font-mono text-sm">
                    {permission}
                  </label>
                </div>
              ))
            )}
            {orphans.length > 0 ? (
              <p role="note" className="text-xs text-muted-foreground">
                {t("settings.team.permissionsOrphans")}
              </p>
            ) : null}
          </div>
        )}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={update.isPending || delegatableQuery.isLoading || delegatableQuery.isError}
            onClick={() => void submit()}
          >
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

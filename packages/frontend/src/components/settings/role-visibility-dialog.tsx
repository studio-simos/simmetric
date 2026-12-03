// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { MENU_SECTIONS } from "@simmetric-chat/shared/constants/permissions";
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
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import type { RoleView } from "@/lib/role-view";
import {
  SETTINGS_TAB_KEYS,
  type RoleVisibilityEntry,
  type SectionPatch,
} from "@/lib/visibility-types";
import { useRoleVisibility, useSaveRoleVisibility } from "@/queries/use-role-visibility";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

const MENU_KEYS = new Set<string>(MENU_SECTIONS);
const TAB_KEYS = new Set<string>(SETTINGS_TAB_KEYS);

/**
 * Visibility is a second axis, independent of permissions: a role can hold
 * `chat:write` and still not see the Chat entry. The server resolves the whole
 * lattice and tags each row with where its value came from; this dialog only
 * flips values and never recomputes the defaults.
 */
export function RoleVisibilityDialog({ role, onClose }: { role: RoleView; onClose: () => void }) {
  const { t } = useTranslation();
  const query = useRoleVisibility(role.id);
  const save = useSaveRoleVisibility();
  const [draft, setDraft] = useState<RoleVisibilityEntry[] | null>(null);
  /** Only these keys carry `canModify` on save: the rest keep their column. */
  const [modifyTouched, setModifyTouched] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const rows = draft ?? query.data ?? [];
  const byKey = new Map(rows.map((row) => [row.sectionKey, row]));

  const menuRows = rows.filter((row) => row.parentTab === null && MENU_KEYS.has(row.sectionKey));
  const subRows = rows.filter((row) => row.parentTab !== null);

  const patch = (sectionKey: string, change: Partial<RoleVisibilityEntry>) => {
    setDraft(rows.map((row) => (row.sectionKey === sectionKey ? { ...row, ...change } : row)));
  };

  const toggleVisible = (sectionKey: string) => {
    const row = byKey.get(sectionKey);
    if (!row) return;
    patch(sectionKey, { visible: !row.visible });
  };

  const toggleModify = (sectionKey: string) => {
    const row = byKey.get(sectionKey);
    if (!row) return;
    setModifyTouched((current) => new Set(current).add(sectionKey));
    patch(sectionKey, { canModify: !row.canModify });
  };

  /**
   * Only what the administrator actually changed may travel. Every row written
   * here becomes an explicit database row, and an explicit row is not neutral:
   * `visible: true` reveals a section that permissions would have hidden, and
   * a row created without `canModify` takes the column default `false` — a deny
   * that then wins across all of the user's roles. So untouched rows are never
   * sent.
   */
  const changes: SectionPatch[] = (() => {
    const baseline = new Map((query.data ?? []).map((row) => [row.sectionKey, row]));
    const bySection = new Map<string, SectionPatch>();
    for (const row of rows) {
      const before = baseline.get(row.sectionKey);
      const modifyChanged = modifyTouched.has(row.sectionKey);
      const visibleChanged = before ? before.visible !== row.visible : false;
      const canModifyChanged = before ? before.canModify !== row.canModify : false;
      if (!visibleChanged && !(modifyChanged && canModifyChanged)) continue;

      // A row that already exists keeps its column when the field is absent
      // (the update branch). A row that does not exist yet would be created
      // with `canModify: false`, so the resolved value must be sent with it.
      const canModify: { canModify?: boolean } =
        before?.source === "override" && !modifyChanged ? {} : { canModify: row.canModify };
      bySection.set(row.sectionKey, {
        sectionKey: row.sectionKey,
        visible: row.visible,
        ...canModify,
      });
    }
    return [...bySection.values()];
  })();

  const submit = async () => {
    setError(null);
    if (changes.length === 0) {
      onClose();
      return;
    }
    try {
      await save.mutateAsync({ roleId: role.id, sections: changes });
      toast.success(t("settings.visibility.saved"));
      onClose();
    } catch (err) {
      setError(messageFor(err, t("settings.visibility.saveError")));
    }
  };

  const labelOf = (key: string): string => t(`settings.visibility.section.${key}`);

  const row = (key: string, label: string, indent: boolean, withModify: boolean) => {
    const entry = byKey.get(key);
    const visible = entry?.visible ?? true;
    const canModify = entry?.canModify ?? false;
    return (
      <div
        key={key}
        className={
          indent
            ? "ml-4 flex items-center justify-between gap-2 border-l border-dashed border-input pl-3"
            : "flex items-center justify-between gap-2"
        }
      >
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate">{label}</span>
          {entry?.source === "override" ? (
            <Badge variant="outline" className="text-[10px]">
              {t("settings.visibility.override")}
            </Badge>
          ) : null}
        </span>
        <span className="flex flex-none items-center gap-3">
          {withModify ? (
            // Two switches side by side are indistinguishable without a
            // caption: the modify one says what it is, in words.
            <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>{t("settings.visibility.modify")}</span>
              <Switch
                aria-label={`${label}: ${t("settings.visibility.modify")}`}
                checked={canModify}
                onCheckedChange={() => toggleModify(key)}
              />
            </label>
          ) : null}
          <Switch aria-label={label} checked={visible} onCheckedChange={() => toggleVisible(key)} />
        </span>
      </div>
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("settings.visibility.title", { name: role.name })}</DialogTitle>
          <DialogDescription>{t("settings.visibility.description")}</DialogDescription>
        </DialogHeader>

        {query.isLoading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : query.isError ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("settings.visibility.loadError")}</p>
            <Button type="button" size="sm" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <div className="space-y-5">
            {menuRows.length > 0 ? (
              <section className="space-y-2">
                <p className="text-xs font-semibold text-muted-foreground">
                  {t("settings.visibility.menuSections")}
                </p>
                {menuRows.map((entry) =>
                  row(
                    entry.sectionKey,
                    t(`settings.roles.menuSection.${entry.sectionKey}`),
                    false,
                    false,
                  ),
                )}
              </section>
            ) : null}

            <section className="space-y-2">
              <p className="text-xs font-semibold text-muted-foreground">
                {t("settings.visibility.settingsSections")}
              </p>
              {SETTINGS_TAB_KEYS.map((key) => {
                const tabVisible = byKey.get(key)?.visible ?? true;
                const subs = subRows.filter((entry) => entry.parentTab === key);
                return (
                  <div key={key} className="space-y-2">
                    {row(key, labelOf(key), false, true)}
                    {/* A hidden tab suppresses its sub-sections server-side, so
                        offering live switches under it would promise control
                        the server does not grant. */}
                    {tabVisible ? (
                      subs.map((entry) =>
                        row(
                          entry.sectionKey,
                          `${labelOf(entry.sectionKey)} — ${labelOf(key)}`,
                          true,
                          true,
                        ),
                      )
                    ) : subs.length > 0 ? (
                      <p className="ml-4 border-l border-dashed border-input pl-3 text-[11px] text-muted-foreground">
                        {t("settings.visibility.subsHidden")}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </section>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        )}

        {query.isError ? null : (
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void submit()}
              disabled={save.isPending || query.isLoading || changes.length === 0}
            >
              {save.isPending ? t("settings.visibility.saving") : t("settings.visibility.save")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

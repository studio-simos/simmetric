// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ENV_EDITOR_ERROR_CODES,
  ENV_MASK,
} from "@simmetric-chat/shared/schemas/envEditor.schema";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type {
  DeploymentModeValue,
  EditorUnavailableReasonValue,
  SystemEnvEntry,
} from "@/lib/system-env-normalize";
import { useMe } from "@/queries/use-auth";
import { useSystemEnv, useUpdateSystemEnv } from "@/queries/use-system-env";

const ADMIN_PERMISSION = "admin:settings";

const DEPLOYMENT_LABEL_KEYS: Record<DeploymentModeValue, string> = {
  "host-native": "settings.envEditor.modeHostNative",
  docker: "settings.envEditor.modeDocker",
  coolify: "settings.envEditor.modeCoolify",
  desktop: "settings.envEditor.modeDesktop",
};

const REASON_KEYS: Record<EditorUnavailableReasonValue, string> = {
  no_root_marker: "settings.envEditor.reason.NoRootMarker",
  no_env_file: "settings.envEditor.reason.NoEnvFile",
  env_symlink: "settings.envEditor.reason.EnvSymlink",
  not_writable: "settings.envEditor.reason.NotWritable",
  container_deployment: "settings.envEditor.reason.ContainerDeployment",
  coolify_deployment: "settings.envEditor.reason.CoolifyDeployment",
  desktop_packaged: "settings.envEditor.reason.DesktopPackaged",
};

const MODE_FALLBACK_REASON: Record<
  Exclude<DeploymentModeValue, "host-native">,
  EditorUnavailableReasonValue
> = {
  docker: "container_deployment",
  coolify: "coolify_deployment",
  desktop: "desktop_packaged",
};

type SaveState =
  | { kind: "idle" }
  | { kind: "saved" }
  | { kind: "error"; messageKey: string };

/** Fixed localized error keys: server prose, details and values are never rendered. */
function errorMessageKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ENV_EDITOR_ERROR_CODES.unavailable) {
      return "settings.envEditor.errorUnavailable";
    }
    if (error.code === ENV_EDITOR_ERROR_CODES.keyNotEditable) {
      return "settings.envEditor.errorKeyNotEditable";
    }
    if (error.code === ENV_EDITOR_ERROR_CODES.valueInvalid) {
      return "settings.envEditor.errorValueInvalid";
    }
    if (error.code === ENV_EDITOR_ERROR_CODES.duplicateKey) {
      return "settings.envEditor.errorDuplicateKey";
    }
    if (error.status === 403) return "settings.adminOnly";
  }
  return "settings.envEditor.errorSave";
}

function ReadOnlyList({ titleKey, entries }: { titleKey: string; entries: SystemEnvEntry[] }) {
  const { t } = useTranslation();
  if (entries.length === 0) return null;
  return (
    <section className="min-w-0 space-y-2">
      <h4 className="break-words text-sm font-medium">{t(titleKey)}</h4>
      <ul className="min-w-0 space-y-1">
        {entries.map((entry) => (
          <li key={entry.key} className="min-w-0 break-words text-sm">
            <span className="break-words font-mono">{entry.key}</span>{" "}
            <span className="text-muted-foreground">
              {entry.configured
                ? t("settings.envEditor.configured")
                : t("settings.envEditor.notConfigured")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Settings -> Advanced -> Environment file (Phase 282, CFG-01, D-05/D-06/D-09).
 *
 * The panel is ABSENT from the DOM for everyone who lacks `admin:settings`
 * (hide, never disable; T-282-18), so a non-admin deep link renders the section
 * shell with no panel and no `/system/env` request. While the profile read is
 * pending only the skeleton renders and the inner panel stays unmounted.
 */
export function EnvEditorPanel() {
  const { t } = useTranslation();
  const me = useMe();

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="min-w-0 space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-3">
        <p className="min-w-0 break-words text-sm text-muted-foreground">{t("common.error")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  if (!isAdmin) return null;

  return (
    <div className="min-w-0 space-y-6 break-words">
      <EnvEditorPanelBody />
    </div>
  );
}

/** Inner body repeats the admin gate as defence in depth (T-282-18). */
function EnvEditorPanelBody() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const envQuery = useSystemEnv(isAdmin);
  const update = useUpdateSystemEnv();

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });

  if (!isAdmin) return null;

  if (envQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="min-w-0 space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const state = envQuery.data;
  if (envQuery.isError || state === null || state === undefined) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-3">
        <p role="alert" className="min-w-0 break-words text-sm text-destructive">
          {t("settings.envEditor.unreadable")}
        </p>
        <Button type="button" size="sm" onClick={() => void envQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const { deployment, editor, entries } = state;
  const reason: EditorUnavailableReasonValue | undefined =
    editor.reason ??
    (deployment.mode === "host-native" ? undefined : MODE_FALLBACK_REASON[deployment.mode]);
  const editableEntries = entries.filter((entry) => entry.class === "editable");
  const readonlyEntries = entries.filter((entry) => entry.class === "readonly");
  const systemConfigEntries = entries.filter((entry) => entry.class === "system-config");
  const dirtyKeys = Object.keys(drafts);
  const saving = update.isPending;

  const save = async () => {
    if (dirtyKeys.length === 0 || saving) return;
    const updates: Record<string, string> = {};
    for (const key of dirtyKeys) updates[key] = drafts[key] ?? "";
    setSaveState({ kind: "idle" });
    try {
      await update.mutateAsync({ updates });
      setDrafts({});
      setSaveState({ kind: "saved" });
    } catch (error) {
      setSaveState({ kind: "error", messageKey: errorMessageKey(error) });
    }
  };

  return (
    <>
      <div className="min-w-0 space-y-2">
        <h3 className="break-words text-base font-medium">{t("settings.envEditor.title")}</h3>
        <p className="break-words text-sm text-muted-foreground">
          {t("settings.envEditor.description")}
        </p>
        <span className="inline-flex max-w-full items-center rounded-md border px-2 py-0.5 text-xs font-medium break-words">
          {t(DEPLOYMENT_LABEL_KEYS[deployment.mode])}
        </span>
      </div>

      {deployment.mode === "host-native" ? (
        <>
          {!editor.writable && reason !== undefined ? (
            <p className="min-w-0 break-words text-sm text-muted-foreground">
              {t(REASON_KEYS[reason])}
            </p>
          ) : null}

          {editor.writable ? (
            <section className="min-w-0 space-y-3">
              <h4 className="break-words text-sm font-medium">
                {t("settings.envEditor.editableTitle")}
              </h4>
              {editableEntries.map((entry) => (
                <div key={entry.key} className="min-w-0 space-y-1.5">
                  <Label htmlFor={`env-editor-${entry.key}`} className="break-words font-mono">
                    {entry.key}
                  </Label>
                  <Input
                    id={`env-editor-${entry.key}`}
                    value={drafts[entry.key] ?? ""}
                    placeholder={t("settings.envEditor.keepEmptyPlaceholder")}
                    autoComplete="off"
                    onChange={(event) => {
                      const value = event.target.value;
                      setDrafts((previous) => {
                        // WR-04: an empty field means "keep the current value"
                        // (the placeholder promise), so clearing a draft drops
                        // it instead of sending `""` and wiping the key.
                        if (value !== "") return { ...previous, [entry.key]: value };
                        if (!(entry.key in previous)) return previous;
                        const next = { ...previous };
                        delete next[entry.key];
                        return next;
                      });
                      setSaveState({ kind: "idle" });
                    }}
                  />
                  <p className="min-w-0 break-words text-xs text-muted-foreground">
                    {entry.configured
                      ? `${t("settings.envEditor.configured")} ${ENV_MASK}`
                      : t("settings.envEditor.notConfigured")}
                  </p>
                </div>
              ))}
            </section>
          ) : (
            <ReadOnlyList
              titleKey="settings.envEditor.editableTitle"
              entries={editableEntries}
            />
          )}

          <ReadOnlyList
            titleKey="settings.envEditor.readonlyTitle"
            entries={readonlyEntries}
          />
          <ReadOnlyList
            titleKey="settings.envEditor.systemConfigTitle"
            entries={systemConfigEntries}
          />

          {editor.writable ? (
            <div className="min-w-0 space-y-2">
              {saveState.kind === "saved" ? (
                <p role="status" className="min-w-0 break-words text-sm text-muted-foreground">
                  {t("settings.envEditor.saved")} {t("settings.envEditor.restartRequired")}
                </p>
              ) : null}
              {saveState.kind === "error" ? (
                <p role="alert" className="min-w-0 break-words text-sm text-destructive">
                  {t(saveState.messageKey)}
                </p>
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={dirtyKeys.length === 0 || saving}
                onClick={() => void save()}
              >
                {saving ? t("settings.envEditor.saving") : t("settings.envEditor.save")}
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <p className="min-w-0 break-words text-sm text-muted-foreground">
          {reason !== undefined ? t(REASON_KEYS[reason]) : t("settings.envEditor.description")}
        </p>
      )}
    </>
  );
}

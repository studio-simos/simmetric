// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  resolveUiLanguagePolicy,
  type ResolvedUiLanguagePolicy,
  type UiLanguageCode,
} from "@simmetric-chat/shared/constants/uiLanguages";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { settingsValueMap } from "@/lib/system-settings-normalize";
import { UI_LANGUAGES } from "@/lib/ui-language";
import { useMe } from "@/queries/use-auth";
import { useAuthConfig } from "@/queries/use-auth-lifecycle";
import { useSystemSettings, useUpdateLanguagePolicy } from "@/queries/use-system-settings";

const ADMIN_PERMISSION = "admin:settings";

/** The two global rows that hold the instance policy (D-04/D-05). */
const ENABLED_KEY = "UI_LANGUAGES_ENABLED";
const DEFAULT_KEY = "UI_DEFAULT_LANGUAGE";

/** Referenced by the disabled last checkbox so the guard is announced with it. */
const LAST_LANGUAGE_NOTE_ID = "ui-language-policy-last-note";

const endonymOf = (code: UiLanguageCode): string =>
  UI_LANGUAGES.find((language) => language.code === code)?.label ?? code;

/** Canonical order is bundle order, so a flat comparison is exact. */
function policyEquals(a: ResolvedUiLanguagePolicy, b: ResolvedUiLanguagePolicy): boolean {
  return (
    a.defaultUiLanguage === b.defaultUiLanguage &&
    a.enabledLanguages.length === b.enabledLanguages.length &&
    a.enabledLanguages.every((code, index) => code === b.enabledLanguages[index])
  );
}

/**
 * The instance language policy (D-02), shown only to an `admin:settings`
 * holder by `LanguagesSettingsPanel`. Three things it is careful about:
 *
 * - Only user edits live in state; a refetch cannot turn an untouched control
 *   into a write (the mail-panel convention). The baseline is the server's
 *   stored CSV resolved with the same fail-open rule the server uses.
 * - The preview reads ONE source (D-12): the public `auth-config` when clean,
 *   the draft when dirty, and — because the write seeds that public cache with
 *   the 200 echo — the server's resolved policy after a successful save.
 * - The preview is static markup, never a disabled `Select`: a control that
 *   accepts input and reaches nothing is the defect class this panel avoids.
 */
export function LanguagesPolicyPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const settingsQuery = useSystemSettings(true);
  const authConfig = useAuthConfig();
  const update = useUpdateLanguagePolicy();

  const [draft, setDraft] = useState<ResolvedUiLanguagePolicy | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [movedTo, setMovedTo] = useState<UiLanguageCode | null>(null);
  const [movedFrom, setMovedFrom] = useState<UiLanguageCode | null>(null);

  const map = useMemo(() => settingsValueMap(settingsQuery.data ?? []), [settingsQuery.data]);

  const baseline = useMemo<ResolvedUiLanguagePolicy>(() => {
    const enabledCsv = map.get(ENABLED_KEY)?.value ?? "";
    const fallback = map.get(DEFAULT_KEY)?.value ?? "";
    return resolveUiLanguagePolicy(enabledCsv, fallback);
  }, [map]);

  const current = draft ?? baseline;
  const dirty = draft !== null && !policyEquals(draft, baseline);

  const enabledEnvOverridden = map.get(ENABLED_KEY)?.envOverridden === true;
  const defaultEnvOverridden = map.get(DEFAULT_KEY)?.envOverridden === true;

  // The panel is gated by the wrapper; this is defence in depth, never the
  // authority (T-255-10).
  if (me.isLoading || settingsQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (me.isSuccess && !isAdmin) return null;

  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.languages.policy.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void settingsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const toggle = (code: UiLanguageCode, checked: boolean) => {
    setProblem(null);
    const enabled = checked
      ? UI_LANGUAGES.map((language) => language.code).filter(
          (candidate) => candidate === code || current.enabledLanguages.includes(candidate),
        )
      : current.enabledLanguages.filter((candidate) => candidate !== code);
    // The last enabled checkbox is disabled, so this is unreachable by a click;
    // it keeps the state invariant if the control is ever driven another way.
    if (enabled.length === 0) return;

    let nextDefault = current.defaultUiLanguage;
    let moved: UiLanguageCode | null = null;
    if (!enabled.includes(nextDefault)) {
      nextDefault = enabled[0]!;
      moved = nextDefault;
    }
    setDraft({ enabledLanguages: enabled, defaultUiLanguage: nextDefault });
    // Keep the "moved" note for as long as the default stays relocated: an
    // unrelated toggle must not erase it. Re-enabling the language the default
    // moved away from is what makes the note obsolete.
    if (moved !== null) {
      setMovedTo(moved);
      setMovedFrom(current.defaultUiLanguage);
    } else if (movedFrom !== null && enabled.includes(movedFrom)) {
      setMovedTo(null);
      setMovedFrom(null);
    }
  };

  const chooseDefault = (value: string) => {
    setProblem(null);
    setMovedTo(null);
    setMovedFrom(null);
    setDraft({
      enabledLanguages: current.enabledLanguages,
      defaultUiLanguage: value as UiLanguageCode,
    });
  };

  const save = async () => {
    setProblem(null);
    if (draft === null || !dirty) {
      setProblem(t("settings.languages.policy.nothingToSave"));
      return;
    }
    const sent = draft;
    try {
      await update.mutateAsync({
        enabledLanguages: sent.enabledLanguages,
        defaultUiLanguage: sent.defaultUiLanguage,
      });
      // An edit typed while the request was in flight was not sent and must
      // survive; only a draft still equal to what was sent is reset.
      setDraft((existing) =>
        existing !== null && policyEquals(existing, sent) ? null : existing,
      );
      setMovedTo(null);
      setMovedFrom(null);
      toast.success(t("settings.languages.policy.saved"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        setProblem(t("settings.languages.policy.invalidPolicy"));
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setProblem(t("settings.adminOnly"));
      } else {
        setProblem(t("settings.languages.policy.saveError"));
      }
    }
  };

  const renderPreview = (policy: ResolvedUiLanguagePolicy) => (
    <>
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {t("settings.languages.policy.previewCount", {
          enabled: policy.enabledLanguages.length,
          total: UI_LANGUAGES.length,
        })}
      </p>
      <div
        role="group"
        aria-label={t("settings.languages.policy.previewMenuLabel")}
        className="pointer-events-none select-none rounded-md border bg-popover p-1 text-popover-foreground shadow-sm"
      >
        {policy.enabledLanguages.map((code) => {
          const isDefault = code === policy.defaultUiLanguage;
          return (
            <div
              key={code}
              className="relative flex items-center rounded-sm py-2 pl-2 pr-8 text-sm"
              aria-current={isDefault ? "true" : undefined}
            >
              {endonymOf(code)}
              {isDefault ? (
                <Check className="absolute right-2 h-4 w-4 text-primary" aria-hidden />
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        {t("settings.languages.policy.previewCaption")}
      </p>
    </>
  );

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("settings.languages.policy.title")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("settings.languages.policy.description")}
        </p>
      </div>

      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">
          {t("settings.languages.policy.enabledLabel")}
        </legend>
        {UI_LANGUAGES.map((language) => {
          const isLastEnabled =
            current.enabledLanguages.length === 1 &&
            current.enabledLanguages[0] === language.code;
          return (
            <div key={language.code} className="flex items-center gap-3 py-2">
              <Checkbox
                id={`ui-language-policy-${language.code}`}
                checked={current.enabledLanguages.includes(language.code)}
                onCheckedChange={(checked) => toggle(language.code, checked === true)}
                disabled={isLastEnabled}
                aria-describedby={isLastEnabled ? LAST_LANGUAGE_NOTE_ID : undefined}
              />
              <Label
                htmlFor={`ui-language-policy-${language.code}`}
                className="cursor-pointer font-normal"
              >
                {language.label}
              </Label>
            </div>
          );
        })}
      </fieldset>

      {current.enabledLanguages.length === 1 ? (
        <p id={LAST_LANGUAGE_NOTE_ID} className="text-xs text-muted-foreground">
          {t("settings.languages.policy.lastLanguageNote")}
        </p>
      ) : null}

      {enabledEnvOverridden ? (
        <p className="text-xs text-muted-foreground">{t("settings.languages.envNote")}</p>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="ui-language-policy-default">
          {t("settings.languages.policy.defaultLabel")}
        </Label>
        <Select value={current.defaultUiLanguage} onValueChange={chooseDefault}>
          <SelectTrigger id="ui-language-policy-default" className="w-60">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {current.enabledLanguages.map((code) => (
              <SelectItem key={code} value={code}>
                {endonymOf(code)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {defaultEnvOverridden ? (
          <p className="text-xs text-muted-foreground">{t("settings.languages.envNote")}</p>
        ) : null}
      </div>

      {movedTo !== null ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.languages.policy.defaultMoved", { language: endonymOf(movedTo) })}
        </p>
      ) : null}

      <div className="space-y-3">
        <p className="text-sm font-medium">{t("settings.languages.policy.previewTitle")}</p>
        {dirty ? (
          renderPreview(current)
        ) : authConfig.data !== undefined ? (
          renderPreview(authConfig.data)
        ) : authConfig.isError ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">
              {t("settings.languages.policy.loadError")}
            </p>
            <Button type="button" size="sm" onClick={() => void authConfig.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <div role="status" aria-label={t("common.loading")}>
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </div>

      {problem !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={update.isPending} onClick={() => void save()}>
          {t("settings.languages.policy.save")}
        </Button>
      </div>
    </section>
  );
}

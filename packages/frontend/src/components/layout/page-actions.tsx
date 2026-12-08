// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect } from "react";
import { Languages, Monitor, Moon, Sun, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { normalizeUiLanguagePolicy } from "@simmetric-chat/shared/constants/uiLanguages";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { THEME_VALUES, type ThemePreference } from "@/lib/appearance";
import { useChatStore } from "@/lib/chat-store";
import {
  UI_LANGUAGES,
  isUiLanguage,
  persistUiLanguage,
  readStoredUiLanguage,
  resolveEffectiveUiLanguage,
  resolveUiLanguage,
} from "@/lib/ui-language";
import { readUiLanguageCookie } from "@/lib/ui-language-cookie";
import { cn } from "@/lib/utils";
import { useAuthConfig } from "@/queries/use-auth-lifecycle";

const ACTION_CLASS =
  "flex h-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/**
 * One icon per preference. `system` is always `Monitor`: the trigger shows the
 * stored preference, never the resolved theme, so its icon does not change
 * when the operating system scheme does (D-13).
 */
const THEME_ICONS = {
  light: Sun,
  dark: Moon,
  hacker: Terminal,
  system: Monitor,
} satisfies Record<ThemePreference, typeof Sun>;

/**
 * The two personal preferences that belong on every screen, not buried in
 * settings: the interface language and the light/dark theme. Both are local to
 * this browser — the language has no server contract, and the theme lives in
 * the chat store beside the other presentation choices — so the controls act
 * immediately and remember themselves.
 *
 * Rendered inside each page header, which is why it carries `ml-auto`: it sits
 * at the far right of the row wherever a page drops it.
 */
export function PageActions({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  // Header consumer: opt out of retry-on-mount — this component lives inside a
  // parent gated on `isPending`, so a refetch after a failure would flip the
  // query back to pending and re-mount it forever (256 D-05/D-11, WR-01).
  const { data: authConfig } = useAuthConfig({ retryOnMount: false });
  const theme = useChatStore((s) => s.theme);
  const setTheme = useChatStore((s) => s.setTheme);
  const ThemeIcon = THEME_ICONS[theme];
  const themeLabel = t("common.themeCurrent", {
    name: t(`settings.appearance.themeName.${theme}`),
  });
  const current = resolveUiLanguage(i18n.resolvedLanguage ?? i18n.language);

  // Fail-open (D-11): a policy that is loading, failed or unreadable offers all
  // eight bundled languages — the menu is never empty and the trigger is never
  // disabled. Filtering `UI_LANGUAGES` keeps the bundle order.
  const enabled =
    authConfig?.enabledLanguages ?? UI_LANGUAGES.map((language) => language.code);
  const offered = UI_LANGUAGES.filter((language) => enabled.includes(language.code));

  // Primitive keys only: the normalized policy object is rebuilt on every
  // render, so the effect must not depend on its identity (D-09).
  const enabledKey = authConfig ? authConfig.enabledLanguages.join(",") : null;
  const defaultLanguage = authConfig?.defaultUiLanguage ?? null;

  useEffect(() => {
    // D-03/D-09 — while the policy is unresolved (query pending or failed) the
    // effect returns immediately: it never computes an effective language from
    // the fail-open, so the SSR-effective language already painted stays put
    // and no `it` flash replaces a non-Italian instance default.
    if (enabledKey === null || defaultLanguage === null) return;

    const policy = normalizeUiLanguagePolicy(enabledKey.split(","), defaultLanguage);
    // The cookie is the same channel the SSR read; `localStorage` is only the
    // fallback for a browser that blocks cookies.
    const override = readUiLanguageCookie(document.cookie) ?? readStoredUiLanguage();
    const effective = resolveEffectiveUiLanguage(override, policy);

    // Re-alignment never persists (D-10): only the explicit selection below
    // writes cookie and storage. `effective` is always one of the enabled
    // languages by construction, so the UI never leaves the allowed set.
    if (effective !== current) {
      void i18n.changeLanguage(effective);
    }
  }, [enabledKey, defaultLanguage, current, i18n]);

  return (
    <div className={cn("ml-auto flex items-center gap-1", className)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`${t("common.language")}: ${current}`}
            title={t("common.language")}
            className={cn(ACTION_CLASS, "gap-1.5 px-2")}
          >
            <Languages className="h-4 w-4" aria-hidden="true" />
            {/* The code, not the endonym: the language's own name is the menu's
                job, and a fixed width keeps the header from shifting. */}
            <span
              aria-hidden="true"
              className="inline-flex w-5 items-center justify-center text-xs font-semibold uppercase leading-none"
            >
              {current}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={current}
            onValueChange={(code) => {
              if (isUiLanguage(code)) {
                // Phase 256 (D-08): persistence lives only in the explicit
                // selection — cookie + localStorage, then the language change.
                persistUiLanguage(code);
                void i18n.changeLanguage(code);
              }
            }}
          >
            {offered.map((language) => (
              <DropdownMenuRadioItem key={language.code} value={language.code}>
                {language.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={themeLabel}
            title={themeLabel}
            className={cn(ACTION_CLASS, "w-9")}
          >
            <ThemeIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(value) => setTheme(value as ThemePreference)}
          >
            {THEME_VALUES.map((value) => {
              const Icon = THEME_ICONS[value];
              return (
                <DropdownMenuRadioItem key={value} value={value}>
                  <span className="flex items-center gap-2">
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {t(`settings.appearance.themeName.${value}`)}
                  </span>
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

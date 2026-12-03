// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { resolvePluginLabel } from "@/lib/plugin-icons";
import { mergeSettingsGroups } from "@/lib/plugin-manifest";
import { settingsGroups } from "@/lib/settings-sections";

interface SettingsNavProps {
  /**
   * The desktop column and the mobile sheet show the same list; they differ in
   * spacing and in the affordance that tells a thumb where the tap goes, so the
   * markup lives here once instead of twice.
   */
  variant: "sidebar" | "sheet";
  onSelect?: () => void;
}

/**
 * The hierarchy is deliberate: a group title is a section of the settings, an
 * item is one page inside it. The title carries the weight (uppercase, letter
 * spacing, a rule between groups) and the items hang off a guide line, so the
 * two levels cannot be mistaken for each other at a glance.
 */
const GROUP_WRAPPER: Record<SettingsNavProps["variant"], string> = {
  sidebar: "mt-5 border-t border-border/60 pt-4 first:mt-0 first:border-0 first:pt-0",
  sheet: "mt-4 border-t border-border/60 pt-3 first:mt-0 first:border-0 first:pt-0",
};

const GROUP_CLASS =
  "px-2 pb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground/60";

const LIST_CLASS = "ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-2";

const LINK_CLASS: Record<SettingsNavProps["variant"], string> = {
  sidebar:
    "block rounded-lg px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
  sheet:
    "flex items-center justify-between rounded-lg px-2 py-2 text-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground",
};

export function SettingsSectionNav({ variant, onSelect }: SettingsNavProps) {
  const { t, i18n } = useTranslation();
  // Zero plugin entries returns a deep-equal copy of `settingsGroups`, so the
  // rail stays byte-identical in Community (UI-SPEC §4). An entry that names a
  // community slug attaches to that row instead of adding a second one; the
  // rail never creates a group and never shows a `settings.subsection` row.
  const { settingsSections } = usePluginManifest();
  const groups = mergeSettingsGroups(settingsGroups, settingsSections);

  return (
    <div className="flex flex-col">
      {groups.map((group) => (
        <div key={group.titleKey} className={GROUP_WRAPPER[variant]}>
          <p className={GROUP_CLASS}>{t(group.titleKey)}</p>
          <ul className={LIST_CLASS}>
            {group.items.map((item) => (
              <li key={item.slug}>
                <Link
                  to="/settings/$section"
                  params={{ section: item.slug }}
                  search={{}}
                  className={LINK_CLASS[variant]}
                  activeProps={{ className: "bg-secondary text-foreground font-medium" }}
                  onClick={onSelect}
                >
                  {item.pluginEntry
                    ? resolvePluginLabel(item.pluginEntry, i18n.language)
                    : t(item.labelKey ?? item.slug)}
                  {variant === "sheet" ? <ChevronRight className="h-4 w-4 opacity-50" /> : null}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

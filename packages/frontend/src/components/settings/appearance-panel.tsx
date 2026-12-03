// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";

import PluginFrontendEntry from "@/components/plugin/plugin-frontend-entry";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useResolvedTheme } from "@/hooks/use-appearance";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import {
  THEME_VALUES,
  UI_FONT_SCALE_STORAGE_KEY,
  applyUiFontScale,
  readStoredAppearance,
  storeAppearancePreference,
  type UiFontScale,
} from "@/lib/appearance";
import type { FontSize, ReplySpeed } from "@/lib/chat-types";
import { useChatStore } from "@/lib/chat-store";
import { resolvePluginLabel } from "@/lib/plugin-icons";
import { markPluginEntryFailed } from "@/lib/plugin-manifest";
import { cn } from "@/lib/utils";

const FONT_SCALES: readonly UiFontScale[] = ["sm", "md", "lg"];

/**
 * Aspetto: how the app looks. Community owns the theme (palette and quick
 * toggle) and the reading comfort (text size, chrome scale, how a message is
 * sent) — all browser-local knobs the shell applies directly.
 *
 * The branding tab, including the accent colour it paints, belongs to the
 * enterprise plugin: it arrives as a `settings.subsection` entry whose
 * `slotParent` is `aspetto` and renders its own chunk. With no entry the strip
 * stays `tema` + `testo` and no white-label surface exists (D-06).
 */
export function AppearancePanel() {
  const { t, i18n } = useTranslation();

  const theme = useChatStore((state) => state.theme);
  const setTheme = useChatStore((state) => state.setTheme);
  const preferences = useChatStore((state) => state.preferences);
  const setPreferences = useChatStore((state) => state.setPreferences);
  const resolved = useResolvedTheme();
  const dark = resolved !== "light";

  const stored = readStoredAppearance();
  const [tab, setTab] = useState("tema");
  const [fontScale, setFontScale] = useState<UiFontScale>(stored.fontScale);

  // UI-SPEC §6: one tab per `settings.subsection` attached to Aspetto, ordered
  // by `order` then `id`. While the manifest is unknown the partition is empty,
  // so the community strip stays two tabs (no skeleton, no placeholder).
  const { settingsSubsections } = usePluginManifest();
  const pluginTabs = settingsSubsections
    .filter((entry) => entry.slotParent === "aspetto")
    .slice()
    .sort(
      (a, b) =>
        (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

  const pickFontScale = (scale: UiFontScale) => {
    setFontScale(scale);
    applyUiFontScale(scale);
    storeAppearancePreference(UI_FONT_SCALE_STORAGE_KEY, scale);
  };

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="mb-4 flex h-auto flex-wrap justify-start">
        <TabsTrigger value="tema">{t("settings.appearance.tab.theme")}</TabsTrigger>
        <TabsTrigger value="testo">{t("settings.appearance.tab.text")}</TabsTrigger>
        {pluginTabs.map((entry) => (
          <TabsTrigger key={entry.id} value={entry.id} className="whitespace-normal">
            {resolvePluginLabel(entry, i18n.language)}
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent value="tema" className="space-y-6">
        {/* The quick toggle the shell has always had; the cards below pick the
            exact theme, including the ones a binary switch cannot express. */}
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{t("settings.appearance.theme")}</p>
            <p className="text-xs text-muted-foreground">{t("settings.appearance.themeHint")}</p>
          </div>
          <Switch
            aria-label={t("settings.appearance.theme")}
            checked={dark}
            onCheckedChange={(value) => setTheme(value ? "dark" : "light")}
          />
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">{t("settings.appearance.themeTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("settings.appearance.themeDesc")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {THEME_VALUES.map((value) => {
              const active = theme === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTheme(value)}
                  className={cn(
                    "rounded-lg border px-3 py-2.5 text-left transition-colors",
                    active
                      ? "border-ring bg-secondary text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <span className="block text-sm font-medium">
                    {t(`settings.appearance.themeName.${value}`)}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t(`settings.appearance.themeCard.${value}`)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </TabsContent>

      <TabsContent value="testo" className="space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium">{t("settings.appearance.fontSize")}</p>
            <p className="text-xs text-muted-foreground">{t("settings.appearance.fontSizeHint")}</p>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            value={preferences.fontSize}
            onValueChange={(value) => value && setPreferences({ fontSize: value as FontSize })}
          >
            <ToggleGroupItem value="small">
              {t("settings.appearance.fontSize.small")}
            </ToggleGroupItem>
            <ToggleGroupItem value="medium">
              {t("settings.appearance.fontSize.medium")}
            </ToggleGroupItem>
            <ToggleGroupItem value="large">
              {t("settings.appearance.fontSize.large")}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium">{t("settings.appearance.scale.title")}</p>
            <p className="text-xs text-muted-foreground">{t("settings.appearance.scale.desc")}</p>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            value={fontScale}
            onValueChange={(value) => value && pickFontScale(value as UiFontScale)}
          >
            {FONT_SCALES.map((scale) => (
              <ToggleGroupItem key={scale} value={scale}>
                {t(`settings.appearance.scale.${scale}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">{t("settings.appearance.enterToSend")}</p>
            <p className="text-xs text-muted-foreground">
              {preferences.enterToSend
                ? t("settings.appearance.enterToSendHintOn")
                : t("settings.appearance.enterToSendHintOff")}
            </p>
          </div>
          <Switch
            aria-label={t("settings.appearance.enterToSend")}
            checked={preferences.enterToSend}
            onCheckedChange={(value) => setPreferences({ enterToSend: value })}
          />
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium">{t("settings.appearance.replySpeed")}</p>
            <p className="text-xs text-muted-foreground">
              {t("settings.appearance.replySpeedHint")}
            </p>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            value={preferences.replySpeed}
            onValueChange={(value) => value && setPreferences({ replySpeed: value as ReplySpeed })}
          >
            <ToggleGroupItem value="slow">
              {t("settings.appearance.replySpeed.slow")}
            </ToggleGroupItem>
            <ToggleGroupItem value="normal">
              {t("settings.appearance.replySpeed.normal")}
            </ToggleGroupItem>
            <ToggleGroupItem value="fast">
              {t("settings.appearance.replySpeed.fast")}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </TabsContent>

      {pluginTabs.map((entry) => (
        <TabsContent key={entry.id} value={entry.id}>
          {/* Empty while the chunk imports: no skeleton, no community fallback
              (UI-SPEC §6). A failed chunk removes its tab and returns to tema. */}
          <Suspense fallback={null}>
            <PluginFrontendEntry
              entry={entry}
              onFail={(id) => {
                markPluginEntryFailed(id);
                if (tab === id) setTab("tema");
              }}
            />
          </Suspense>
        </TabsContent>
      ))}
    </Tabs>
  );
}

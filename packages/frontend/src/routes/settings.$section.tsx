// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute, redirect } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import PluginFrontendEntry from "@/components/plugin/plugin-frontend-entry";
import { NotFound } from "@/components/not-found";
import { SettingsSectionBody } from "@/components/settings/settings-section-body";
import { usePluginManifest } from "@/hooks/use-plugin-manifest";
import { resolvePluginLabel } from "@/lib/plugin-icons";
import { findSettingsHostEntry, markPluginEntryFailed } from "@/lib/plugin-manifest";
import { settingsPageDescription, settingsPageTitle } from "@/lib/settings-page-meta";
import { findSettingsItem, type SettingsItem } from "@/lib/settings-sections";
import type { OauthReturn } from "@/lib/settings-panel-props";
import { parseOauthReturn } from "@/lib/settings-panel-props";

/**
 * `static` is a community section the registry knows during SSR; `pending` is
 * a slug the manifest may own, resolved after hydration (D-02, Pitfall 9). The
 * loader never throws `notFound()` for `pending`: a manifest-only deep link
 * must not 404 during SSR, when the manifest is unknowable.
 */
type SectionLoaderData =
  | { kind: "static"; item: SettingsItem }
  | { kind: "pending"; slug: string };

export const Route = createFileRoute("/settings/$section")({
  validateSearch: (search: Record<string, unknown>): { oauth?: OauthReturn | undefined } => ({
    oauth: parseOauthReturn(search["oauth"]),
  }),
  loader: ({ params }): SectionLoaderData => {
    // MCP connections used to be a settings panel; the page now lives under
    // Strumenti, so the old address keeps working instead of 404ing.
    if (params.section === "connessioni-mcp") throw redirect({ to: "/mcp-connections" });
    const item = findSettingsItem(params.section);
    return item
      ? { kind: "static" as const, item }
      : { kind: "pending" as const, slug: params.section };
  },
  head: ({ loaderData }) => {
    const slug =
      loaderData === undefined
        ? undefined
        : loaderData.kind === "static"
          ? loaderData.item.slug
          : loaderData.slug;
    const title = settingsPageTitle(slug);
    const description = settingsPageDescription(slug);
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: SectionPage,
});

export function SectionPage() {
  const { t } = useTranslation();
  const data = Route.useLoaderData();
  const { oauth } = Route.useSearch();
  const navigate = Route.useNavigate();

  const consumeOauth = () => {
    void navigate({
      search: (prev: Record<string, unknown>) => ({ ...prev, oauth: undefined }),
      replace: true,
    });
  };

  if (data.kind === "pending") {
    return <PendingSection slug={data.slug} />;
  }

  const item = data.item;
  return (
    <section aria-label={t(item.labelKey)}>
      <p className="mb-5 text-sm text-muted-foreground">{t(item.descriptionKey)}</p>
      <div className="divide-y rounded-2xl border bg-surface p-5">
        <SettingsSectionBody slug={item.slug} oauth={oauth} onOauthConsumed={consumeOauth} />
      </div>
    </section>
  );
}

/**
 * A slug the static registry does not know. UI-SPEC §2: while the manifest is
 * unknown the body is EMPTY — no skeleton, no notice flash — because SSR and
 * the first client render must be identical in Community and Enterprise. Once
 * the registry answers, an entry named by `slotParent` (a host) or `id` (a
 * plugin-only section) mounts inside the same settings card; no entry is the
 * in-shell 404, never a blank panel.
 */
function PendingSection({ slug }: { slug: string }) {
  const { i18n } = useTranslation();
  const view = usePluginManifest();

  if (view.status === "unknown") return null;

  const entry = findSettingsHostEntry(view, slug);
  if (entry === undefined) return <NotFound fullPage={false} />;

  return (
    <section aria-label={resolvePluginLabel(entry, i18n.language)}>
      <div className="divide-y rounded-2xl border bg-surface p-5">
        <PluginFrontendEntry entry={entry} onFail={markPluginEntryFailed} />
      </div>
    </section>
  );
}

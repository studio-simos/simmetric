// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import type { FrontendModuleEntry } from "@simmetric-chat/shared";
import { Lock, Puzzle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useAppName } from "@/hooks/use-app-name";
import { PLUGIN_ICONS, resolvePluginLabel } from "@/lib/plugin-icons";
import type { ToolItem } from "@/lib/tools";

const cardClass =
  "group flex items-start gap-3 rounded-2xl border border-border bg-card p-4 transition-colors hover:border-ring/50 hover:bg-accent";

function CardBody({ item, locked }: { item: ToolItem; locked: boolean }) {
  const { t } = useTranslation();
  const app = useAppName();
  const Icon = item.icon;
  return (
    <>
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <p className="text-sm font-medium">{t(item.labelKey)}</p>
          {locked ? (
            <Lock
              role="img"
              aria-label={t("tools.locked")}
              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{t(item.descriptionKey, { app })}</p>
      </div>
    </>
  );
}

/**
 * `locked` is an informative tier badge, not a gate: the legacy navigation
 * still opens the page, where the route guard and the server own the refusal.
 */
export function ToolCard({ item, locked = false }: { item: ToolItem; locked?: boolean }) {
  // A server-rendered surface (Web Studio) is outside this router: the anchor
  // has to be a real navigation, not a `Link` the SPA would try to resolve.
  if (item.externalHref) {
    return (
      <a href={item.externalHref} className={cardClass}>
        <CardBody item={item} locked={locked} />
      </a>
    );
  }
  if (item.href) {
    return (
      <Link to={item.href} className={cardClass}>
        <CardBody item={item} locked={locked} />
      </Link>
    );
  }
  return (
    <Link to="/strumenti/$tool" params={{ tool: item.slug }} className={cardClass}>
      <CardBody item={item} locked={locked} />
    </Link>
  );
}

/**
 * A plugin `admin.nav` entry rendered in the Strumenti grid (UI-SPEC §5).
 *
 * Label-only by contract: the entry carries no description and the core never
 * invents one, and `locked` is never set — absence is the only degradation
 * (constraint (f)). The icon is a core-known id mapped through `PLUGIN_ICONS`,
 * never an SVG or HTML string from the manifest (T-241-11), and the route path
 * is used only as a router path (same-origin, enforced server-side).
 */
export function PluginToolCard({ entry }: { entry: FrontendModuleEntry }) {
  const { i18n } = useTranslation();
  const Icon = PLUGIN_ICONS[entry.icon ?? ""] ?? Puzzle;
  const label = resolvePluginLabel(entry, i18n.language);
  return (
    <Link
      to="/$"
      params={{ _splat: entry.routePath?.replace(/^\//, "") ?? "" }}
      className={cardClass}
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
      </div>
    </Link>
  );
}

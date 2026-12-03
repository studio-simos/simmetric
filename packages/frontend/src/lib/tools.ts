// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { LucideIcon } from "lucide-react";
import {
  AppWindow,
  BarChart3,
  Blocks,
  BookOpen,
  Bot,
  Cable,
  Columns2,
  FileText,
  Globe,
  LayoutGrid,
  MessageSquare,
  Puzzle,
  Settings,
  Sparkles,
  SquarePen,
  Store,
  Upload,
} from "lucide-react";

export interface ToolItem {
  slug: string;
  /** i18n key for the card title; the copy lives in `src/i18n/locales`. */
  labelKey: string;
  /** i18n key for the one-line description, interpolated with `{{app}}`. */
  descriptionKey: string;
  icon: LucideIcon;
  /**
   * The menu section that owns the surface. A card is hidden only when the
   * server says the section is absent; an unknown answer leaves it visible.
   */
  menuSection?: string;
  /** The permission the surface needs. Unknown data is never treated as denied. */
  permission?: string;
  /** Existing page to open instead of the generic tool page. */
  href?:
    | "/"
    | "/analytics"
    | "/settings"
    | "/workspaces"
    | "/documents"
    | "/knowledge-base"
    | "/uploads"
    | "/skills"
    | "/chats"
    | "/model"
    | "/model-compare"
    | "/mcp-marketplace"
    | "/mcp-connections"
    | "/plugin"
    | "/widgets";
  /**
   * A surface the API server serves itself (the Web Studio IDE is an Express
   * mount, not a route of this SPA). A plain anchor performs a full-page
   * navigation — a router push would land on the SPA's own 404.
   */
  externalHref?: string;
}

export interface ToolSection {
  labelKey: string;
  items: ToolItem[];
}

const item = (
  slug: string,
  icon: LucideIcon,
  target: Pick<ToolItem, "href" | "externalHref" | "menuSection" | "permission">,
): ToolItem => ({
  slug,
  labelKey: `tools.item.${slug}.label`,
  descriptionKey: `tools.item.${slug}.description`,
  icon,
  ...target,
});

export const toolSections: ToolSection[] = [
  {
    labelKey: "tools.section.azioni",
    items: [
      item("nuova-chat", SquarePen, { href: "/" }),
      item("scegli-modello", Bot, { href: "/model" }),
      item("confronto-modelli", Columns2, { href: "/model-compare" }),
    ],
  },
  {
    labelKey: "tools.section.chat",
    items: [
      item("chat", MessageSquare, { href: "/chats" }),
      item("workspace", LayoutGrid, { href: "/workspaces" }),
      item("skills", Sparkles, { href: "/skills" }),
      item("web-studio", Globe, { externalHref: "/webstudio/" }),
    ],
  },
  {
    labelKey: "tools.section.conoscenza",
    items: [
      item("documenti", FileText, { href: "/documents" }),
      item("wiki", BookOpen, { href: "/knowledge-base" }),
      item("caricamenti", Upload, { href: "/uploads" }),
    ],
  },
  {
    labelKey: "tools.section.piattaforma",
    items: [
      item("analytics", BarChart3, {
        href: "/analytics",
        menuSection: "analytics",
        permission: "analytics:read",
      }),
      item("widget", AppWindow, { href: "/widgets" }),
      item("mcp-marketplace", Store, { href: "/mcp-marketplace" }),
      item("mcp-connections", Cable, { href: "/mcp-connections" }),
      item("plugin", Puzzle, { href: "/plugin" }),
    ],
  },
  {
    labelKey: "tools.section.sistema",
    items: [item("impostazioni", Settings, { href: "/settings" })],
  },
];

/**
 * Hide a card only on a positive answer: when the section or the permission is
 * known and does not contain the card's requirement. Undefined data ("still
 * loading", "the request failed") never hides a card — a blank menu is worse
 * than a link the server then rejects.
 */
export function isToolVisible(item: ToolItem, sections: unknown, permissions: unknown): boolean {
  // `apiGet` does not validate a 200 body, so the field can be any shape: an
  // object or a string would make `.includes` throw or answer about characters.
  // Only a real array carries a positive "not here"; anything else is unknown.
  if (item.menuSection !== undefined && Array.isArray(sections)) {
    if (!sections.includes(item.menuSection)) return false;
  }
  if (item.permission !== undefined && Array.isArray(permissions)) {
    if (!permissions.includes(item.permission)) return false;
  }
  return true;
}

export const findTool = (slug: string): { sectionKey: string; item: ToolItem } | null => {
  for (const section of toolSections) {
    const found = section.items.find((i) => i.slug === slug);
    if (found) return { sectionKey: section.labelKey, item: found };
  }
  return null;
};

export const ToolsIcon = Blocks;

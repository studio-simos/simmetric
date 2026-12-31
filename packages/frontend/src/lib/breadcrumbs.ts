// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { BreadcrumbItem } from "@/components/layout/page-breadcrumbs";
import { useMe, useMenuSections } from "@/queries/use-auth";

type KnowledgeSection = "knowledgeBase" | "workspaces" | "documents" | "uploads";

/**
 * The gate that decides whether an intermediate crumb is a link. It mirrors
 * the page's real route gate — never the tools navigation map (Pitfall 14).
 */
type BreadcrumbGate =
  | { kind: "section"; section: KnowledgeSection }
  | { kind: "permission"; permission: string }
  | { kind: "always" };

export interface BreadcrumbTarget {
  labelKey: string;
  to: BreadcrumbItem["to"];
  gate: BreadcrumbGate;
}

/** `unknown` until the API answers: anything not an array fails open (D-07). */
export interface BreadcrumbReachability {
  menuSections?: unknown;
  permissions?: unknown;
}

/**
 * The single data map for static trail levels (D-04). Every target is an
 * existing route in the real route tree (D-05); dynamic labels (archive name,
 * page title, run name, workspace name) are supplied by the caller.
 */
export const breadcrumbTargets = {
  wiki: {
    labelKey: "knowledge.wiki.title",
    to: "/knowledge-base",
    gate: { kind: "section", section: "knowledgeBase" },
  },
  archives: {
    labelKey: "knowledge.wiki.archives",
    to: "/archives",
    gate: { kind: "section", section: "knowledgeBase" },
  },
  archive: {
    labelKey: "knowledge.wiki.archives",
    to: "/archives/$archiveId",
    gate: { kind: "section", section: "knowledgeBase" },
  },
  synthesis: {
    labelKey: "knowledge.synthesis.title",
    to: "/synthesis",
    gate: { kind: "section", section: "knowledgeBase" },
  },
  workspaces: {
    labelKey: "knowledge.workspaces.title",
    to: "/workspaces",
    gate: { kind: "section", section: "workspaces" },
  },
  settings: {
    labelKey: "settings.title",
    to: "/settings",
    gate: { kind: "always" },
  },
  marketplace: {
    labelKey: "marketplace.title",
    to: "/mcp-marketplace",
    gate: { kind: "always" },
  },
  documents: {
    labelKey: "knowledge.documents.title",
    to: "/documents",
    gate: { kind: "section", section: "documents" },
  },
  uploads: {
    labelKey: "knowledge.uploads.title",
    to: "/uploads",
    gate: { kind: "section", section: "uploads" },
  },
  mcpConnections: {
    labelKey: "routeMeta.mcpConnections.title",
    to: "/mcp-connections",
    gate: { kind: "permission", permission: "admin:settings" },
  },
  root: {
    labelKey: "strumenti.breadcrumb.root",
    to: "/strumenti",
    gate: { kind: "always" },
  },
  chats: {
    labelKey: "chat.overview.title",
    to: "/chats",
    gate: { kind: "always" },
  },
  skills: {
    labelKey: "skills.title",
    to: "/skills",
    gate: { kind: "always" },
  },
  widgets: {
    labelKey: "widgets.title",
    to: "/widgets",
    gate: { kind: "always" },
  },
} satisfies Record<string, BreadcrumbTarget>;

/**
 * The repo tri-state rule (D-07): only a positive denial renders plain text.
 * Undefined, loading, failed or a malformed payload is unknown and fails open,
 * matching `isToolVisible` and `KnowledgeGate`.
 */
export function isBreadcrumbTargetReachable(
  target: BreadcrumbTarget,
  reachability: BreadcrumbReachability,
): boolean {
  const { gate } = target;
  if (gate.kind === "always") return true;
  if (gate.kind === "section") {
    if (!Array.isArray(reachability.menuSections)) return true;
    return reachability.menuSections.includes(gate.section);
  }
  if (!Array.isArray(reachability.permissions)) return true;
  return reachability.permissions.includes(gate.permission);
}

/**
 * Build the `PageBreadcrumbs` item for a mapped target. A denied target keeps
 * only its label — no `to`, no `params` — so it renders as plain text.
 */
export function breadcrumbLink(
  target: BreadcrumbTarget,
  t: (key: string) => string,
  reachability: BreadcrumbReachability,
  options?: { params?: Record<string, string>; label?: string },
): BreadcrumbItem {
  const label = options?.label || t(target.labelKey);
  if (!isBreadcrumbTargetReachable(target, reachability)) return { label };
  return {
    label,
    ...(target.to === undefined ? {} : { to: target.to }),
    ...(options?.params === undefined ? {} : { params: options.params }),
  };
}

/** Read the two reachability sources (`useMe` permissions + menu sections). */
export function useBreadcrumbReachability(): BreadcrumbReachability {
  const meQuery = useMe();
  const sectionsQuery = useMenuSections();
  return {
    menuSections: sectionsQuery.data?.menuSections,
    permissions: meQuery.data?.permissions,
  };
}

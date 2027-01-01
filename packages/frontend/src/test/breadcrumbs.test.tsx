// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { i18n } from "@/i18n";
import {
  breadcrumbLink,
  breadcrumbTargets,
  isBreadcrumbTargetReachable,
  type BreadcrumbReachability,
  type BreadcrumbTarget,
} from "@/lib/breadcrumbs";
import { routeTree } from "@/routeTree.gen";

const SAMPLE_PARAMS: Record<string, Record<string, string>> = {
  "/archives/$archiveId": { archiveId: "a1" },
};

describe("breadcrumbTargets route tree", () => {
  it("resolves every mapped target in the real route tree", () => {
    const router = createRouter({
      routeTree,
      context: { queryClient: new QueryClient(), i18nLanguage: "it" },
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    for (const [name, target] of Object.entries(breadcrumbTargets)) {
      const params = typeof target.to === "string" ? SAMPLE_PARAMS[target.to] : undefined;
      const location = router.buildLocation(
        (params ? { to: target.to, params } : { to: target.to }) as never,
      );
      const matches = router.matchRoutes(location.pathname);
      const last = matches[matches.length - 1];

      expect(last, name).toBeDefined();
      expect(last?.routeId, name).not.toBe("/$");
      expect(last?.routeId, name).not.toBe("__root__");
    }
  });
});

describe("isBreadcrumbTargetReachable", () => {
  const sectionTarget: BreadcrumbTarget = breadcrumbTargets.wiki;
  const permissionTarget: BreadcrumbTarget = breadcrumbTargets.mcpConnections;
  const alwaysTarget: BreadcrumbTarget = breadcrumbTargets.settings;

  it("fails open when menuSections is unknown", () => {
    const unknowns: BreadcrumbReachability[] = [
      {},
      { menuSections: undefined },
      { menuSections: { knowledgeBase: true } },
      { menuSections: "knowledgeBase" },
    ];
    for (const reach of unknowns) {
      expect(isBreadcrumbTargetReachable(sectionTarget, reach)).toBe(true);
    }
  });

  it("follows menuSections when it is an array", () => {
    expect(isBreadcrumbTargetReachable(sectionTarget, { menuSections: ["knowledgeBase"] })).toBe(
      true,
    );
    expect(isBreadcrumbTargetReachable(sectionTarget, { menuSections: [] })).toBe(false);
    expect(isBreadcrumbTargetReachable(sectionTarget, { menuSections: ["documents"] })).toBe(
      false,
    );
  });

  it("fails open on unknown permissions and denies a positive absence", () => {
    expect(isBreadcrumbTargetReachable(permissionTarget, {})).toBe(true);
    expect(
      isBreadcrumbTargetReachable(permissionTarget, { permissions: "admin:settings" }),
    ).toBe(true);
    expect(
      isBreadcrumbTargetReachable(permissionTarget, { permissions: ["admin:settings"] }),
    ).toBe(true);
    expect(isBreadcrumbTargetReachable(permissionTarget, { permissions: [] })).toBe(false);
  });

  it("treats always targets as reachable", () => {
    expect(
      isBreadcrumbTargetReachable(alwaysTarget, { menuSections: [], permissions: [] }),
    ).toBe(true);
  });
});

describe("breadcrumbLink", () => {
  const t = (key: string) => `t:${key}`;

  it("returns to and params when reachable, honoring the label override", () => {
    expect(
      breadcrumbLink(
        breadcrumbTargets.archive,
        t,
        { menuSections: ["knowledgeBase"] },
        { label: "Manuale", params: { archiveId: "a1" } },
      ),
    ).toEqual({
      label: "Manuale",
      to: "/archives/$archiveId",
      params: { archiveId: "a1" },
    });
  });

  it("returns only the label when denied", () => {
    const item = breadcrumbLink(breadcrumbTargets.wiki, t, { menuSections: ["workspaces"] });
    expect(item).toEqual({ label: "t:knowledge.wiki.title" });
    expect(item.to).toBeUndefined();
    expect(item.params).toBeUndefined();
  });

  it("translates the label key when no override is passed", () => {
    expect(breadcrumbLink(breadcrumbTargets.settings, t, {})).toEqual({
      label: "t:settings.title",
      to: "/settings",
    });
  });

  it("maps the new always-reachable levels with empty reachability", () => {
    const cases = [
      ["root", "/strumenti", "t:strumenti.breadcrumb.root"],
      ["chats", "/chats", "t:chat.overview.title"],
      ["skills", "/skills", "t:skills.title"],
      ["widgets", "/widgets", "t:widgets.title"],
    ] as const;
    for (const [name, to, label] of cases) {
      const target = breadcrumbTargets[name];
      expect(isBreadcrumbTargetReachable(target, {}), name).toBe(true);
      expect(breadcrumbLink(target, t, {}), name).toEqual({ label, to });
    }
  });
});

describe("PageBreadcrumbs base path", () => {
  it("prefixes intermediate hrefs with the router basepath and keeps aria-current", async () => {
    await i18n.changeLanguage("it");
    const rootRoute = createRootRoute({
      component: () => (
        <PageBreadcrumbs items={[{ label: "Widget", to: "/widgets" }, { label: "Nuovo" }]} />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/next/"] }),
      basepath: "/next",
    });
    render(<RouterProvider router={router} />);

    const link = await screen.findByRole("link", { name: "Widget" });
    expect(link.getAttribute("href")).toMatch(/^\/next\//);
    expect(screen.getByRole("heading", { name: "Nuovo" })).toHaveAttribute("aria-current", "page");
  });
});

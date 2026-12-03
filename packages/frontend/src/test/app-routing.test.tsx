// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { routeTree } from "@/routeTree.gen";

async function loadAt(path: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient: new QueryClient(), i18nLanguage: "it" },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// Assert only that the router resolves a match, never page content:
// routes are rewritten as the app is built and this must keep passing.
// The root shell renders a full <html> document, which cannot be mounted
// inside Testing Library's container — so the contract is router state.
describe("App routing", () => {
  it("resolves the index route", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/");

    expect(router.state.status).toBe("idle");
    expect(router.state.matches.map((match) => match.routeId)).toContain("/");
  });

  it("resolves an unknown path through the catch-all route", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/this-route-does-not-exist");
    const routeIds = router.state.matches.map((match) => match.routeId);

    expect(router.state.status).toBe("idle");
    expect(routeIds).toContain("__root__");
    // The splat is the only match below the root: `/$` (Pitfall 10).
    expect(routeIds).toContain("/$");
  });

  it("routes the retired system paths through the catch-all", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    // The static files are gone on purpose: they would outrank the splat and
    // silently disable the manifest route slot (D-01, T-241-06).
    for (const path of ["/sso", "/event-log"]) {
      const router = await loadAt(path);
      const routeIds = router.state.matches.map((match) => match.routeId);

      expect(router.state.status, path).toBe("idle");
      expect(routeIds, path).toContain("/$");
      expect(routeIds, path).not.toContain(path);
    }
  });

  it("resolves the entity form routes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const cases = [
      ["/workspaces/new", "/workspaces_/new"],
      ["/workspaces/w1/edit", "/workspaces_/$workspaceId/edit"],
      ["/skills/new", "/skills_/new"],
      ["/skills/s1/edit", "/skills_/$skillId/edit"],
      ["/mcp-connections", "/mcp-connections"],
      ["/mcp-connections/new", "/mcp-connections_/new"],
      ["/mcp-connections/c1/edit", "/mcp-connections_/$connectionId/edit"],
      ["/workspaces/projects/new", "/workspaces_/projects_/new"],
      ["/mcp-marketplace/new", "/mcp-marketplace_/new"],
    ] as const;

    for (const [path, routeId] of cases) {
      const router = await loadAt(path);

      expect(router.state.status, path).toBe("idle");
      expect(
        router.state.matches.map((match) => match.routeId),
        path,
      ).toContain(routeId);
      expect(router.state.location.pathname, path).toBe(path);
    }
  });
});

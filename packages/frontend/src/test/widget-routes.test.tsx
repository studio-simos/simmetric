// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { routeTree } from "@/routeTree.gen";

/**
 * Resolves the real generated route tree. The root shell renders a full <html>
 * document, which cannot be mounted inside Testing Library's container — so the
 * contract here is router state, never page content.
 */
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

describe("widget routes", () => {
  it("resolves the plural widget routes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const list = await loadAt("/widgets");
    expect(list.state.matches.map((match) => match.routeId)).toContain("/widgets");

    const create = await loadAt("/widgets/new");
    expect(create.state.matches.map((match) => match.routeId)).toContain("/widgets_/new");
    expect(create.state.location.pathname).toBe("/widgets/new");

    const edit = await loadAt("/widgets/w1/edit");
    expect(edit.state.matches.map((match) => match.routeId)).toContain("/widgets_/$widgetId/edit");
  });

  it("redirects the old singular path", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/widget");

    expect(router.state.location.pathname).toBe("/widgets");
  });

  it("does not register the old singular form routes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const create = await loadAt("/widgets/new");
    const edit = await loadAt("/widgets/w1/edit");

    expect(Object.keys(create.routesById)).not.toContain("/widget_/new");
    expect(Object.keys(edit.routesById)).not.toContain("/widget_/$widgetId/edit");
    expect(create.state.matches.map((match) => match.routeId)).not.toContain("/widget_/new");
    expect(edit.state.matches.map((match) => match.routeId)).not.toContain(
      "/widget_/$widgetId/edit",
    );
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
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

describe("ritorno OAuth dei connettori", () => {
  it("porta a /settings/connettori conservando oauth=authorized", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/settings?tab=connectors&oauth=authorized");

    expect(router.state.location.pathname).toBe("/settings/connettori");
    expect(router.state.location.search).toMatchObject({ oauth: "authorized" });
  });

  it("un oauth senza tab porta comunque ai connettori", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/settings?oauth=error");

    expect(router.state.location.pathname).toBe("/settings/connettori");
    expect(router.state.location.search).toMatchObject({ oauth: "error" });
  });

  it("senza parametri resta il redirect al profilo", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/settings");

    expect(router.state.location.pathname).toBe("/settings/informazioni-personali");
    expect(router.state.location.search).not.toMatchObject({ oauth: "authorized" });
  });
});

it("tab=connectors senza oauth porta ai connettori senza parametri", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  const router = await loadAt("/settings?tab=connectors");

  expect(router.state.location.pathname).toBe("/settings/connettori");
  expect(router.state.location.search).not.toMatchObject({ oauth: "authorized" });
});

it("un oauth sconosciuto non si perde: viene trattato come errore", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  const router = await loadAt("/settings?oauth=cancelled");

  expect(router.state.location.pathname).toBe("/settings/connettori");
  expect(router.state.location.search).toMatchObject({ oauth: "error" });
});

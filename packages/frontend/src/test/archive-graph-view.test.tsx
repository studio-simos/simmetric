// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchiveGraphView } from "@/components/knowledge/archive-graph-view";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  // jsdom has no layout: the chart maps client coordinates through the SVG
  // screen matrix, so a neutral matrix makes a click at cx/cy hit the node.
  Object.defineProperty(SVGSVGElement.prototype, "getScreenCTM", {
    configurable: true,
    value: () => ({ inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) }),
  });
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function mockGraph(body: unknown) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    if (String(input).endsWith("/api/archives/a1/graph")) return Promise.resolve(ok(body));
    return Promise.resolve(ok({}));
  });
}

function renderView(onOpenPage = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ArchiveGraphView archiveId="a1" onOpenPage={onOpenPage} />
    </QueryClientProvider>,
  );
  return { onOpenPage };
}

const graph = {
  nodes: [{ id: "n1", title: "Introduzione", category: "concepts", slug: "intro" }],
  edges: [],
};

describe("ArchiveGraphView", () => {
  it("mostra lo stato vuoto per un archivio senza collegamenti", async () => {
    mockGraph({ nodes: [], edges: [] });
    renderView();
    expect(
      await screen.findByText("Nessun collegamento da mostrare in questo archivio."),
    ).toBeTruthy();
  });

  it("mostra il payload illeggibile con un pulsante per riprovare", async () => {
    mockGraph({ nope: true });
    renderView();
    expect(await screen.findByText("Il grafo restituito non è leggibile.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
  });

  it("apre la pagina quando si seleziona un nodo", async () => {
    mockGraph(graph);
    const { onOpenPage } = renderView();

    const circle = await waitFor(() => {
      const found = document.querySelector(".ts-chart-host svg circle");
      if (!found) throw new Error("grafo non ancora renderizzato");
      return found;
    });
    fireEvent.click(circle, {
      clientX: Number(circle.getAttribute("cx")),
      clientY: Number(circle.getAttribute("cy")),
    });

    await waitFor(() => expect(onOpenPage).toHaveBeenCalledWith("intro"));
  });
});

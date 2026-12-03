// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchivePageEditor } from "@/components/knowledge/archive-page-editor";
import { setToken } from "@/lib/auth-token";
import type { ArchivePage } from "@/lib/archive-types";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;
const fail = (status: number, body: unknown) =>
  ({ ok: false, status, statusText: "Error", json: async () => body }) as Response;

const page: ArchivePage = {
  id: "p1",
  archiveId: "a1",
  slug: "intro",
  title: "Introduzione",
  category: "concepts",
  bodyText: "# Vecchio",
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

function renderEditor(props: { page?: ArchivePage } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const onClose = vi.fn();
  render(
    <ArchivePageEditor
      archiveId="a1"
      {...(props.page ? { page: props.page } : {})}
      onClose={onClose}
    />,
    { wrapper },
  );
  return { onClose };
}

describe("ArchivePageEditor", () => {
  it("creates a page with its category", async () => {
    fetchMock.mockResolvedValue(ok({ id: "p9", slug: "nuova" }, 201));
    const { onClose } = renderEditor();

    fireEvent.change(screen.getByLabelText("Titolo"), { target: { value: "Nuova" } });
    fireEvent.change(screen.getByLabelText("Contenuto"), { target: { value: "# Nuova" } });
    fireEvent.change(screen.getByLabelText("Categoria"), { target: { value: "entities" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea pagina" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      title: "Nuova",
      content: "# Nuova",
      category: "entities",
    });
  });

  it("saves the body of an existing page without resending the title", async () => {
    fetchMock.mockResolvedValue(ok({ id: "p1", slug: "intro" }));
    const { onClose } = renderEditor({ page });

    fireEvent.change(screen.getByLabelText("Contenuto"), { target: { value: "# Nuovo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/archives/a1/pages/intro");
    expect(JSON.parse(String(init.body))).toEqual({ body: "# Nuovo" });
  });

  it("keeps the editor open and lists the schema violations", async () => {
    fetchMock.mockResolvedValue(
      fail(400, { error: "Schema validation failed", violations: ["Manca la sezione Fonti"] }),
    );
    const { onClose } = renderEditor();

    fireEvent.change(screen.getByLabelText("Contenuto"), { target: { value: "# Nuova" } });
    fireEvent.click(screen.getByRole("button", { name: "Crea pagina" }));

    expect(await screen.findByText("Manca la sezione Fonti")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("warns about a concurrent modification and reloads the page", async () => {
    fetchMock.mockResolvedValue(fail(409, { error: "Page was modified concurrently." }));
    const { onClose } = renderEditor({ page });

    fireEvent.change(screen.getByLabelText("Contenuto"), { target: { value: "# Nuovo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));

    expect(await screen.findByText(/modificata da qualcun altro/i)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    // A stale save must not overwrite the newer version.
    expect(screen.getByRole("button", { name: "Salva" })).toBeDisabled();
  });

  it("toggles the markdown preview", () => {
    renderEditor();
    fireEvent.change(screen.getByLabelText("Contenuto"), { target: { value: "# Titolo" } });
    fireEvent.click(screen.getByRole("button", { name: "Anteprima" }));
    expect(screen.getByRole("heading", { name: "Titolo" })).toBeTruthy();
  });
});

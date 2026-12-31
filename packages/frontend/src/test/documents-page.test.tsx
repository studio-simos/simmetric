// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
import { DocumentsPage } from "@/components/knowledge/documents-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  setToken("jwt");
  localStorage.setItem("lastWorkspaceId", "w1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const rows = [
  {
    id: "d1",
    workspaceId: "w1",
    name: "Manuale.pdf",
    type: "pdf",
    status: "completed",
    progress: 100,
    fileSize: 2048,
    createdAt: "2026-11-03T10:00:00Z",
  },
];

const archiveRow = {
  id: "a1",
  name: "Archivio",
  slug: "archivio",
  description: null,
  pageCount: 0,
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
};

const DEFAULT_PERMISSIONS = [
  "document:read",
  "document:delete",
  "document:write",
  "archive:write",
];

interface RenderOptions {
  body?: unknown;
  workspaces?: unknown[] | "pending" | "error";
  me?: "pending" | "error";
  sections?: string[];
  permissions?: string[];
  archives?: unknown[] | "error";
  bulkDeleteResult?: unknown;
  documentsStatus?: number;
  acl?: unknown;
  noRetry?: boolean;
}

function renderPage({
  body = rows,
  workspaces = [{ id: "w1", name: "A" }],
  me,
  sections = ["documents", "uploads"],
  permissions = DEFAULT_PERMISSIONS,
  archives = [archiveRow],
  bulkDeleteResult = { deleted: ["d1"], failed: [] },
  documentsStatus,
  acl = { mode: "workspace", roles: [] },
  noRetry = false,
}: RenderOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      if (me === "pending") return new Promise(() => {});
      if (me === "error") {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(
        ok({
          id: "u1",
          username: "user",
          email: "user@example.com",
          firstName: null,
          lastName: null,
          avatar: null,
          customInstructions: null,
          textSize: null,
          mustChangePassword: false,
          hasOnboarded: true,
          roles: [],
          permissions,
        }),
      );
    }
    if (url.endsWith("/roles/me/menu-sections")) {
      return Promise.resolve(ok({ menuSections: sections, settingsSections: [] }));
    }
    if (url.endsWith("/workspaces")) {
      if (workspaces === "pending") return new Promise(() => {});
      if (workspaces === "error") {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok(workspaces));
    }
    const documentsResponse =
      documentsStatus !== undefined
        ? Promise.resolve({
            ok: false,
            status: documentsStatus,
            statusText: "Forbidden",
            json: async () => ({ error: { code: "forbidden", message: "Insufficient permissions" } }),
          } as Response)
        : Promise.resolve(ok(body));
    if (url.endsWith("/api/documents")) return documentsResponse;
    if (url.includes("/documents?workspaceId=w1")) return documentsResponse;
    if (url.includes("/documents/bulk-delete")) {
      return Promise.resolve(ok(bulkDeleteResult));
    }
    if (url.endsWith("/archives")) {
      if (archives === "error") {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok(archives));
    }
    if (url.endsWith("/api/documents/d1/acl")) return Promise.resolve(ok(acl));
    if (url.includes("/documents/d1")) return Promise.resolve(ok({}));
    return Promise.resolve(ok({}));
  });
  const client = noRetry
    ? new QueryClient({ defaultOptions: { queries: { retry: false } } })
    : createQueryClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const documentsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/documents",
    component: () => (
      <SidebarProvider>
        <DocumentsPage />
      </SidebarProvider>
    ),
  });
  // Task 5 owns the viewer page: a placeholder keeps the detail link's target
  // resolvable in these tests.
  const documentDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/documents/$documentId",
    component: () => <p>Documento</p>,
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>Home</p>,
  });
  const uploadsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/uploads",
    component: () => <p>Uploads</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      documentsRoute,
      documentDetailRoute,
      uploadsRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ["/documents"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("DocumentsPage", () => {
  it("renders the server rows", async () => {
    renderPage();
    expect(await screen.findByText("Manuale.pdf")).toBeTruthy();
    expect(screen.getByText("2.0 KB")).toBeTruthy();
    expect(screen.getByText(/Pronto/)).toBeTruthy();
  });

  it("shows the empty state", async () => {
    renderPage({ body: [] });
    expect(await screen.findByText(/Nessun documento/)).toBeTruthy();
  });

  it("shows a skeleton, not an empty state, while the workspace list loads", async () => {
    renderPage({ workspaces: "pending" });
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByText(/Nessun documento/)).toBeNull();
  });

  it("shows the workspace error with retry instead of an empty state", async () => {
    renderPage({ workspaces: "error", noRetry: true });
    expect(await screen.findByText(/Impossibile caricare la conoscenza/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText(/Nessun documento/)).toBeNull();
  });

  it("hides the upload CTA without the uploads section", async () => {
    renderPage({ sections: ["documents"] });
    await screen.findByText("Manuale.pdf");
    expect(screen.queryByText("Carica file")).toBeNull();
  });

  it("shows the ingestion failure message from the list", async () => {
    renderPage({
      body: [{ ...rows[0], status: "failed", statusMessage: "PDF corrotto" }],
    });
    expect(await screen.findByText("PDF corrotto")).toBeTruthy();
    expect(screen.getByText(/Errore/)).toBeTruthy();
  });

  it("deletes after confirmation", async () => {
    renderPage();
    await screen.findByText("Manuale.pdf");
    fireEvent.click(await screen.findByRole("button", { name: "Elimina" }));
    fireEvent.click(await screen.findByRole("button", { name: "Elimina documento" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/documents/d1",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });

  it("permette di selezionare, copiare ed eliminare in blocco", async () => {
    renderPage({ sections: ["documents", "uploads"] });
    await screen.findByText("Manuale.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: /seleziona tutto/i }));
    expect(screen.getByText(/1 selezionat/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /elimina selezionati/i }));
    await screen.findByRole("alertdialog");
  });

  it("elimina in blocco e manda la conferma al server", async () => {
    renderPage();
    await screen.findByText("Manuale.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: /seleziona tutto/i }));
    fireEvent.click(screen.getByRole("button", { name: /elimina selezionati/i }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /elimina 1/i }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/documents/bulk-delete",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("un esito parziale toglie solo le righe confermate e segnala i fallimenti", async () => {
    renderPage({
      body: [rows[0], { ...rows[0], id: "d2", name: "Report.pdf" }],
      bulkDeleteResult: { deleted: ["d1"], failed: [{ id: "d2", error: "locked" }] },
    });
    await screen.findByText("Manuale.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: /seleziona tutto/i }));
    fireEvent.click(screen.getByRole("button", { name: /elimina selezionati/i }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /elimina 2/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Eliminati 1, non eliminati 1."));
    await waitFor(() => expect(screen.getByText(/1 selezionat/i)).toBeInTheDocument());
    expect(screen.getByRole("checkbox", { name: "Manuale.pdf" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Report.pdf" })).toBeChecked();
  });

  it("mostra lo switch admin e la colonna workspace", async () => {
    renderPage({
      sections: ["documents"],
      permissions: ["admin:settings", "document:read"],
      archives: [],
    });
    const toggle = await screen.findByLabelText(/tutti i workspace/i);
    fireEvent.click(toggle);
    expect(await screen.findByText("Workspace")).toBeInTheDocument();
    expect(await screen.findByText("A")).toBeInTheDocument();
  });

  it("non mostra lo switch a chi non è admin", async () => {
    renderPage({ sections: ["documents"], permissions: ["document:read"] });
    await screen.findByText("Manuale.pdf");
    expect(screen.queryByLabelText(/tutti i workspace/i)).toBeNull();
  });

  it("collega il dettaglio del documento", async () => {
    renderPage();
    const link = await screen.findByRole("link", { name: /apri/i });
    expect(link.getAttribute("href")).toContain("/documents/d1");
  });

  it("l'eliminazione singola resta disponibile per chi ha document:delete", async () => {
    renderPage({ permissions: ["document:read", "document:delete"] });
    fireEvent.click(await screen.findByRole("button", { name: /elimina/i }));
    await screen.findByRole("alertdialog");
  });

  it("senza document:read mostra il permesso mancante e nessuna riga", async () => {
    renderPage({ permissions: ["document:delete", "document:write"], body: rows });
    expect(await screen.findByText(/Non hai il permesso di leggere i documenti/)).toBeTruthy();
    expect(screen.queryByText("Manuale.pdf")).toBeNull();
    expect(screen.queryByRole("link", { name: /apri/i })).toBeNull();
  });

  it("un 403 dall'elenco mostra il permesso mancante, non l'errore generico", async () => {
    renderPage({ documentsStatus: 403, noRetry: true });
    expect(await screen.findByText(/Non hai il permesso di leggere i documenti/)).toBeTruthy();
    expect(screen.queryByText(/Impossibile caricare la conoscenza/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Riprova/ })).toBeNull();
  });

  it("mentre /auth/me è in caricamento mostra lo skeleton e non il permesso mancante", async () => {
    renderPage({ me: "pending" });
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByText(/Non hai il permesso di leggere i documenti/)).toBeNull();
  });

  it("un errore di /auth/me mostra l'errore con Riprova, non il permesso mancante", async () => {
    renderPage({ me: "error", noRetry: true });
    expect(await screen.findByText("Impossibile caricare la conoscenza")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText(/Non hai il permesso di leggere i documenti/)).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/documents"))).toBe(false);
  });

  it("con document:read mostra il link di apertura e mantiene gli altri gate", async () => {
    renderPage({
      permissions: ["document:read"],
      sections: ["documents"],
      body: [{ ...rows[0], status: "processing", progress: 40 }],
    });
    const link = await screen.findByRole("link", { name: /apri/i });
    expect(link.getAttribute("href")).toContain("/documents/d1");
    expect(screen.queryByRole("button", { name: /elimina/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /annulla/i })).toBeNull();
    expect(screen.queryByText("Carica file")).toBeNull();
  });

  it("blocca la copia senza archivi scrivibili", async () => {
    renderPage({ archives: [] });
    await screen.findByText("Manuale.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: /seleziona tutto/i }));
    expect(screen.getByRole("button", { name: /copia in archivio/i })).toBeDisabled();
  });

  it("distingue l'errore degli archivi da un elenco vuoto", async () => {
    renderPage({ archives: "error", noRetry: true });
    await screen.findByText("Manuale.pdf");
    expect(await screen.findByText("Impossibile caricare gli archivi.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /seleziona tutto/i }));
    expect(screen.getByRole("button", { name: /copia in archivio/i })).toBeDisabled();
  });

  it("mostra il badge Ristretto solo per i documenti in modalità ruoli", async () => {
    renderPage({
      body: [
        { ...rows[0], aclMode: "roles" },
        { ...rows[0], id: "d2", name: "Pubblico.pdf", aclMode: "workspace" },
      ],
    });
    await screen.findByText("Manuale.pdf");

    const restrictedRow = screen.getByText("Manuale.pdf").closest("tr");
    const openRow = screen.getByText("Pubblico.pdf").closest("tr");
    expect(within(restrictedRow as HTMLElement).getByText("Ristretto")).toBeInTheDocument();
    expect(within(openRow as HTMLElement).queryByText("Ristretto")).toBeNull();
    expect(screen.getAllByText("Ristretto")).toHaveLength(1);
  });

  it("mostra il trigger Accesso solo con document:write e apre il dialog", async () => {
    renderPage();

    const access = await screen.findByRole("button", {
      name: "Apri le impostazioni di accesso per Manuale.pdf",
    });
    fireEvent.click(access);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Accesso al documento")).toBeInTheDocument();
    expect(
      await within(dialog).findByRole("radio", { name: "Predefinito del workspace" }),
    ).toBeChecked();
  });

  it("senza document:write non mostra il trigger Accesso", async () => {
    renderPage({ permissions: ["document:read"] });
    await screen.findByText("Manuale.pdf");

    expect(
      screen.queryByRole("button", { name: "Apri le impostazioni di accesso per Manuale.pdf" }),
    ).toBeNull();
    expect(screen.queryByText("Accesso")).toBeNull();
  });

  it("apre il dialogo di copia quando c'è un archivio scrivibile", async () => {
    renderPage();
    await screen.findByText("Manuale.pdf");
    fireEvent.click(screen.getByRole("checkbox", { name: /seleziona tutto/i }));
    const copyButton = screen.getByRole("button", { name: /copia in archivio/i });
    // Archives are fetched only once /auth/me grants archive:write.
    await waitFor(() => expect(copyButton).toBeEnabled());
    fireEvent.click(copyButton);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});

// jsdom non calcola il layout Tailwind: questo blocco fissa il contratto di
// classi dell'header compatto. Il controllo a 320px in un browser reale su
// /documents (nessuno scroll orizzontale, PageActions visibile) resta una
// verifica umana perché nel repo non esiste un harness di layout Playwright
// (vedi 289-VALIDATION.md, Manual-Only Verifications).
describe("DocumentsPage header a 320px (contratto classi)", () => {
  const ADMIN_UPLOAD_PERMISSIONS = ["admin:settings", "document:read", "document:write"];

  it("compatta l'actions cluster mantenendo PageActions visibili", async () => {
    renderPage({
      permissions: ADMIN_UPLOAD_PERMISSIONS,
      sections: ["documents", "uploads"],
    });

    await screen.findByText("Manuale.pdf");
    const uploadCta = await screen.findByTestId("documents-upload-cta");

    const header = document.querySelector("header");
    if (header === null) throw new Error("PageHeader did not render a <header>");
    const actions = header.children[header.children.length - 1] as HTMLElement;
    expect(actions).toHaveClass("shrink-0", "ml-auto");

    const languagePrefix = `${i18n.t("common.language")}: `;
    const themePrefix = i18n.t("common.themeCurrent").split("{{name}}")[0] ?? "";
    const languageTrigger = within(actions).getByRole("button", {
      name: (accessibleName) => accessibleName.startsWith(languagePrefix),
    });
    const themeTrigger = within(actions).getByRole("button", {
      name: (accessibleName) => accessibleName.startsWith(themePrefix),
    });
    expect(languageTrigger).toBeInTheDocument();
    expect(themeTrigger).toBeInTheDocument();

    const switchLabel = screen.getByText("Mostra tutti i workspace");
    expect(switchLabel).toHaveClass("sr-only", "sm:not-sr-only");
    expect(screen.getByLabelText("Mostra tutti i workspace")).toBeInTheDocument();

    expect(uploadCta).toHaveAttribute("href", "/uploads");
    const uploadIcon = uploadCta.querySelector("svg");
    expect(uploadIcon).toHaveClass("sm:hidden");
    const uploadText = uploadCta.querySelector("span");
    expect(uploadText).toHaveClass("sr-only", "sm:not-sr-only");
    expect(uploadText).toHaveTextContent("Carica file");

    const breadcrumbNav = within(header).getByRole("navigation");
    expect(breadcrumbNav).toHaveClass("min-w-0");
    const heading = within(header).getByRole("heading", { name: "Documenti" });
    expect(heading).toHaveClass("min-w-0", "truncate");
  });
});

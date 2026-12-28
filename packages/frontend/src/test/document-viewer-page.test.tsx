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
import { DocumentViewerPage } from "@/components/knowledge/document-viewer-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { routeTree } from "@/routeTree.gen";
import { setToken } from "@/lib/auth-token";
import type { DocumentText } from "@/lib/document-types";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

const MASKED_TEXT = "[PERSON_1] ha firmato";
const UNMASKED_TEXT = "Mario Rossi ha firmato";
const CLEAN_TEXT = "Nessun segreto";

const documentText = (overrides: Partial<DocumentText> = {}): DocumentText => ({
  text: MASKED_TEXT,
  length: MASKED_TEXT.length,
  name: "Contratto",
  type: "pdf",
  status: "completed",
  ...overrides,
});

const fetchMock = vi.fn();
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  setToken("jwt");
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const failure = (status: number, message: string) =>
  ({
    ok: false,
    status,
    statusText: message,
    json: async () => ({ error: { code: "request_failed", message } }),
  }) as Response;

interface RenderOptions {
  permissions?: string[];
  meError?: boolean;
  text?: DocumentText;
  textStatus?: number;
  textPayload?: unknown;
  unmaskText?: string;
  unmaskFails?: boolean;
  putFails?: boolean;
  acl?: unknown;
}

function mockApi({
  permissions = ["document:read"],
  meError = false,
  text = documentText(),
  textStatus,
  textPayload,
  unmaskText = UNMASKED_TEXT,
  unmaskFails = false,
  putFails = false,
  acl = { mode: "workspace", roles: [] },
}: RenderOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      if (meError) return Promise.resolve(failure(500, "boom"));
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
    if (url.endsWith("/api/documents/d1/acl")) {
      return Promise.resolve(ok(acl));
    }
    if (url.endsWith("/api/documents/d1/text?unmask=true")) {
      return Promise.resolve(
        unmaskFails ? failure(500, "unmask failed") : ok({ ...text, text: unmaskText }),
      );
    }
    if (url.endsWith("/api/documents/d1/text")) {
      if (init?.method === "PUT") {
        return Promise.resolve(putFails ? failure(400, "Testo non valido") : ok({}));
      }
      if (textStatus !== undefined) return Promise.resolve(failure(textStatus, "document failed"));
      return Promise.resolve(ok(textPayload ?? text));
    }
    return Promise.resolve(ok({}));
  });
}

function renderViewer(options: RenderOptions = {}) {
  mockApi(options);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const documentsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/documents",
    component: () => <p>Documenti</p>,
  });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/documents/$documentId",
    component: () => (
      <SidebarProvider>
        <DocumentViewerPage documentId="d1" />
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([documentsRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ["/documents/d1"] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const unmaskRequests = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes("unmask=true")).length;

describe("DocumentViewerPage", () => {
  it("parte mascherato e mostra il toggle solo con dlp:unmask", async () => {
    renderViewer({
      permissions: ["document:read", "dlp:unmask", "document:write"],
      text: documentText({ text: MASKED_TEXT }),
    });

    expect(await screen.findByText(/\[PERSON_1\]/)).toBeInTheDocument();
    expect(await screen.findByText(/dati personali sono sostituiti/i)).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /mostra originale/i });
    expect(toggle).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(await screen.findByText(/Mario Rossi ha firmato/)).toBeInTheDocument();
    expect(screen.queryByText(/dati personali sono sostituiti/i)).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: /nascondi originale/i }));
    expect(await screen.findByText(/\[PERSON_1\]/)).toBeInTheDocument();
  });

  it("su un documento pulito il toggle non esiste", async () => {
    renderViewer({
      permissions: ["document:read", "dlp:unmask", "document:write"],
      text: documentText({ text: CLEAN_TEXT }),
    });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mostra originale/i })).toBeNull();
  });

  it("senza document:write la matita non esiste", async () => {
    renderViewer({
      permissions: ["document:read", "dlp:unmask"],
      text: documentText({ text: CLEAN_TEXT }),
    });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /modifica/i })).toBeNull();
  });

  it("un documento non completato mostra lo stato di elaborazione", async () => {
    renderViewer({
      permissions: ["document:read"],
      text: documentText({ text: "", status: "processing" }),
    });

    expect(await screen.findByText(/elaborazione/i)).toBeInTheDocument();
    expect(screen.queryByText(/\[PERSON_1\]/)).toBeNull();
  });

  it("distingue il 404 da un payload illeggibile", async () => {
    renderViewer({ textStatus: 404 });
    expect(await screen.findByText(/documento non trovato/i)).toBeInTheDocument();
    expect(screen.queryByText(/impossibile leggere il documento/i)).toBeNull();
  });

  it("un payload senza testo è illeggibile, non un documento vuoto", async () => {
    renderViewer({ textPayload: { nope: true } });

    expect(await screen.findByText(/impossibile leggere il documento/i)).toBeInTheDocument();
    expect(screen.queryByText(/nessun testo/i)).toBeNull();
  });

  it("un 402 senza licenza ha una copy dedicata", async () => {
    renderViewer({ textStatus: 402 });

    expect(await screen.findByText(/serve una licenza/i)).toBeInTheDocument();
    expect(screen.queryByText(/impossibile leggere il documento/i)).toBeNull();
  });

  it("un 403 senza permesso ha una copy dedicata", async () => {
    renderViewer({ textStatus: 403 });

    expect(
      await screen.findByText("Non hai il permesso per visualizzare questo documento."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/impossibile leggere il documento/i)).toBeNull();
  });

  it("senza document:read mostra il divieto e non chiede il testo", async () => {
    renderViewer({ permissions: [], text: documentText({ text: CLEAN_TEXT }) });

    expect(
      await screen.findByText("Non hai il permesso per visualizzare questo documento."),
    ).toBeInTheDocument();
    expect(screen.queryByText(CLEAN_TEXT)).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/text"))).toBe(false);
  });

  it("un errore di /auth/me mostra l'errore con Riprova, non il divieto", async () => {
    renderViewer({ meError: true });

    expect(await screen.findByText("Impossibile caricare la conoscenza")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeInTheDocument();
    expect(
      screen.queryByText("Non hai il permesso per visualizzare questo documento."),
    ).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/text"))).toBe(false);
  });

  it("un documento senza testo mostra lo stato vuoto", async () => {
    renderViewer({ text: documentText({ text: "" }) });

    expect(await screen.findByText(/nessun testo/i)).toBeInTheDocument();
    expect(screen.getByText(/non contiene testo/i)).toBeInTheDocument();
  });

  it("copia il testo mostrato e conferma", async () => {
    renderViewer({ text: documentText({ text: CLEAN_TEXT }) });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /copia testo/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CLEAN_TEXT));
    expect(toastSuccess).toHaveBeenCalledWith("Testo copiato.");
  });

  it("una clipboard assente non diventa un successo", async () => {
    renderViewer({ text: documentText({ text: CLEAN_TEXT }) });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: /copia testo/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Impossibile copiare il testo."));
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("il salvataggio manda il testo e segnala la reindicizzazione", async () => {
    renderViewer({
      permissions: ["document:read", "document:write"],
      text: documentText({ text: CLEAN_TEXT }),
    });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /modifica/i }));

    const editor = await screen.findByRole("textbox", { name: /modifica/i });
    fireEvent.change(editor, { target: { value: "Nuovo testo" } });
    fireEvent.click(screen.getByRole("button", { name: /salva/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/documents/d1/text",
        expect.objectContaining({ method: "PUT" }),
      ),
    );
    const put = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/documents/d1/text") &&
        (init as RequestInit | undefined)?.method === "PUT",
    );
    expect(JSON.parse(String((put?.[1] as RequestInit | undefined)?.body))).toEqual({ body: "Nuovo testo" });
    expect(toastSuccess).toHaveBeenCalledWith("Testo salvato. Il documento verrà reindicizzato.");
  });

  it("un salvataggio fallito resta nell'editor e non duplica il toast", async () => {
    renderViewer({
      permissions: ["document:read", "document:write"],
      text: documentText({ text: CLEAN_TEXT }),
      putFails: true,
    });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /modifica/i }));
    const editor = await screen.findByRole("textbox", { name: /modifica/i });
    fireEvent.change(editor, { target: { value: "Nuovo testo" } });
    fireEvent.click(screen.getByRole("button", { name: /salva/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Testo non valido"));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: /modifica/i })).toBeInTheDocument();
  });

  it("con placeholder e senza dlp:unmask la modifica è bloccata prima della richiesta", async () => {
    renderViewer({ permissions: ["document:read", "document:write"] });

    expect(await screen.findByText(/\[PERSON_1\]/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /modifica/i }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Impossibile modificare: il testo contiene dati mascherati.",
      ),
    );
    expect(screen.queryByRole("textbox", { name: /modifica/i })).toBeNull();
    expect(
      fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PUT"),
    ).toBe(false);
  });

  it("con dlp:unmask la modifica richiede il testo originale già caricato", async () => {
    renderViewer({ permissions: ["document:read", "dlp:unmask", "document:write"] });

    expect(await screen.findByText(/\[PERSON_1\]/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /modifica/i }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Impossibile modificare: il testo contiene dati mascherati.",
      ),
    );
    expect(screen.queryByRole("textbox", { name: /modifica/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /mostra originale/i }));
    expect(await screen.findByText(/Mario Rossi ha firmato/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /modifica/i }));

    expect(await screen.findByRole("textbox", { name: /modifica/i })).toHaveValue(UNMASKED_TEXT);
  });

  it("se lo svelamento fallisce resta il testo mascherato con riprova", async () => {
    renderViewer({ permissions: ["document:read", "dlp:unmask"], unmaskFails: true });

    expect(await screen.findByText(/\[PERSON_1\]/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /mostra originale/i }));

    expect(await screen.findByText(/impossibile mostrare il testo originale/i)).toBeInTheDocument();
    expect(screen.getByText(/dati personali sono sostituiti/i)).toBeInTheDocument();

    const before = unmaskRequests();
    fireEvent.click(screen.getByRole("button", { name: /riprova/i }));
    await waitFor(() => expect(unmaskRequests()).toBeGreaterThan(before));
  });

  it("la rotta /documents/:id risolve il dettaglio e non la lista", async () => {
    const router = createRouter({
      routeTree,
      context: { queryClient: new QueryClient(), i18nLanguage: "it" },
      history: createMemoryHistory({ initialEntries: ["/documents/d1"] }),
    });
    await router.load();

    const routeIds = router.state.matches.map((match) => match.routeId);
    expect(routeIds).toContain("/documents_/$documentId");
    expect(routeIds).not.toContain("/documents");
  });

  it("con document:write mostra Accesso e apre il dialog", async () => {
    renderViewer({
      permissions: ["document:read", "document:write"],
      text: documentText({ text: CLEAN_TEXT }),
    });
    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Accesso" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Accesso al documento")).toBeInTheDocument();
    expect(
      await within(dialog).findByRole("radio", { name: "Predefinito del workspace" }),
    ).toBeChecked();
  });

  it("senza document:write il trigger Accesso non esiste", async () => {
    renderViewer({ permissions: ["document:read"], text: documentText({ text: CLEAN_TEXT }) });
    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "Accesso" })).toBeNull();
  });

  it("durante la modifica il trigger Accesso è nascosto", async () => {
    renderViewer({
      permissions: ["document:read", "document:write"],
      text: documentText({ text: CLEAN_TEXT }),
    });
    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accesso" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /modifica/i }));
    expect(await screen.findByRole("textbox", { name: /modifica/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accesso" })).toBeNull();
  });

  it("mostra il badge Ristretto quando la modalità ACL è ruoli", async () => {
    renderViewer({
      permissions: ["document:read"],
      text: documentText({ text: CLEAN_TEXT }),
      acl: { mode: "roles", roles: ["viewer"] },
    });
    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();

    expect(await screen.findByText("Ristretto")).toBeInTheDocument();
  });

  it("in modalità workspace non mostra il badge Ristretto", async () => {
    renderViewer({ permissions: ["document:read"], text: documentText({ text: CLEAN_TEXT }) });
    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/documents/d1/acl")),
      ).toBe(true),
    );
    expect(screen.queryByText("Ristretto")).toBeNull();
  });

  it("il link indietro torna all'elenco dei documenti", async () => {
    renderViewer({ text: documentText({ text: CLEAN_TEXT }) });

    expect(await screen.findByText(CLEAN_TEXT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: /torna ai documenti/i }));

    expect(await screen.findByText("Documenti")).toBeInTheDocument();
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { UploadsPage } from "@/components/knowledge/upload-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { createQueryClient } from "@/lib/query-client";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

const fetchMock = vi.fn();

/** File staging is XHR-based: queue one reply per staged file. */
class FakeXhr {
  static instances: FakeXhr[] = [];
  static responses: Array<{ status: number; body: unknown } | "network-error" | "pending"> = [];
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = "";
  open = vi.fn();
  setRequestHeader = vi.fn();
  sent = false;
  send = vi.fn(() => {
    this.sent = true;
    const next = FakeXhr.responses.shift();
    if (next === "pending") return;
    queueMicrotask(() => {
      if (next === "network-error") {
        this.onerror?.();
        return;
      }
      this.status = next?.status ?? 201;
      this.responseText = JSON.stringify(next?.body ?? {});
      this.onload?.();
    });
  });
  abort = vi.fn(() => {
    if (this.sent) this.onabort?.();
  });
  constructor() {
    FakeXhr.instances.push(this);
  }
}

let assignResolve: (() => void) | null = null;

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  };
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  fetchMock.mockReset();
  FakeXhr.instances = [];
  FakeXhr.responses = [];
  assignResolve = null;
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
const fail = (status = 500) =>
  ({
    ok: false,
    status,
    statusText: "Server Error",
    json: async () => ({ error: "boom" }),
  }) as Response;

const settings = (value: string) => [
  { key: "ALLOW_NON_ADMIN_UPLOAD", value, readOnly: false, envOverridden: false },
];

const archiveRow = (id: string, name: string) => ({
  id,
  name,
  slug: name.toLowerCase(),
  description: null,
  _count: { pages: 0 },
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
});

const documentRow = (id: string, name: string) => ({
  id,
  workspaceId: "w1",
  name,
  type: "pdf",
  status: "completed",
  progress: 100,
  fileSize: 2048,
  createdAt: "2026-11-03T10:00:00Z",
});

interface RenderOptions {
  workspaces?: unknown[] | "pending" | "error";
  permissions?: string[];
  allowNonAdminUpload?: unknown[] | "pending" | "error";
  archives?: unknown[] | "error";
  documents?: unknown[];
  menuSections?: string[] | "pending" | "error";
  copyStatus?: number;
  noRetry?: boolean;
  deferAssign?: boolean;
  cancelFails?: boolean;
}

function renderPage({
  workspaces = [{ id: "w1", name: "A", allowMemberUploads: true }],
  permissions = ["document:write", "archive:write"],
  allowNonAdminUpload = settings("true"),
  archives = [archiveRow("a1", "Archivio")],
  documents = [documentRow("d1", "Manuale.pdf"), documentRow("d2", "Note.txt")],
  menuSections,
  copyStatus,
  noRetry = false,
  deferAssign = false,
  cancelFails = false,
}: RenderOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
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
      if (menuSections === "pending") return new Promise(() => {});
      if (menuSections === "error") return Promise.resolve(fail());
      if (menuSections !== undefined) {
        return Promise.resolve(ok({ menuSections, settingsSections: [] }));
      }
      return Promise.resolve(ok({}));
    }
    if (url.endsWith("/system/settings")) {
      if (allowNonAdminUpload === "pending") return new Promise(() => {});
      if (allowNonAdminUpload === "error") return Promise.resolve(fail());
      return Promise.resolve(ok(allowNonAdminUpload));
    }
    if (url.endsWith("/workspaces")) {
      if (workspaces === "pending") return new Promise(() => {});
      if (workspaces === "error") return Promise.resolve(fail());
      return Promise.resolve(ok(workspaces));
    }
    if (url.endsWith("/archives")) {
      if (archives === "error") return Promise.resolve(fail());
      return Promise.resolve(ok(archives));
    }
    if (url.includes("/documents?")) return Promise.resolve(ok(documents));
    // The pending panel mounts with the page; "no drafts" is a settled list.
    if (url.includes("/uploads/pending")) return Promise.resolve(ok([]));
    if (url.includes("/copy-from-doc")) {
      if (copyStatus !== undefined) return Promise.resolve(fail(copyStatus));
      return Promise.resolve(ok({}));
    }
    if (url.endsWith("/uploads") && method === "POST") {
      return Promise.resolve(
        ok({ id: "u1", originalName: "url", parseStatus: "uploaded", ragEnabled: false }),
      );
    }
    if (url.endsWith("/assign") && method === "POST") {
      if (deferAssign) {
        return new Promise<Response>((resolve) => {
          assignResolve = () => resolve(ok({}));
        });
      }
      return Promise.resolve(ok({}));
    }
    if (url.endsWith("/cancel") && method === "POST") {
      if (cancelFails) return Promise.resolve(fail());
      return Promise.resolve(ok({ id: "d1", cancelled: [] }));
    }
    return Promise.resolve(ok({}));
  });

  const client = noRetry
    ? new QueryClient({ defaultOptions: { queries: { retry: false } } })
    : createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <SidebarProvider>
        <UploadsPage />
      </SidebarProvider>
    </QueryClientProvider>,
  );
}

const posts = (suffix: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith(suffix) &&
      ((init as RequestInit | undefined)?.method ?? "GET") === "POST",
  );

const cancelPosts = () =>
  fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith("/cancel") &&
      ((init as RequestInit | undefined)?.method ?? "GET") === "POST",
  );

async function choose(name: string, option: string) {
  fireEvent.click(await screen.findByRole("combobox", { name }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

function dropFiles(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("dropzone input missing");
  fireEvent.change(input, { target: { files } });
}

describe("UploadsPage", () => {
  it("mostra i link a documenti e wiki quando entrambe le sezioni sono presenti", async () => {
    renderPage({ menuSections: ["uploads", "documents", "knowledgeBase"] });
    await screen.findByText(/trascina/i);

    expect(screen.getByRole("link", { name: "Apri documenti" })).toHaveAttribute(
      "href",
      "/documents",
    );
    expect(screen.getByRole("link", { name: "Sfoglia il wiki" })).toHaveAttribute(
      "href",
      "/knowledge-base",
    );
  });

  it("mostra solo il link ai documenti quando manca la sezione knowledgeBase", async () => {
    renderPage({ menuSections: ["uploads", "documents"] });
    await screen.findByText(/trascina/i);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Sfoglia il wiki" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: "Apri documenti" })).toBeInTheDocument();
  });

  it("mostra solo il link al wiki quando manca la sezione documents", async () => {
    renderPage({ menuSections: ["uploads", "knowledgeBase"] });
    await screen.findByText(/trascina/i);

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Apri documenti" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: "Sfoglia il wiki" })).toBeInTheDocument();
  });

  it("non mostra i link quando entrambe le sezioni sono assenti", async () => {
    renderPage({ menuSections: [] });
    await screen.findByText(/trascina/i);

    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "Apri documenti" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Sfoglia il wiki" })).toBeNull();
    });
  });

  it("mostra entrambi i link quando la risposta delle sezioni è sconosciuta", async () => {
    renderPage();
    await screen.findByText(/trascina/i);

    expect(screen.getByRole("link", { name: "Apri documenti" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sfoglia il wiki" })).toBeInTheDocument();
  });

  it("tiene visibili i link quando menu-sections è in errore", async () => {
    renderPage({ menuSections: "error", noRetry: true });
    await screen.findByText(/trascina/i);

    expect(screen.getByRole("link", { name: "Apri documenti" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sfoglia il wiki" })).toBeInTheDocument();
  });

  it("mostra i link anche mentre i workspace caricano o falliscono", async () => {
    renderPage({ workspaces: "pending", menuSections: ["uploads", "documents", "knowledgeBase"] });
    expect(await screen.findByRole("status")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Apri documenti" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sfoglia il wiki" })).toBeInTheDocument();
  });

  it("mostra i link anche quando i workspace falliscono", async () => {
    renderPage({
      workspaces: "error",
      menuSections: ["uploads", "documents", "knowledgeBase"],
      noRetry: true,
    });
    expect(await screen.findByText(/Impossibile caricare la conoscenza/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Apri documenti" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sfoglia il wiki" })).toBeInTheDocument();
  });

  it("shows the dropzone when a workspace is available", async () => {
    renderPage();
    expect(await screen.findByText(/Trascina qui i file/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scegli file" })).toBeTruthy();
  });

  it("asks for a workspace when none is available", async () => {
    renderPage({ workspaces: [] });
    expect(await screen.findByText(/Seleziona un workspace/)).toBeTruthy();
  });

  it("shows a skeleton, not the empty message, while the workspace list loads", async () => {
    renderPage({ workspaces: "pending" });
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByText(/Seleziona un workspace/)).toBeNull();
  });

  it("shows the workspace error with retry instead of the empty message", async () => {
    renderPage({ workspaces: "error", noRetry: true });
    expect(await screen.findByText(/Impossibile caricare la conoscenza/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText(/Seleziona un workspace/)).toBeNull();
  });

  it("mostra il lock quando il server rifiuterebbe", async () => {
    renderPage({
      workspaces: [{ id: "w1", name: "A", allowMemberUploads: false }],
      permissions: ["document:write"],
      allowNonAdminUpload: settings("false"),
    });
    expect(await screen.findByText(/caricamenti disabilitati/i)).toBeInTheDocument();
    expect(screen.queryByText(/Trascina qui i file/)).toBeNull();
  });

  it("non mostra il lock a un membro con allowMemberUploads attivo", async () => {
    renderPage({
      workspaces: [{ id: "w1", name: "A", allowMemberUploads: true }],
      permissions: ["document:write"],
      allowNonAdminUpload: settings("false"),
    });
    expect(await screen.findByText(/trascina/i)).toBeInTheDocument();
    expect(screen.queryByText(/caricamenti disabilitati/i)).toBeNull();
  });

  it("non blocca la pagina quando il setting non è leggibile", async () => {
    renderPage({
      workspaces: [{ id: "w1", name: "A", allowMemberUploads: false }],
      permissions: ["document:write"],
      allowNonAdminUpload: "error",
      noRetry: true,
    });
    expect(await screen.findByText(/trascina/i)).toBeInTheDocument();
    expect(screen.queryByText(/caricamenti disabilitati/i)).toBeNull();
  });

  it("il chooser offre le quattro destinazioni e l'archivio per KB", async () => {
    renderPage();
    await screen.findByText(/trascina/i);

    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(screen.getByRole("radio", { name: "Solo caricamento" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Solo chat (RAG)" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Knowledge base" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Chat e knowledge base" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Archivio" })).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Knowledge base" }));
    expect(await screen.findByRole("combobox", { name: "Archivio" })).toBeInTheDocument();
  });

  it("senza archive:write disabilita KB, 'both' e la copia", async () => {
    renderPage({ permissions: ["document:write"] });
    await screen.findByText(/trascina/i);

    expect(screen.getByRole("radio", { name: "Knowledge base" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Chat e knowledge base" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Solo chat (RAG)" })).toBeEnabled();
    expect(screen.getByRole("radio", { name: "Solo caricamento" })).toBeEnabled();

    fireEvent.click(screen.getByRole("radio", { name: "Knowledge base" }));
    expect(screen.queryByRole("combobox", { name: "Archivio" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Da documento" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Manuale.pdf" }));

    expect(await screen.findByText(/permesso di scrittura sugli archivi/i)).toBeInTheDocument();
    const copy = screen.getByRole("button", { name: "Copia nell'archivio" });
    expect(copy).toBeDisabled();
    fireEvent.click(copy);
    expect(posts("/copy-from-doc")).toHaveLength(0);
  });

  it("senza archive:write non permette l'import da URL", async () => {
    renderPage({ permissions: ["document:write"] });
    await screen.findByText(/trascina/i);

    const urlSource = screen.getByRole("button", { name: "Da URL" });
    expect(urlSource).toBeDisabled();
    fireEvent.click(urlSource);

    expect(screen.queryByLabelText("Indirizzo")).toBeNull();
    expect(posts("/api/uploads")).toHaveLength(0);
  });

  it("l'ingest da URL esige un archivio", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Da URL" }));
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Importa" }));

    expect(
      await screen.findByText(/Scegli un archivio per la knowledge base/i),
    ).toBeInTheDocument();
    expect(posts("/api/uploads")).toHaveLength(0);
  });

  it("copia i documenti esistenti in un archivio", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Da documento" }));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Manuale.pdf" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Note.txt" }));
    await choose("Archivio", "Archivio");
    fireEvent.click(screen.getByRole("button", { name: "Copia nell'archivio" }));

    await waitFor(() => expect(posts("/api/archives/a1/copy-from-doc")).toHaveLength(1));
    const [, init] = posts("/api/archives/a1/copy-from-doc")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ documentIds: ["d1", "d2"] });
  });

  it("la copia da documento richiede un archivio", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Da documento" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Manuale.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Copia nell'archivio" }));

    expect(await screen.findByText(/Scegli un archivio per la copia/i)).toBeInTheDocument();
    expect(posts("/copy-from-doc")).toHaveLength(0);
  });

  it("mostra l'errore e il retry quando gli archivi non si caricano", async () => {
    renderPage({ archives: "error", noRetry: true });
    fireEvent.click(await screen.findByRole("radio", { name: "Knowledge base" }));

    expect(await screen.findByText(/Impossibile caricare gli archivi/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("disabilita la copia quando non ci sono archivi", async () => {
    renderPage({ archives: [] });
    fireEvent.click(await screen.findByRole("button", { name: "Da documento" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Manuale.pdf" }));

    expect(screen.getByRole("button", { name: "Copia nell'archivio" })).toBeDisabled();
  });

  it("mostra il 403 e lo azzera al cambio di selezione", async () => {
    renderPage({ copyStatus: 403 });
    fireEvent.click(await screen.findByRole("button", { name: "Da documento" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Manuale.pdf" }));
    await choose("Archivio", "Archivio");
    fireEvent.click(screen.getByRole("button", { name: "Copia nell'archivio" }));

    expect(await screen.findByText(/Accesso negato a uno o più documenti/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Manuale.pdf" }));
    await waitFor(() =>
      expect(screen.queryByText(/Accesso negato a uno o più documenti/i)).toBeNull(),
    );
  });

  it("rifiuta un indirizzo non https senza inviare richieste", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Da URL" }));
    await choose("Archivio", "Archivio");
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Importa" }));

    expect(await screen.findByText(/Inserisci un indirizzo https valido/i)).toBeInTheDocument();
    expect(posts("/api/uploads")).toHaveLength(0);
  });

  it("conferma l'importazione da URL e torna alla sorgente file", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Da URL" }));
    await choose("Archivio", "Archivio");
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Importa" }));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("URL messo in coda per l'importazione."),
    );
    expect(posts("/api/uploads")).toHaveLength(1);
    expect(await screen.findByText(/trascina/i)).toBeInTheDocument();
  });

  it("carica i file in sequenza e assegna alla destinazione scelta al drop", async () => {
    FakeXhr.responses = [
      { status: 500, body: { error: { message: "primo fallito" } } },
      { status: 201, body: { id: "u2", originalName: "b.pdf", parseStatus: "uploaded" } },
    ];
    renderPage();
    await screen.findByText(/trascina/i);

    fireEvent.click(screen.getByRole("radio", { name: "Knowledge base" }));
    await choose("Archivio", "Archivio");

    dropFiles([
      new File(["a"], "a.pdf", { type: "application/pdf" }),
      new File(["b"], "b.pdf", { type: "application/pdf" }),
    ]);
    // The destination/archive captured at drop time must survive this change.
    fireEvent.click(screen.getByRole("radio", { name: "Solo caricamento" }));

    await waitFor(() => expect(FakeXhr.instances).toHaveLength(2));
    await waitFor(() => expect(posts("/assign")).toHaveLength(1));

    expect(await screen.findByText("primo fallito")).toBeInTheDocument();
    expect(await screen.findByText("Completato")).toBeInTheDocument();
    const [, init] = posts("/assign")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ rag: false, kb: true, archiveId: "a1" });
  });

  it("annulla una riga in coda senza avviarla né chiamare il server", async () => {
    FakeXhr.responses = ["pending"];
    renderPage();
    await screen.findByText(/trascina/i);

    dropFiles([
      new File(["a"], "a.pdf", { type: "application/pdf" }),
      new File(["b"], "b.pdf", { type: "application/pdf" }),
    ]);

    const cancelB = await screen.findByRole("button", { name: "Annulla b.pdf" });
    expect(FakeXhr.instances).toHaveLength(1);
    fireEvent.click(cancelB);

    expect(await screen.findByText("Annullato")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Annulla b.pdf" })).toBeNull();

    const xhr = FakeXhr.instances[0];
    if (xhr) {
      xhr.status = 201;
      xhr.responseText = JSON.stringify({
        id: "u1",
        originalName: "a.pdf",
        parseStatus: "uploaded",
      });
      xhr.onload?.();
    }
    await waitFor(() => expect(screen.getByText("Completato")).toBeInTheDocument());
    expect(FakeXhr.instances).toHaveLength(1);
    expect(cancelPosts()).toHaveLength(0);
  });

  it("annulla un caricamento in corso abortendo la richiesta locale", async () => {
    FakeXhr.responses = ["pending"];
    renderPage();
    await screen.findByText(/trascina/i);

    dropFiles([new File(["a"], "a.pdf", { type: "application/pdf" })]);
    const cancelA = await screen.findByRole("button", { name: "Annulla a.pdf" });
    const xhr = FakeXhr.instances[0];
    fireEvent.click(cancelA);

    expect(xhr?.abort).toHaveBeenCalled();
    expect(await screen.findByText("Annullato")).toBeInTheDocument();
    expect(cancelPosts()).toHaveLength(0);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("annulla una riga in elaborazione chiamando il cancel del draft senza gamba", async () => {
    FakeXhr.responses = [
      { status: 201, body: { id: "d1", originalName: "a.pdf", parseStatus: "uploaded" } },
    ];
    renderPage({ deferAssign: true });
    await screen.findByText(/trascina/i);

    fireEvent.click(screen.getByRole("radio", { name: "Solo chat (RAG)" }));
    dropFiles([new File(["a"], "a.pdf", { type: "application/pdf" })]);

    await screen.findByText(/Elaborazione/);
    fireEvent.click(screen.getByRole("button", { name: "Annulla a.pdf" }));

    await waitFor(() => expect(posts("/api/uploads/d1/cancel")).toHaveLength(1));
    const [, init] = posts("/api/uploads/d1/cancel")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({});
    expect(screen.getByText("Annullato")).toBeInTheDocument();

    assignResolve?.();
    await act(async () => {
      await Promise.resolve();
    });
    // WR-03: the assign created the legs after the first cancel; a second
    // cancel lands once the assign settles.
    await waitFor(() => expect(posts("/api/uploads/d1/cancel")).toHaveLength(2));
    expect(screen.getByText("Annullato")).toBeInTheDocument();
    expect(screen.queryByText("Completato")).toBeNull();
  });

  it("ripristina lo stato reale quando la cancel di una riga in elaborazione fallisce", async () => {
    FakeXhr.responses = [
      { status: 201, body: { id: "d1", originalName: "a.pdf", parseStatus: "uploaded" } },
    ];
    renderPage({ deferAssign: true, cancelFails: true });
    await screen.findByText(/trascina/i);

    fireEvent.click(screen.getByRole("radio", { name: "Solo chat (RAG)" }));
    dropFiles([new File(["a"], "a.pdf", { type: "application/pdf" })]);

    await screen.findByText(/Elaborazione/);
    fireEvent.click(screen.getByRole("button", { name: "Annulla a.pdf" }));

    await waitFor(() => expect(posts("/api/uploads/d1/cancel")).toHaveLength(1));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // Not confirmed by the server: the row is not declared cancelled.
    expect(screen.queryByText("Annullato")).toBeNull();
    expect(screen.getByText(/Elaborazione/)).toBeInTheDocument();

    assignResolve?.();
    await act(async () => {
      await Promise.resolve();
    });
    expect(await screen.findByText("Completato")).toBeInTheDocument();
    expect(posts("/api/uploads/d1/cancel").length).toBeGreaterThanOrEqual(1);
  });
});

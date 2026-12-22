// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspaceChatDataTab } from "@/components/knowledge/workspace-tabs/chat-data-tab";
import { clearToken, getToken, setToken } from "@/lib/auth-token";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: toastSuccess } }));

const fetchMock = vi.fn();
const createObjectURL = vi.fn(() => "blob:mock");
const revokeObjectURL = vi.fn();
const downloadedNames: string[] = [];

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, statusText: "OK", json: async () => body } as Response;
}

function fileResponse(blob: Blob, contentDisposition: string | null): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    blob: async () => blob,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-disposition" ? contentDisposition : null,
    },
  } as unknown as Response;
}

function renderTab(canImport = true) {
  return render(<WorkspaceChatDataTab workspaceId="w1" canImport={canImport} />);
}

function callTo(suffix: string) {
  return fetchMock.mock.calls.find(([url]) => String(url).endsWith(suffix));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  downloadedNames.length = 0;
  setToken("jwt");

  Object.defineProperty(URL, "createObjectURL", {
    value: createObjectURL,
    configurable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    value: revokeObjectURL,
    configurable: true,
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadedNames.push(this.download);
  });
});

afterEach(() => {
  clearToken();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WorkspaceChatDataTab — export", () => {
  it("scarica il file con l'intestazione del server e il token", async () => {
    const blob = new Blob(['{"chats":[]}'], { type: "application/json" });
    fetchMock.mockResolvedValue(
      fileResponse(blob, 'attachment; filename="Ops_2026-11-16.json"'),
    );

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    await waitFor(() => expect(createObjectURL).toHaveBeenCalledWith(blob));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/workspaces/w1/chats/export");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({ Authorization: "Bearer jwt" });
    expect(downloadedNames).toEqual(["Ops_2026-11-16.json"]);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
  });

  it("un 404 mostra il messaggio localizzato dedicato e non scarica nulla", async () => {
    fetchMock.mockResolvedValue(json({ error: "Workspace non trovato" }, 404));

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Questo workspace non è stato trovato o non è più disponibile.",
    );
    expect(alert).toHaveClass("text-sm", "text-destructive");
    expect(alert).not.toHaveTextContent("Workspace non trovato");
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(downloadedNames).toEqual([]);
  });

  it("un 403 mostra il messaggio di permesso negato", async () => {
    fetchMock.mockResolvedValue(json({ error: "Forbidden" }, 403));

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Non hai il permesso di esportare le chat di questo workspace.",
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("un 500 mostra il messaggio di connessione e non quello del server", async () => {
    fetchMock.mockResolvedValue(json({ error: "boom interno" }, 500));

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Non è stato possibile esportare le chat. Controlla la connessione e riprova.",
    );
    expect(alert).not.toHaveTextContent("boom interno");
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("un errore di rete mostra il messaggio di connessione", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Non è stato possibile esportare le chat. Controlla la connessione e riprova.",
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("un 401 invalida la sessione e non scarica nulla", async () => {
    fetchMock.mockResolvedValue(
      json({ error: { code: "UNAUTHORIZED", message: "scaduto" } }, 401),
    );

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("scaduto");
    expect(getToken()).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("l'errore di export si cancella quando parte un nuovo export", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "Forbidden" }, 403));

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Non hai il permesso di esportare le chat di questo workspace.",
    );

    let resolveSecond!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Esporta chat" }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    const blob = new Blob(['{"chats":[]}'], { type: "application/json" });
    resolveSecond(fileResponse(blob, 'attachment; filename="export.json"'));
    await waitFor(() => expect(downloadedNames).toEqual(["export.json"]));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("WorkspaceChatDataTab — import", () => {
  function chooseFile(file: File) {
    const input = screen.getByLabelText("Importa chat") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
    return input;
  }

  it("mostra l'anteprima e conferma lo stesso file con il formato rilevato", async () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });
    fetchMock.mockImplementation((url: string) => {
      const target = String(url);
      if (target.endsWith("/chats/import/preview")) {
        return Promise.resolve(
          json({
            format: "chatgpt",
            chats: [{ title: "a", messageCount: 2 }],
            warnings: [{ type: "attachments_skipped", count: 1 }],
          }),
        );
      }
      if (target.endsWith("/chats/import/confirm")) {
        return Promise.resolve(json({ imported: 1, skipped: 0 }));
      }
      return Promise.resolve(json({}));
    });

    renderTab();
    chooseFile(file);

    expect(await screen.findByText("Formato rilevato: chatgpt")).toBeInTheDocument();
    expect(screen.getByText(/1 chat trovate con 2 messaggi in totale/i)).toBeInTheDocument();
    expect(screen.getByText(/1 allegati saranno saltati/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Importa 1 chat" }));

    await waitFor(() => expect(callTo("/chats/import/confirm")).toBeDefined());
    const [, init] = callTo("/chats/import/confirm") as [string, RequestInit];
    const body = init.body as FormData;
    expect(body.get("file")).toBe(file);
    expect(body.get("format")).toBe("chatgpt");
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Importate 1 chat. Saltate: 0."),
    );
    await waitFor(() =>
      expect(screen.queryByText("Anteprima di importazione")).not.toBeInTheDocument(),
    );

    const [, previewInit] = callTo("/chats/import/preview") as [string, RequestInit];
    expect((previewInit.body as FormData).get("format")).toBeNull();
  });

  it("ignora una risposta di anteprima obsoleta e conferma il file più recente col suo formato (WR-06)", async () => {
    const fileA = new File(["{}"], "a.json", { type: "application/json" });
    const fileB = new File(["{}"], "b.json", { type: "application/json" });
    const pending: Array<(response: Response) => void> = [];
    fetchMock.mockImplementation((url: string) => {
      if (String(url).endsWith("/chats/import/preview")) {
        return new Promise<Response>((resolve) => {
          pending.push(resolve);
        });
      }
      return Promise.resolve(json({ imported: 1, skipped: 0 }));
    });

    renderTab();
    chooseFile(fileA);
    chooseFile(fileB);
    expect(pending).toHaveLength(2);

    // B resolves first with its own format.
    await act(async () => {
      pending[1]!(
        json({ format: "generic", chats: [{ title: "b", messageCount: 1 }], warnings: [] }),
      );
    });
    expect(await screen.findByText("Formato rilevato: generic")).toBeInTheDocument();

    // Stale A resolves last and must not overwrite B's preview.
    await act(async () => {
      pending[0]!(
        json({ format: "chatgpt", chats: [{ title: "a", messageCount: 9 }], warnings: [] }),
      );
    });
    expect(screen.queryByText("Formato rilevato: chatgpt")).toBeNull();
    expect(screen.getByText("Formato rilevato: generic")).toBeInTheDocument();
    expect(screen.getByText(/1 chat trovate con 1 messaggi in totale/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Importa 1 chat" }));
    await waitFor(() => expect(callTo("/chats/import/confirm")).toBeDefined());
    const [, init] = callTo("/chats/import/confirm") as [string, RequestInit];
    const body = init.body as FormData;
    expect(body.get("file")).toBe(fileB);
    expect(body.get("format")).toBe("generic");
  });

  it("ignora un errore di anteprima obsoleto senza chiudere il file più recente (WR-06)", async () => {
    const fileA = new File(["{}"], "a.json", { type: "application/json" });
    const fileB = new File(["{}"], "b.json", { type: "application/json" });
    let resolveA!: (response: Response) => void;
    let resolveB!: (response: Response) => void;
    let previewCall = 0;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).endsWith("/chats/import/preview")) {
        previewCall += 1;
        return new Promise<Response>((resolve) => {
          if (previewCall === 1) resolveA = resolve;
          else resolveB = resolve;
        });
      }
      return Promise.resolve(json({ imported: 1, skipped: 0 }));
    });

    renderTab();
    chooseFile(fileA);
    chooseFile(fileB);

    await act(async () => {
      resolveB(
        json({ format: "generic", chats: [{ title: "b", messageCount: 1 }], warnings: [] }),
      );
    });
    expect(await screen.findByText("Formato rilevato: generic")).toBeInTheDocument();

    // Stale A fails after B succeeded: no alert, preview stays open.
    await act(async () => {
      resolveA(json({ error: "stale failure" }, 500));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Formato rilevato: generic")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importa 1 chat" })).toBeEnabled();
  });

  it("annullare chiude la finestra e non conferma nulla", async () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/chats/import/preview")
        ? Promise.resolve(json({ format: "generic", chats: [{ messageCount: 1 }], warnings: [] }))
        : Promise.resolve(json({})),
    );

    renderTab();
    chooseFile(file);
    await screen.findByText("Formato rilevato: generic");

    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));

    await waitFor(() =>
      expect(screen.queryByText("Anteprima di importazione")).not.toBeInTheDocument(),
    );
    expect(callTo("/chats/import/confirm")).toBeUndefined();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("un formato non riconosciuto mostra il testo localizzato, non la prosa del server (WR-07)", async () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });
    fetchMock.mockResolvedValue(json({ error: "Unrecognized import format (server prose)" }, 400));

    renderTab();
    chooseFile(file);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Formato di importazione non riconosciuto. Formati supportati: export Simmetric, ChatGPT, Claude, Open WebUI e JSON generico.",
    );
    expect(alert).not.toHaveTextContent("Unrecognized import format (server prose)");
    expect(screen.queryByText("Anteprima di importazione")).not.toBeInTheDocument();
  });

  it("un 401 in anteprima mantiene il messaggio di sessione del server (WR-07)", async () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({ error: { code: "UNAUTHORIZED", message: "sessione scaduta" } }, 401),
    );

    renderTab();
    chooseFile(file);

    expect(await screen.findByRole("alert")).toHaveTextContent("sessione scaduta");
    expect(getToken()).toBeNull();
  });

  it("un errore server in conferma mostra il testo localizzato, non la prosa inglese (WR-07)", async () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });
    fetchMock.mockImplementation((url: string) => {
      if (String(url).endsWith("/chats/import/preview")) {
        return Promise.resolve(
          json({ format: "chatgpt", chats: [{ title: "a", messageCount: 1 }], warnings: [] }),
        );
      }
      return Promise.resolve(json({ error: "Internal server exploded" }, 500));
    });

    renderTab();
    chooseFile(file);
    await screen.findByText("Formato rilevato: chatgpt");

    fireEvent.click(screen.getByRole("button", { name: "Importa 1 chat" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Formato di importazione non riconosciuto. Formati supportati: export Simmetric, ChatGPT, Claude, Open WebUI e JSON generico.",
    );
    expect(alert).not.toHaveTextContent("Internal server exploded");
    expect(screen.getByText("Anteprima di importazione")).toBeInTheDocument();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("una conferma illeggibile non è un'importazione riuscita", async () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });
    fetchMock.mockImplementation((url: string) => {
      const target = String(url);
      if (target.endsWith("/chats/import/preview")) {
        return Promise.resolve(json({ format: "chatgpt", chats: [{ messageCount: 1 }], warnings: [] }));
      }
      return Promise.resolve(json({}));
    });

    renderTab();
    chooseFile(file);
    await screen.findByText("Formato rilevato: chatgpt");

    fireEvent.click(screen.getByRole("button", { name: "Importa 1 chat" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non so leggere/i);
    expect(screen.getByText("Anteprima di importazione")).toBeInTheDocument();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("mostra i warning DLP e di salto del formato simmetric con soli conteggi", async () => {
    const file = new File(["{}"], "export.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({
        format: "simmetric",
        chats: [{ title: "a", messageCount: 3 }],
        warnings: [
          { type: "dlp_redacted", count: 3 },
          { type: "messages_skipped", count: 2 },
          { type: "chats_skipped", count: 1 },
        ],
      }),
    );

    renderTab();
    chooseFile(file);

    expect(await screen.findByText("Formato rilevato: simmetric")).toBeInTheDocument();
    expect(
      screen.getByText(
        "3 elementi sensibili saranno mascherati dal DLP prima dell'importazione",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("2 messaggi saranno saltati (ruolo o contenuto non supportato)"),
    ).toBeInTheDocument();
    expect(screen.getByText("1 chat vuote saranno saltate")).toBeInTheDocument();
    expect(screen.queryByText(/struttura non valida/i)).not.toBeInTheDocument();
  });

  it("i warning di import sono paragrafi che vanno a capo dentro DialogContent (nessun nowrap)", async () => {
    const file = new File(["{}"], "export.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({
        format: "simmetric",
        chats: [{ title: "a", messageCount: 3 }],
        warnings: [{ type: "dlp_redacted", count: 3 }],
      }),
    );

    renderTab();
    chooseFile(file);

    const warning = await screen.findByText(
      "3 elementi sensibili saranno mascherati dal DLP prima dell'importazione",
    );
    expect(warning.tagName).toBe("P");
    expect(warning).toHaveClass("text-xs", "text-amber-500");
    expect(warning).not.toHaveClass("whitespace-nowrap");
    expect(warning).not.toHaveClass("truncate");
    expect(warning.parentElement).toHaveClass("space-y-2");

    const dialog = warning.closest('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog).not.toHaveClass("whitespace-nowrap");
    expect(dialog).not.toHaveClass("overflow-x-auto");
  });

  it("un tipo di warning sconosciuto usa il warning generico, non la struttura non valida", async () => {
    const file = new File(["{}"], "export.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({
        format: "simmetric",
        chats: [{ title: "a", messageCount: 1 }],
        warnings: [{ type: "future_warning", count: 4 }],
      }),
    );

    renderTab();
    chooseFile(file);

    expect(await screen.findByText("4 elementi saranno saltati")).toBeInTheDocument();
    expect(screen.queryByText(/struttura non valida/i)).not.toBeInTheDocument();
  });

  it("non renderizza i warning con conteggio zero", async () => {
    const file = new File(["{}"], "export.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({
        format: "simmetric",
        chats: [{ title: "a", messageCount: 1 }],
        warnings: [
          { type: "dlp_redacted", count: 0 },
          { type: "chats_skipped", count: 0 },
        ],
      }),
    );

    renderTab();
    chooseFile(file);

    expect(await screen.findByText("Formato rilevato: simmetric")).toBeInTheDocument();
    expect(screen.queryByText(/mascherati dal DLP/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/chat vuote saranno saltate/i)).not.toBeInTheDocument();
  });

  it("attachments_skipped interpola il conteggio allegati", async () => {
    const file = new File(["{}"], "export.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({
        format: "chatgpt",
        chats: [{ title: "a", messageCount: 1 }],
        warnings: [{ type: "attachments_skipped", count: 2 }],
      }),
    );

    renderTab();
    chooseFile(file);

    expect(
      await screen.findByText("2 allegati saranno saltati (importazione solo testo)"),
    ).toBeInTheDocument();
  });

  it("invalid_structure continua a usare il warning di struttura non valida", async () => {
    const file = new File(["{}"], "export.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({
        format: "simmetric",
        chats: [{ title: "a", messageCount: 1 }],
        warnings: [{ type: "invalid_structure", count: 5 }],
      }),
    );

    renderTab();
    chooseFile(file);

    expect(
      await screen.findByText("5 chat hanno una struttura non valida e saranno saltate"),
    ).toBeInTheDocument();
  });

  it("un export simmetric vuoto mostra il badge, zeri e conferma disabilitata", async () => {
    const file = new File(["{}"], "empty.json", { type: "application/json" });
    fetchMock.mockResolvedValue(
      json({ format: "simmetric", chats: [], warnings: [] }),
    );

    renderTab();
    chooseFile(file);

    expect(await screen.findByText("Formato rilevato: simmetric")).toBeInTheDocument();
    expect(
      screen.getByText("0 chat trovate con 0 messaggi in totale"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importa 0 chat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Annulla" })).toBeEnabled();
  });

  it("senza workspace:write mostra solo l'esportazione e nessun controllo di import", () => {
    renderTab(false);

    expect(screen.getByRole("button", { name: "Esporta chat" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Importa chat" })).toBeNull();
    expect(screen.queryByLabelText("Importa chat")).toBeNull();
    expect(
      screen.getByText(/Per importare chat serve l'accesso in scrittura/i),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

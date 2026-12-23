// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { DocumentAclDialog } from "@/components/knowledge/document-acl-dialog";
import { DocumentRestrictedBadge } from "@/components/knowledge/document-restricted-badge";
import { setToken } from "@/lib/auth-token";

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
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const failure = (status: number, message = "boom") =>
  ({
    ok: false,
    status,
    statusText: message,
    json: async () => ({ error: { code: "request_failed", message } }),
  }) as Response;

interface RenderDialogOptions {
  get?: () => Promise<Response> | Response;
  put?: (body: unknown) => Promise<Response> | Response;
  documentName?: string;
  onClose?: () => void;
}

function renderDialog(options: RenderDialogOptions = {}) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/documents/d1/acl") && init?.method === "PUT") {
      const body = init.body ? (JSON.parse(String(init.body)) as unknown) : null;
      return Promise.resolve(
        options.put ? options.put(body) : ok(body ?? { mode: "workspace", roles: [] }),
      );
    }
    if (url.endsWith("/api/documents/d1/acl")) {
      return Promise.resolve(options.get ? options.get() : ok({ mode: "workspace", roles: [] }));
    }
    return Promise.resolve(ok({}));
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 }, mutations: { retry: false } },
  });
  const onClose = options.onClose ?? vi.fn();
  render(
    <QueryClientProvider client={client}>
      <DocumentAclDialog
        documentId="d1"
        documentName={options.documentName ?? "Contratto.pdf"}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onClose, client };
}

describe("DocumentAclDialog", () => {
  it("mostra lo skeleton durante il caricamento senza moduli né Salva", async () => {
    const { onClose } = renderDialog({ get: () => new Promise<Response>(() => {}) });

    expect(screen.getByRole("status", { name: "Caricamento…" })).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salva accesso" })).toBeNull();

    const cancel = screen.getByRole("button", { name: "Annulla" });
    expect(cancel).toBeEnabled();
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, "Non hai il permesso di gestire l'accesso al documento."],
    [403, "Non hai il permesso di gestire l'accesso al documento."],
    [402, "Per visualizzare questo documento serve una licenza."],
    [404, "Documento non trovato"],
    [500, "Impossibile leggere le impostazioni di accesso di questo documento."],
  ])("mappa l'errore di caricamento %i", async (status, copy) => {
    renderDialog({ get: () => failure(status) });

    expect(await screen.findByText(copy)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(copy);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salva accesso" })).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Annulla" })).toBeEnabled();
  });

  it("un payload malformato è loadError e Riprova richiama il fetch", async () => {
    let succeed = false;
    let calls = 0;
    renderDialog({
      get: () => {
        calls += 1;
        return succeed ? ok({ mode: "roles", roles: ["viewer"] }) : ok({ nope: true });
      },
    });

    expect(
      await screen.findByText("Impossibile leggere le impostazioni di accesso di questo documento."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva accesso" })).toBeNull();

    const before = calls;
    succeed = true;
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByRole("radio", { name: "Limita ai ruoli" })).toBeChecked();
    expect(calls).toBeGreaterThan(before);
  });

  it("parte dalla modalità workspace con badge Default e Salva disabilitato", async () => {
    renderDialog();

    const workspace = await screen.findByRole("radio", { name: "Predefinito del workspace" });
    expect(workspace).toBeChecked();
    expect(screen.getByText("Predefinita")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Ruoli del workspace ammessi" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Salva accesso" })).toBeDisabled();
  });

  it("in modalità ruoli mostra i ruoli salvati nell'ordine canonico", async () => {
    renderDialog({ get: () => ok({ mode: "roles", roles: ["owner", "viewer"] }) });

    const roles = await screen.findAllByRole("checkbox");
    expect(roles.map((item) => item.id)).toEqual([
      "document-acl-role-viewer",
      "document-acl-role-editor",
      "document-acl-role-owner",
    ]);
    expect(screen.getByRole("checkbox", { name: "Lettore" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Editor" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Proprietario" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Salva accesso" })).toBeDisabled();
  });

  it("salvando in workspace manda roles vuoti, mostra il toast e chiude", async () => {
    const putBodies: unknown[] = [];
    const { onClose } = renderDialog({
      get: () => ok({ mode: "roles", roles: ["viewer"] }),
      put: (body) => {
        putBodies.push(body);
        return ok(body);
      },
    });

    fireEvent.click(await screen.findByRole("radio", { name: "Predefinito del workspace" }));
    const save = screen.getByRole("button", { name: "Salva accesso" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Accesso al documento salvato."));
    expect(putBodies).toEqual([{ mode: "workspace", roles: [] }]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("in ruoli senza selezione mostra l'avviso fail-closed e salva roles vuoti", async () => {
    const putBodies: unknown[] = [];
    renderDialog({
      get: () => ok({ mode: "workspace", roles: [] }),
      put: (body) => {
        putBodies.push(body);
        return ok(body);
      },
    });

    fireEvent.click(await screen.findByRole("radio", { name: "Limita ai ruoli" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Nessun ruolo selezionato: solo il creatore e gli amministratori con bypass completo possono aprire questo documento.",
    );
    const save = screen.getByRole("button", { name: "Salva accesso" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(putBodies).toEqual([{ mode: "roles", roles: [] }]));
  });

  it("selezionare ruoli abilita Salva e invia l'ordine canonico", async () => {
    const putBodies: unknown[] = [];
    renderDialog({
      get: () => ok({ mode: "roles", roles: [] }),
      put: (body) => {
        putBodies.push(body);
        return ok(body);
      },
    });

    fireEvent.click(await screen.findByRole("checkbox", { name: "Proprietario" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Lettore" }));
    expect(screen.queryByRole("status")).toBeNull();
    const save = screen.getByRole("button", { name: "Salva accesso" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(putBodies).toEqual([{ mode: "roles", roles: ["viewer", "owner"] }]));
  });

  it("mantiene le selezioni cambiando modalità nella stessa sessione", async () => {
    renderDialog({ get: () => ok({ mode: "workspace", roles: [] }) });

    fireEvent.click(await screen.findByRole("radio", { name: "Limita ai ruoli" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Editor" }));
    fireEvent.click(screen.getByRole("radio", { name: "Predefinito del workspace" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Limita ai ruoli" }));

    expect(await screen.findByRole("checkbox", { name: "Editor" })).toBeChecked();
  });

  it("durante il salvataggio mostra Salvataggio… e disabilita Salva e Annulla", async () => {
    const deferred: { resolve?: (response: Response) => void } = {};
    const { onClose } = renderDialog({
      get: () => ok({ mode: "workspace", roles: [] }),
      put: () =>
        new Promise<Response>((resolve) => {
          deferred.resolve = resolve;
        }),
    });

    fireEvent.click(await screen.findByRole("radio", { name: "Limita ai ruoli" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva accesso" }));

    expect(await screen.findByRole("button", { name: "Salvataggio…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();
    // Mid-save dismissal is blocked: Escape and the dialog close affordance
    // (localized common.close) must not close while the PUT is in flight.
    expect(screen.getAllByRole("button", { name: "Chiudi" }).length).toBeGreaterThan(0);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await act(async () => {
      deferred.resolve?.(ok({ mode: "roles", roles: [] }));
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Accesso al documento salvato."));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, "Le impostazioni di accesso selezionate non sono valide."],
    [401, "Non hai il permesso di gestire l'accesso al documento."],
    [403, "Non hai il permesso di gestire l'accesso al documento."],
    [402, "Per visualizzare questo documento serve una licenza."],
    [404, "Documento non trovato"],
    [500, "Impossibile salvare l'accesso al documento. Riprova."],
  ])("mappa l'errore di salvataggio %i mantenendo la selezione", async (status, copy) => {
    const { onClose } = renderDialog({
      get: () => ok({ mode: "workspace", roles: [] }),
      put: () => failure(status),
    });

    fireEvent.click(await screen.findByRole("radio", { name: "Limita ai ruoli" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Lettore" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva accesso" }));

    expect(await screen.findByText(copy)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(copy);
    expect(screen.getByRole("checkbox", { name: "Lettore" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Salva accesso" })).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("un echo di salvataggio illeggibile è saveError", async () => {
    renderDialog({
      get: () => ok({ mode: "workspace", roles: [] }),
      put: () => ok({ nope: true }),
    });

    fireEvent.click(await screen.findByRole("radio", { name: "Limita ai ruoli" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva accesso" }));

    expect(
      await screen.findByText("Impossibile salvare l'accesso al documento. Riprova."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salva accesso" })).toBeEnabled();
  });
});

describe("DocumentRestrictedBadge", () => {
  it("mostra icona e testo del badge", () => {
    render(<DocumentRestrictedBadge />);
    const badge = screen.getByText("Ristretto");
    expect(badge).toBeInTheDocument();
    const icon = badge.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });
});

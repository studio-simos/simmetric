// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ProfilePanel } from "@/components/settings/profile-panel";
import { setToken } from "@/lib/auth-token";

const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn() },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;
const fail = (status: number, error: string) =>
  ({ ok: false, status, statusText: "Error", json: async () => ({ error }) }) as Response;
const failEnvelope = (status: number, error: unknown) =>
  ({ ok: false, status, statusText: "Error", json: async () => ({ error }) }) as Response;

const user = {
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: "Rossi",
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [],
};

const adminUser = { ...user, permissions: ["admin:settings"] };

type Handler = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;

function setup(handler: Handler = () => undefined) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/auth-config") return ok({});
    if (url === "/api/auth/me") return ok(user);
    return ok({});
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const utils = render(<ProfilePanel />, { wrapper });
  return { ...utils, client };
}

describe("ProfilePanel", () => {
  it("mostra nome, cognome ed email dell'utente", async () => {
    setup();
    expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Anna");
    expect(screen.getByLabelText("Cognome")).toHaveProperty("value", "Rossi");
    expect(screen.getByLabelText("Email")).toHaveProperty("value", "anna@b.it");
  });

  it("non invia nulla senza modifiche", async () => {
    setup();
    const save = await screen.findByRole("button", { name: "Salva modifiche" });
    expect(save).toBeDisabled();
  });

  it("salva con PATCH e avvisa del successo", async () => {
    const { client } = setup((url, init) =>
      url === "/api/users/u1" && init.method === "PATCH"
        ? ok({ ...user, firstName: "Anna Maria" })
        : undefined,
    );
    const name = await screen.findByLabelText("Nome");
    fireEvent.change(name, { target: { value: "Anna Maria" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    const patched = client.getQueryData<{ firstName: string }>(["auth", "me"]);
    expect(patched?.firstName).toBe("Anna Maria");
  });

  it("rifiuta un nome vuoto senza chiamare il server", async () => {
    setup();
    const name = await screen.findByLabelText("Nome");
    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Il nome è obbligatorio");
    const patches = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit).method === "PATCH",
    );
    expect(patches).toHaveLength(0);
  });

  it("rifiuta un'email non valida senza chiamare il server", async () => {
    setup();
    const email = await screen.findByLabelText("Email");
    fireEvent.change(email, { target: { value: "anna@" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Inserisci un indirizzo email valido",
    );
    const patches = fetchMock.mock.calls.filter(
      ([, init]) => (init as RequestInit).method === "PATCH",
    );
    expect(patches).toHaveLength(0);
  });

  it("mostra il messaggio del server su un'email già in uso", async () => {
    setup((url, init) =>
      url === "/api/users/u1" && init.method === "PATCH"
        ? fail(409, "Username or email already in use")
        : undefined,
    );
    const email = await screen.findByLabelText("Email");
    fireEvent.change(email, { target: { value: "occupata@b.it" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Username or email already in use");
  });

  it("carica l'avatar e lo mostra", async () => {
    const { client } = setup((url, init) =>
      url === "/api/users/u1/avatar" && init.method === "POST"
        ? ok({ avatar: "/api/avatars/128/nuova.webp" })
        : undefined,
    );
    const input = await screen.findByLabelText("Carica immagine");
    const file = new File(["x"], "ritratto.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(client.getQueryData<{ avatar: string }>(["auth", "me"])?.avatar).toBe(
        "/api/avatars/128/nuova.webp",
      ),
    );
    const uploads = fetchMock.mock.calls.filter(([url]) => url === "/api/users/u1/avatar");
    expect(uploads).toHaveLength(1);
    expect((uploads[0]?.[1] as RequestInit | undefined)?.body).toBeInstanceOf(FormData);
  });

  it("non perde le modifiche non salvate quando si carica un avatar", async () => {
    const { client } = setup((url, init) =>
      url === "/api/users/u1/avatar" && init.method === "POST"
        ? ok({ avatar: "/api/avatars/128/nuova.webp" })
        : undefined,
    );
    const name = await screen.findByLabelText("Nome");
    fireEvent.change(name, { target: { value: "Anna Maria" } });
    fireEvent.change(screen.getByLabelText("Carica immagine"), {
      target: { files: [new File(["x"], "ritratto.png", { type: "image/png" })] },
    });

    await waitFor(() =>
      expect(client.getQueryData<{ avatar: string }>(["auth", "me"])?.avatar).toBe(
        "/api/avatars/128/nuova.webp",
      ),
    );
    expect(screen.getByLabelText("Nome")).toHaveProperty("value", "Anna Maria");
  });

  it("dichiara la dimensione massima dell'avatar da auth-config", async () => {
    setup((url) => (url === "/api/auth/auth-config" ? ok({ maxAvatarBytes: 524288 }) : undefined));
    const row = await screen.findByText("Dimensione massima: 512.0 KB");
    expect(row).toHaveAttribute("id", "profile-avatar-cap");
    expect(screen.getByLabelText("Carica immagine")).toHaveAttribute(
      "aria-describedby",
      "profile-avatar-cap",
    );
  });

  it("rifiuta un file oltre il cap senza inviare nulla", async () => {
    setup((url) => (url === "/api/auth/auth-config" ? ok({ maxAvatarBytes: 524288 }) : undefined));
    await screen.findByText("Dimensione massima: 512.0 KB");
    const input = screen.getByLabelText("Carica immagine");
    const file = new File(["x"], "grande.png", { type: "image/png" });
    Object.defineProperty(file, "size", { value: 614400 });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "L'immagine supera il limite di 512.0 KB",
    );
    const uploads = fetchMock.mock.calls.filter(([url]) => url === "/api/users/u1/avatar");
    expect(uploads).toHaveLength(0);
  });

  it("mostra il messaggio localizzato su un 413 usando details.maxBytes", async () => {
    setup((url, init) => {
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/users/u1/avatar" && init.method === "POST")
        return failEnvelope(413, {
          code: "file_too_large",
          message: "File too large",
          details: { maxBytes: 300000 },
        });
      return undefined;
    });
    await screen.findByText("Dimensione massima: 512.0 KB");
    fireEvent.change(screen.getByLabelText("Carica immagine"), {
      target: { files: [new File(["x"], "ritratto.png", { type: "image/png" })] },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "L'immagine supera il limite di 293.0 KB",
    );
  });

  it("senza cap disponibile invia comunque l'upload e non mostra la riga", async () => {
    setup((url, init) =>
      url === "/api/users/u1/avatar" && init.method === "POST"
        ? ok({ avatar: "/api/avatars/128/nuova.webp" })
        : undefined,
    );
    fireEvent.change(await screen.findByLabelText("Carica immagine"), {
      target: { files: [new File(["x"], "piccola.png", { type: "image/png" })] },
    });

    await waitFor(() => {
      const uploads = fetchMock.mock.calls.filter(([url]) => url === "/api/users/u1/avatar");
      expect(uploads).toHaveLength(1);
    });
    expect(screen.queryByText(/Dimensione massima/)).toBeNull();
  });

  it("rimuove l'avatar dopo conferma", async () => {
    const withAvatar = { ...user, avatar: "/api/avatars/128/vecchia.webp" };
    const { client } = setup((url, init) => {
      if (url === "/api/auth/me") return ok(withAvatar);
      if (url === "/api/users/u1/avatar" && init.method === "DELETE")
        return ok({ message: "Avatar removed" });
      return undefined;
    });
    fireEvent.click(await screen.findByRole("button", { name: "Rimuovi immagine" }));

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Rimuovi" }));

    await waitFor(() =>
      expect(client.getQueryData<{ avatar: string | null }>(["auth", "me"])?.avatar).toBeNull(),
    );
  });

  it("mostra la sezione admin del cap solo a chi ha admin:settings", async () => {
    setup((url) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      // WR-259-01: the live settings view serves the RESOLVED value (DB || ENV
      // || default), so with ENV set the field shows the effective ENV cap and
      // envOverridden is true. (An empty value WITH envOverridden is also a
      // valid payload after WR-02: the empty sentinel leaves ENV in effect.)
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "1024", readOnly: false, envOverridden: true }]);
      return undefined;
    });

    expect(await screen.findByText("Limite dell'immagine di profilo")).toBeInTheDocument();
    const field = await screen.findByLabelText("Dimensione massima (KB)");
    expect(field).toHaveProperty("value", "1024");
    expect(
      screen.getByText(
        "Questa impostazione è definita anche dalle variabili d'ambiente; una scelta salvata qui prevale.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Valore effettivo: 512.0 KB")).toBeInTheDocument();
  });

  it("non mostra la sezione admin e non legge le impostazioni per un non-admin", async () => {
    setup();
    await screen.findByLabelText("Nome");

    expect(screen.queryByText("Limite dell'immagine di profilo")).toBeNull();
    const settingsCalls = fetchMock.mock.calls.filter(([url]) => url === "/api/system/settings");
    expect(settingsCalls).toHaveLength(0);
  });

  it("invia un intero fuori intervallo e mostra la nota di clamp con l'eco", async () => {
    setup((url, init) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/system/settings/avatar-cap" && init.method === "PUT")
        return ok({ maxSizeKb: 5120, maxAvatarBytes: 5242880 });
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "", readOnly: false }]);
      return undefined;
    });

    const field = await screen.findByLabelText("Dimensione massima (KB)");
    fireEvent.change(field, { target: { value: "999999" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva limite" }));

    expect(await screen.findByText("Il valore è stato riportato a 5.0 MB.")).toBeInTheDocument();
    const puts = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/system/settings/avatar-cap" && (init as RequestInit).method === "PUT",
    );
    expect(puts).toHaveLength(1);
    expect(JSON.parse(String((puts[0]?.[1] as RequestInit | undefined)?.body))).toEqual({ maxSizeKb: 999999 });
    await waitFor(() =>
      expect(screen.getByLabelText("Dimensione massima (KB)")).toHaveProperty("value", "5120"),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Limite salvato.");
  });

  it("svuota il campo e invia null senza materializzare un default", async () => {
    setup((url, init) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/system/settings/avatar-cap" && init.method === "PUT")
        return ok({ maxSizeKb: null, maxAvatarBytes: 524288 });
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "1024", readOnly: false }]);
      return undefined;
    });

    const field = await screen.findByLabelText("Dimensione massima (KB)");
    await waitFor(() => expect(field).toHaveProperty("value", "1024"));
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva limite" }));

    await waitFor(() => {
      const puts = fetchMock.mock.calls.filter(
        ([url, init]) =>
          url === "/api/system/settings/avatar-cap" && (init as RequestInit).method === "PUT",
      );
      expect(puts).toHaveLength(1);
      expect(JSON.parse(String((puts[0]?.[1] as RequestInit | undefined)?.body))).toEqual({ maxSizeKb: null });
    });
  });

  it("non sovrascrive un edit digitato mentre il PUT è in volo (verità 14)", async () => {
    let resolvePut: (response: Response) => void = () => {};
    setup((url, init) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/system/settings/avatar-cap" && init.method === "PUT") {
        return new Promise<Response>((resolve) => {
          resolvePut = resolve;
        });
      }
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "1024", readOnly: false }]);
      return undefined;
    });

    const field = await screen.findByLabelText("Dimensione massima (KB)");
    await waitFor(() => expect(field).toHaveProperty("value", "1024"));
    fireEvent.change(field, { target: { value: "2048" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva limite" }));

    // The admin keeps typing while the submitted value is still in flight.
    fireEvent.change(field, { target: { value: "4096" } });
    // The server echoes what was actually sent (2048); the newer draft survives.
    resolvePut(ok({ maxSizeKb: 2048, maxAvatarBytes: 2048 * 1024 }));

    await waitFor(() =>
      expect(screen.getByLabelText("Dimensione massima (KB)")).toHaveProperty("value", "4096"),
    );
  });

  it("rifiuta un valore non intero senza inviare", async () => {
    setup((url) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "", readOnly: false }]);
      return undefined;
    });

    const field = await screen.findByLabelText("Dimensione massima (KB)");
    fireEvent.change(field, { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva limite" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Inserisci un numero intero di KB");
    const puts = fetchMock.mock.calls.filter(([url]) => url === "/api/system/settings/avatar-cap");
    expect(puts).toHaveLength(0);
  });

  it("mostra saveError quando l'eco non riporta la chiave scritta", async () => {
    setup((url, init) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/system/settings/avatar-cap" && init.method === "PUT") return ok({});
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "", readOnly: false }]);
      return undefined;
    });

    const field = await screen.findByLabelText("Dimensione massima (KB)");
    fireEvent.change(field, { target: { value: "512" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva limite" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossibile salvare il limite. Riprova.",
    );
  });

  it("mostra adminOnly quando il salvataggio è rifiutato dal server", async () => {
    setup((url, init) => {
      if (url === "/api/auth/me") return ok(adminUser);
      if (url === "/api/auth/auth-config") return ok({ maxAvatarBytes: 524288 });
      if (url === "/api/system/settings/avatar-cap" && init.method === "PUT")
        return fail(403, "Forbidden");
      if (url === "/api/system/settings")
        return ok([{ key: "AVATAR_MAX_SIZE_KB", value: "", readOnly: false }]);
      return undefined;
    });

    const field = await screen.findByLabelText("Dimensione massima (KB)");
    fireEvent.change(field, { target: { value: "512" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva limite" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Questa sezione è riservata agli amministratori.",
    );
  });

  it("non mostra il modulo finché l'utente non è caricato", () => {    fetchMock.mockImplementation(() => new Promise(() => {}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ProfilePanel />
      </QueryClientProvider>,
    );
    expect(screen.queryByLabelText("Nome")).toBeNull();
  });
});

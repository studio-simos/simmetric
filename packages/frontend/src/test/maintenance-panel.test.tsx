// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Link,
  RouterProvider,
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { MaintenancePanel } from "@/components/settings/maintenance-panel";
import { setToken } from "@/lib/auth-token";

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: toastError, warning: vi.fn() },
}));

const fetchMock = vi.fn();
let cleanupHistory: (() => void) | null = null;

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const ADMIN = {
  id: "a1",
  username: "admin",
  email: "a@b.it",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: ["admin:settings"],
};

const OK = {
  reindexed: 2,
  skipped: 1,
  backfilledMulti: 0,
  errors: [],
  totalDocuments: 3,
  durationSeconds: 1.5,
};

let reindexReply: { status: number; body: unknown };
let reembedReply: { status: number; body: unknown };
let holdReindex: boolean;
let releaseReindex: (() => void) | null;

function respond(permissions: string[] = ["admin:settings"]) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/auth/me")) {
      return Promise.resolve(json({ ...ADMIN, permissions }));
    }
    if (String(url).endsWith("/system/reindex-documents") && init?.method === "POST") {
      if (holdReindex) {
        return new Promise<Response>((resolve) => {
          releaseReindex = () => resolve(json(reindexReply.body, reindexReply.status));
        });
      }
      return Promise.resolve(json(reindexReply.body, reindexReply.status));
    }
    if (String(url).endsWith("/system/reembed-documents") && init?.method === "POST") {
      return Promise.resolve(json(reembedReply.body, reembedReply.status));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel(permissions?: string[], browserHistory = false) {
  respond(permissions);
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <div>
        <Link to="/uploads">Vai altrove</Link>
        <MaintenancePanel />
      </div>
    ),
  });
  const otherRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/uploads",
    component: () => <p>Altra pagina</p>,
  });
  let history = createMemoryHistory({ initialEntries: ["/"] });
  if (browserHistory) {
    window.history.replaceState(null, "", "/");
    history = createBrowserHistory();
    cleanupHistory = () => history.destroy();
  }
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, otherRoute]),
    history,
    context: { queryClient: new QueryClient() },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  reindexReply = { status: 200, body: OK };
  reembedReply = { status: 200, body: { ...OK, reindexed: 5 } };
  holdReindex = false;
  releaseReindex = null;
  toastSuccess.mockReset();
  toastError.mockReset();
});
afterEach(() => {
  cleanupHistory?.();
  cleanupHistory = null;
  vi.unstubAllGlobals();
});

it("senza permesso dichiara la sezione riservata e non chiama il server", async () => {
  renderPanel([]);
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/system/"))).toBe(false);
});

it("re-indicizza e mostra i conteggi del server", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Re-indicizzati 2 documenti."));
  expect(screen.getByText("Documenti elaborati: 2")).toBeInTheDocument();
  expect(screen.getByText("Saltati: 1")).toBeInTheDocument();
  expect(screen.getByText("Errori: 0")).toBeInTheDocument();
  expect(screen.getByText("Durata: 1.5 s")).toBeInTheDocument();
});

it("un'operazione conclusa con errori non è un successo", async () => {
  reindexReply = { status: 200, body: { ...OK, errors: ["Documento 1: rotto"] } };
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Operazione conclusa con 1 errori. Controlla i log del server.",
    ),
  );
  expect(toastSuccess).not.toHaveBeenCalled();
  expect(screen.getByText("Errori: 1")).toBeInTheDocument();
});

it("una risposta illeggibile non produce conteggi", async () => {
  reindexReply = { status: 200, body: {} };
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));

  expect(
    await screen.findByText(
      "Il server ha risposto, ma non so leggere il risultato: controlla i log prima di ripetere l'operazione.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Documenti elaborati:/)).toBeNull();
});

it("un errore del server è un messaggio, non un successo", async () => {
  reindexReply = { status: 500, body: { error: "boom" } };
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));

  // Il server ha risposto con il suo messaggio: è informazione operativa, non
  // un esito inventato.
  expect(await screen.findByText("boom")).toBeInTheDocument();
  expect(toastSuccess).not.toHaveBeenCalled();
});

it("durante un'operazione i due pulsanti sono disabilitati", async () => {
  holdReindex = true;
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));

  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Re-indicizzazione in corso…" })).toBeDisabled(),
  );
  expect(screen.getByRole("button", { name: "Re-embed di tutti i documenti" })).toBeDisabled();

  releaseReindex?.();
  await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: "Re-embed di tutti i documenti" })).toBeEnabled();
});

it("navigare durante l'operazione chiede conferma e Annulla resta sulla pagina", async () => {
  holdReindex = true;
  const router = renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));
  await screen.findByRole("button", { name: "Re-indicizzazione in corso…" });

  fireEvent.click(screen.getByRole("link", { name: "Vai altrove" }));
  expect(await screen.findByText("Operazione in corso")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Annulla" }));

  await waitFor(() => expect(screen.queryByText("Operazione in corso")).toBeNull());
  expect(router.state.location.pathname).toBe("/");

  fireEvent.click(screen.getByRole("link", { name: "Vai altrove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Esci comunque" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/uploads"));

  releaseReindex?.();
});

it("chiudere la scheda durante l'operazione chiede conferma al browser", async () => {
  holdReindex = true;
  renderPanel(undefined, true);
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));
  await screen.findByRole("button", { name: "Re-indicizzazione in corso…" });

  const blocked = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(blocked);
  expect(blocked.defaultPrevented).toBe(true);

  releaseReindex?.();
  await waitFor(() => expect(toastSuccess).toHaveBeenCalled());

  const allowed = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(allowed);
  expect(allowed.defaultPrevented).toBe(false);
});

it("il re-embed mostra i conteggi del server", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-embed di tutti i documenti" }));

  await waitFor(() =>
    expect(toastSuccess).toHaveBeenCalledWith("Re-embed di 5 documenti completato."),
  );
  expect(screen.getByText("Documenti elaborati: 5")).toBeInTheDocument();
});

it("un re-embed concluso con errori non è un successo", async () => {
  reembedReply = { status: 200, body: { ...OK, reindexed: 5, errors: ["x"] } };
  renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-embed di tutti i documenti" }));

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Operazione conclusa con 1 errori. Controlla i log del server.",
    ),
  );
  expect(toastSuccess).not.toHaveBeenCalled();
});

it("il dialog di uscita si chiude da solo quando l'operazione finisce", async () => {
  holdReindex = true;
  const router = renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));
  await screen.findByRole("button", { name: "Re-indicizzazione in corso…" });

  fireEvent.click(screen.getByRole("link", { name: "Vai altrove" }));
  expect(await screen.findByText("Operazione in corso")).toBeInTheDocument();

  releaseReindex?.();
  await waitFor(() => expect(screen.queryByText("Operazione in corso")).toBeNull());
  expect(router.state.location.pathname).toBe("/");
});

it("lo stato di attesa sopravvive al rimontaggio del pannello", async () => {
  holdReindex = true;
  const router = renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Re-indicizza tutti i documenti" }));
  await screen.findByRole("button", { name: "Re-indicizzazione in corso…" });

  fireEvent.click(screen.getByRole("link", { name: "Vai altrove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Esci comunque" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/uploads"));

  await act(async () => {
    await router.navigate({ to: "/" });
  });
  const other = await screen.findByRole("button", { name: "Re-embed di tutti i documenti" });
  expect(other).toBeDisabled();
  expect(screen.getByRole("button", { name: "Re-indicizzazione in corso…" })).toBeInTheDocument();

  releaseReindex?.();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Re-embed di tutti i documenti" })).toBeEnabled(),
  );
});

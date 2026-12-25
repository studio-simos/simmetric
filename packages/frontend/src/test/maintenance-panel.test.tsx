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

// Shrink the polling cadence/deadline so the restart state machine is driven
// with real timers in the component tests (the real defaults are 2s / 60s).
vi.mock("@/queries/use-system-env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/queries/use-system-env")>();
  return {
    ...actual,
    RESTART_POLL_INTERVAL_MS: 10,
    RESTART_POLL_TIMEOUT_MS: 400,
  };
});

const fetchMock = vi.fn();
let cleanupHistory: (() => void) | null = null;

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Reply {
  status: number;
  body: unknown;
}

const HOST_NATIVE_ENV = {
  deployment: { mode: "host-native", supervision: { supervised: true, restart: "available" } },
  editor: { writable: true, fileName: ".env" },
  entries: [],
};

type InitializedReply = { kind: "ok"; status: number; body: unknown } | { kind: "reject" };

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
let systemEnvReply: Reply;
let holdSystemEnv: boolean;
let systemEnvDeferred: { resolve: () => void } | null;
let restartReply: Reply;
let holdRestart: boolean;
let releaseRestart: (() => void) | null;
let restartTransportFailure: boolean;
let oldIdentityReply: InitializedReply;
let initializedReply: InitializedReply;
let initializedReplyQueue: InitializedReply[];
let initializedFailuresBeforeReply: number;
let holdInitialized: boolean;
let initializedDeferred: { resolve: () => void } | null;
let restartPostSeen: boolean;

function respond(permissions: string[] = ["admin:settings"]) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).endsWith("/auth/me")) {
      return Promise.resolve(json({ ...ADMIN, permissions }));
    }
    if (String(url).endsWith("/system/env") && (init?.method ?? "GET") === "GET") {
      if (holdSystemEnv) {
        return new Promise<Response>((resolve) => {
          systemEnvDeferred = {
            resolve: () => resolve(json(systemEnvReply.body, systemEnvReply.status)),
          };
        });
      }
      return Promise.resolve(json(systemEnvReply.body, systemEnvReply.status));
    }
    if (String(url).endsWith("/system/restart") && init?.method === "POST") {
      restartPostSeen = true;
      if (restartTransportFailure) return Promise.reject(new TypeError("network down"));
      if (holdRestart) {
        return new Promise<Response>((resolve) => {
          releaseRestart = () => resolve(json(restartReply.body, restartReply.status));
        });
      }
      return Promise.resolve(json(restartReply.body, restartReply.status));
    }
    if (String(url).endsWith("/system/is-initialized")) {
      // Pre-POST read: the dialog-open identity capture (WR-01).
      if (!restartPostSeen) {
        if (oldIdentityReply.kind === "reject") {
          return Promise.reject(new TypeError("network down"));
        }
        return Promise.resolve(json(oldIdentityReply.body, oldIdentityReply.status));
      }
      if (holdInitialized && restartPostSeen) {
        return new Promise<Response>((resolve) => {
          initializedDeferred = {
            resolve: () => {
              if (initializedReply.kind === "reject") {
                resolve(json({}, 503));
              } else {
                resolve(json(initializedReply.body, initializedReply.status));
              }
            },
          };
        });
      }
      if (initializedFailuresBeforeReply > 0) {
        initializedFailuresBeforeReply -= 1;
        return Promise.reject(new TypeError("network down"));
      }
      const reply =
        initializedReplyQueue.length > 0 ? initializedReplyQueue.shift()! : initializedReply;
      if (reply.kind === "reject") {
        return Promise.reject(new TypeError("network down"));
      }
      return Promise.resolve(json(reply.body, reply.status));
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

/** Count post-restart `/system/is-initialized` polls (excluding dialog-open capture). */
function initializedCallsAfterRestart(): number {
  const urls = fetchMock.mock.calls.map(([url]) => String(url));
  const restartIndex = urls.findIndex((url) => url.endsWith("/system/restart"));
  if (restartIndex === -1) return 0;
  return urls
    .slice(restartIndex + 1)
    .filter((url) => url.endsWith("/system/is-initialized")).length;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  reindexReply = { status: 200, body: OK };
  reembedReply = { status: 200, body: { ...OK, reindexed: 5 } };
  holdReindex = false;
  releaseReindex = null;
  systemEnvReply = { status: 200, body: HOST_NATIVE_ENV };
  holdSystemEnv = false;
  systemEnvDeferred = null;
  restartReply = {
    status: 202,
    body: {
      restarting: true,
      bootId: "boot-before",
      startedAt: 1000,
      requestedAt: 2000,
    },
  };
  holdRestart = false;
  releaseRestart = null;
  restartTransportFailure = false;
  oldIdentityReply = {
    kind: "ok",
    status: 200,
    body: {
      initialized: true,
      setupWizardMode: "completed",
      bootId: "boot-before",
      startedAt: 1000,
    },
  };
  initializedReply = {
    kind: "ok",
    status: 200,
    body: {
      initialized: true,
      setupWizardMode: "completed",
      bootId: "boot-after",
      startedAt: 5000,
    },
  };
  initializedReplyQueue = [];
  initializedFailuresBeforeReply = 0;
  holdInitialized = false;
  initializedDeferred = null;
  restartPostSeen = false;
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

describe("blocco di riavvio nella sezione manutenzione", () => {
  it("admin host-native supervisionato: badge, avviso, conferma, POST e polling fino a backOnline", async () => {
    holdInitialized = true;
    renderPanel();

    expect(await screen.findByText("Host-native")).toBeInTheDocument();
    expect(
      screen.getByText("Un supervisore (systemd o supervisord) riavvia il processo dopo l'arresto."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    expect(await screen.findByText("Riavviare l'applicazione?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riavvia ora" }));

    // Post-202 persistent restarting state (role=status).
    const restarting = await screen.findByText("Riavvio in corso…");
    expect(restarting).toHaveAttribute("role", "status");

    const restartCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith("/system/restart") && init?.method === "POST",
    );
    expect(restartCalls).toHaveLength(1);

    await waitFor(() => expect(initializedDeferred).not.toBeNull());
    expect(initializedCallsAfterRestart()).toBeGreaterThanOrEqual(1);

    initializedDeferred?.resolve();

    const online = await screen.findByText(
      "Il server è di nuovo online. Ricarica la pagina per continuare.",
    );
    expect(online.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Ricarica la pagina" })).toBeInTheDocument();
  });

  it("docker mostra l'avviso specifico del container", async () => {
    systemEnvReply = {
      status: 200,
      body: {
        deployment: { mode: "docker", supervision: { supervised: null, restart: "available" } },
        editor: { writable: false, reason: "container_deployment" },
        entries: [],
      },
    };
    renderPanel();

    expect(await screen.findByText("Docker")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Riavvia solo il processo o container API secondo la policy di orchestrazione; gli altri servizi mantengono l'ambiente precedente.",
      ),
    ).toBeInTheDocument();
  });

  it("coolify mostra l'avviso specifico della piattaforma", async () => {
    systemEnvReply = {
      status: 200,
      body: {
        deployment: { mode: "coolify", supervision: { supervised: true, restart: "available" } },
        editor: { writable: false, reason: "coolify_deployment" },
        entries: [],
      },
    };
    renderPanel();

    expect(await screen.findByText("Coolify")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Coolify riavvia solo il servizio API; gli altri servizi mantengono l'ambiente precedente.",
      ),
    ).toBeInTheDocument();
  });

  it("desktop: pulsante disabilitato, avviso dedicato e nessun POST", async () => {
    systemEnvReply = {
      status: 200,
      body: {
        deployment: { mode: "desktop", supervision: { supervised: false, restart: "disabled" } },
        editor: { writable: false, reason: "desktop_packaged" },
        entries: [],
      },
    };
    renderPanel();

    expect(await screen.findByText("App desktop")).toBeInTheDocument();
    expect(
      screen.getByText("L'app desktop non può riavviare un sidecar arrestato: chiudi e riapri l'app."),
    ).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Riavvia applicazione" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByText("Riavviare l'applicazione?")).toBeNull();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/system/restart") && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("deployment illeggibile: fail closed senza crash e azione disabilitata", async () => {
    systemEnvReply = { status: 200, body: {} };
    renderPanel();

    expect(await screen.findByText(/Il riavvio non è disponibile/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Il server non ha potuto comunicare il tipo di deployment",
    );
    const button = screen.getByRole("button", { name: "Riavvia applicazione" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByText("Riavviare l'applicazione?")).toBeNull();
  });

  it("durante il caricamento non mostra l'avviso distruttivo di deployment illeggibile (WR-06)", async () => {
    holdSystemEnv = true;
    renderPanel();

    await screen.findByText("Riavvia applicazione", { selector: "p" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Il riavvio non è disponibile/)).toBeNull();
    expect(screen.getByRole("button", { name: "Riavvia applicazione" })).toBeDisabled();

    await waitFor(() => expect(systemEnvDeferred).not.toBeNull());
    systemEnvDeferred?.resolve();

    expect(await screen.findByText("Host-native")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("403 mappa restartForbidden senza mostrare il testo del server", async () => {
    restartReply = {
      status: 403,
      body: { error: { code: "forbidden", message: "SECRET SERVER PROSE" } },
    };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    expect(
      await screen.findByText("Non hai il permesso di riavviare l'applicazione."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/SECRET SERVER PROSE/)).toBeNull();
  });

  it("dopo un errore il pulsante permette di ritentare (WR-05)", async () => {
    restartReply = {
      status: 500,
      body: { error: { code: "boom", message: "SECRET SERVER PROSE" } },
    };
    renderPanel();

    await screen.findByText("Host-native");
    const button = screen.getByRole("button", { name: "Riavvia applicazione" });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    expect(
      await screen.findByText("La richiesta di riavvio non è riuscita."),
    ).toBeInTheDocument();
    expect(button).toBeEnabled();

    fireEvent.click(button);
    expect(await screen.findByText("Riavviare l'applicazione?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByText("Riavviare l'applicazione?")).toBeNull());
  });

  it("timeout del polling: avviso onesto di riavvio manuale", async () => {
    initializedReply = { kind: "reject" };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    const timeoutMessage = await screen.findByText(
      "Il server non è tornato entro il tempo previsto. Se resta fermo, riavvialo manualmente.",
      {},
      { timeout: 3000 },
    );
    expect(timeoutMessage).toHaveAttribute("role", "alert");
  });

  it("un 200 dal vecchio processo (stesso bootId, startedAt precedente) non dichiara backOnline", async () => {
    initializedReply = {
      kind: "ok",
      status: 200,
      body: {
        initialized: true,
        setupWizardMode: "completed",
        bootId: "boot-before",
        startedAt: 1000,
      },
    };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    await screen.findByText("Riavvio in corso…");
    const timeoutMessage = await screen.findByText(
      "Il server non è tornato entro il tempo previsto. Se resta fermo, riavvialo manualmente.",
      {},
      { timeout: 3000 },
    );
    expect(timeoutMessage).toHaveAttribute("role", "alert");
    expect(
      screen.queryByText("Il server è di nuovo online. Ricarica la pagina per continuare."),
    ).toBeNull();
    expect(initializedCallsAfterRestart()).toBeGreaterThanOrEqual(2);
  });

  it("senza marker nella risposta non dichiara backOnline (nessuna prova di nuovo processo)", async () => {
    initializedReply = {
      kind: "ok",
      status: 200,
      body: { initialized: true, setupWizardMode: "completed" },
    };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    await screen.findByText("Riavvio in corso…");
    const timeoutMessage = await screen.findByText(
      "Il server non è tornato entro il tempo previsto. Se resta fermo, riavvialo manualmente.",
      {},
      { timeout: 3000 },
    );
    expect(timeoutMessage).toHaveAttribute("role", "alert");
    expect(
      screen.queryByText("Il server è di nuovo online. Ricarica la pagina per continuare."),
    ).toBeNull();
  });

  it("un nuovo processo con startedAt > requestedAt conferma anche senza bootId (fast restart, WR-01)", async () => {
    initializedReply = {
      kind: "ok",
      status: 200,
      body: { initialized: true, setupWizardMode: "completed", startedAt: 5000 },
    };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    expect(
      await screen.findByText(
        "Il server è di nuovo online. Ricarica la pagina per continuare.",
      ),
    ).toBeInTheDocument();
  });

  it("un 200 dal vecchio processo dopo un fallimento transitorio non dichiara backOnline (WR-01)", async () => {
    initializedFailuresBeforeReply = 1;
    initializedReply = {
      kind: "ok",
      status: 200,
      body: {
        initialized: true,
        setupWizardMode: "completed",
        bootId: "boot-before",
        startedAt: 1000,
      },
    };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    await screen.findByText("Riavvio in corso…");
    const timeoutMessage = await screen.findByText(
      "Il server non è tornato entro il tempo previsto. Se resta fermo, riavvialo manualmente.",
      {},
      { timeout: 3000 },
    );
    expect(timeoutMessage).toHaveAttribute("role", "alert");
    expect(
      screen.queryByText("Il server è di nuovo online. Ricarica la pagina per continuare."),
    ).toBeNull();
  });

  it("multi-replica: una replica non riavviata con bootId diverso ma startedAt precedente non conferma (WR-01)", async () => {
    initializedReplyQueue = [
      {
        kind: "ok",
        status: 200,
        body: {
          initialized: true,
          setupWizardMode: "completed",
          bootId: "replica-other",
          startedAt: 1500,
        },
      },
      {
        kind: "ok",
        status: 200,
        body: {
          initialized: true,
          setupWizardMode: "completed",
          bootId: "boot-after",
          startedAt: 5000,
        },
      },
    ];
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    expect(
      await screen.findByText(
        "Il server è di nuovo online. Ricarica la pagina per continuare.",
      ),
    ).toBeInTheDocument();
    expect(initializedCallsAfterRestart()).toBeGreaterThanOrEqual(2);
  });

  it("legacy fallback: senza timestamp nel 202 accetta un bootId diverso (WR-01)", async () => {
    restartReply = { status: 202, body: { restarting: true, bootId: "boot-before" } };
    initializedReply = {
      kind: "ok",
      status: 200,
      body: { initialized: true, setupWizardMode: "completed", bootId: "boot-after" },
    };
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    expect(
      await screen.findByText(
        "Il server è di nuovo online. Ricarica la pagina per continuare.",
      ),
    ).toBeInTheDocument();
  });

  it("un doppio clic su Riavvia ora invia una sola POST /system/restart (CR-01)", async () => {
    holdRestart = true;
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    const confirm = await screen.findByRole("button", { name: "Riavvia ora" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(releaseRestart).not.toBeNull());
    releaseRestart?.();
    await screen.findByText("Riavvio in corso…");

    const restartCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith("/system/restart") && init?.method === "POST",
    );
    expect(restartCalls).toHaveLength(1);
  });

  it("Annulla ed Esc durante la richiesta in corso non chiudono il dialog né annullano il riavvio (CR-01)", async () => {
    holdRestart = true;
    renderPanel();

    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    fireEvent.click(await screen.findByRole("button", { name: "Riavvia ora" }));

    await waitFor(() => expect(releaseRestart).not.toBeNull());
    const cancel = screen.getByRole("button", { name: "Annulla" });
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByText("Riavviare l'applicazione?")).toBeInTheDocument();

    releaseRestart?.();
    await screen.findByText("Riavvio in corso…");
    const restartCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).endsWith("/system/restart") && init?.method === "POST",
    );
    expect(restartCalls).toHaveLength(1);
  });

  it("cattura l'identità del vecchio processo all'apertura del dialog, prima della POST (WR-01)", async () => {
    renderPanel();

    await screen.findByText("Host-native");
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/system/is-initialized")),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    await screen.findByText("Riavviare l'applicazione?");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/system/is-initialized")),
      ).toBe(true),
    );
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url).endsWith("/system/restart") && init?.method === "POST",
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Riavvia ora" }));
    await screen.findByText("Riavvio in corso…");
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    const restartIndex = urls.findIndex((url) => url.endsWith("/system/restart"));
    const captureIndex = urls.findIndex((url) => url.endsWith("/system/is-initialized"));
    expect(restartIndex).toBeGreaterThan(-1);
    expect(captureIndex).toBeGreaterThan(-1);
    expect(captureIndex).toBeLessThan(restartIndex);
  });

  async function openRestartDialogCaptured(): Promise<void> {
    await screen.findByText("Host-native");
    fireEvent.click(screen.getByRole("button", { name: "Riavvia applicazione" }));
    await screen.findByText("Riavviare l'applicazione?");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/system/is-initialized")),
      ).toBe(true),
    );
    // Let the best-effort capture promise settle before confirming.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("fallimento di trasporto della POST: il fallback catturato conferma il nuovo processo (WR-01)", async () => {
    restartTransportFailure = true;
    renderPanel();

    await openRestartDialogCaptured();
    fireEvent.click(screen.getByRole("button", { name: "Riavvia ora" }));

    expect(await screen.findByText("Riavvio in corso…")).toBeInTheDocument();
    expect(
      await screen.findByText("Il server è di nuovo online. Ricarica la pagina per continuare."),
    ).toBeInTheDocument();
    expect(screen.queryByText("La richiesta di riavvio non è riuscita.")).toBeNull();
  });

  it("proxy 504 durante il teardown: polling con il fallback catturato fino a backOnline (WR-01)", async () => {
    restartReply = { status: 504, body: { error: "gateway timeout" } };
    renderPanel();

    await openRestartDialogCaptured();
    fireEvent.click(screen.getByRole("button", { name: "Riavvia ora" }));

    expect(await screen.findByText("Riavvio in corso…")).toBeInTheDocument();
    expect(
      await screen.findByText("Il server è di nuovo online. Ricarica la pagina per continuare."),
    ).toBeInTheDocument();
    expect(screen.queryByText("La richiesta di riavvio non è riuscita.")).toBeNull();
  });

  it("202 senza identità: il fallback catturato riconosce il nuovo processo (WR-01)", async () => {
    restartReply = { status: 202, body: { restarting: true } };
    renderPanel();

    await openRestartDialogCaptured();
    fireEvent.click(screen.getByRole("button", { name: "Riavvia ora" }));

    expect(await screen.findByText("Riavvio in corso…")).toBeInTheDocument();
    expect(
      await screen.findByText("Il server è di nuovo online. Ricarica la pagina per continuare."),
    ).toBeInTheDocument();
  });

  it("blocco e avviso del riavvio non traboccano a 320px", async () => {
    renderPanel();

    await screen.findByText("Host-native");
    const title = screen.getByText("Riavvia applicazione", { selector: "p" });
    const section = title.closest("section");
    expect(section).not.toBeNull();
    expect(section).toHaveClass("min-w-0");

    const warning = screen.getByText(
      "Un supervisore (systemd o supervisord) riavvia il processo dopo l'arresto.",
    );
    expect(warning).toHaveClass("min-w-0");
    expect(warning).toHaveClass("break-words");

    const description = screen.getByText(/Arresta in modo controllato il processo API e attende il ritorno del server/);
    expect(description).toHaveClass("min-w-0");
    expect(description).toHaveClass("break-words");
  });
});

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
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { Route as McpConnectionsFileRoute } from "@/routes/mcp-connections";
import { routeTree } from "@/routeTree.gen";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastWarning = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: (message: string) => toastError(message),
    warning: (message: string) => toastWarning(message),
  },
}));

const { listOptionsSpy } = vi.hoisted(() => ({ listOptionsSpy: vi.fn() }));
vi.mock("@/queries/use-mcp-connections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/queries/use-mcp-connections")>();
  return {
    ...actual,
    useMcpConnectionList: (
      enabled: boolean,
      options?: Parameters<typeof actual.useMcpConnectionList>[1],
    ) => {
      listOptionsSpy(enabled, options);
      return actual.useMcpConnectionList(enabled, options);
    },
  };
});

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  toastWarning.mockReset();
  listOptionsSpy.mockReset();
  setToken("jwt");
});
afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type TauriInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

function installTauri(invoke: TauriInvoke) {
  const mock = vi.fn<TauriInvoke>(invoke);
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke: mock,
  };
  return mock;
}

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const me = (permissions: string[]) => ({
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions,
});

interface ConnectionFixture {
  id: string;
  name: string;
  url: string;
  transportType: string;
  enabled: boolean;
  projectId: string | null;
  workspaceId: string | null;
  liveStatus: string;
  toolCount: number;
  lastError: string | null;
  lastErrorCode?: string | null;
  lastErrorAt?: string | null;
  headers: Record<string, string>;
  authType: string;
  oauthProvider: string | null;
  oauthStatus: string;
  oauthErrorSummary: string | null;
  tokenExpiresAt: string | null;
  oauthScopes: string[];
  updatedAt: string | null;
  oauthClientId?: string | null;
  clientConfigured?: boolean;
  hasOAuthClientSecret?: boolean;
  credentialsEncrypted?: string;
  oauthError?: string;
}

function defaultConnections(): ConnectionFixture[] {
  return [
    {
      id: "c1",
      name: "Documenti",
      url: "https://mcp.example/sse",
      transportType: "sse",
      enabled: true,
      projectId: "p1",
      workspaceId: null,
      liveStatus: "connected",
      toolCount: 7,
      lastError: null,
      headers: {},
      authType: "static",
      oauthProvider: null,
      oauthStatus: "none",
      oauthErrorSummary: null,
      tokenExpiresAt: null,
      oauthScopes: [],
      updatedAt: "2026-12-15T12:00:00.000Z",
    },
    {
      id: "c2",
      name: "Wiki",
      url: "https://wiki.example/mcp",
      transportType: "streamable-http",
      enabled: false,
      projectId: null,
      workspaceId: "w1",
      liveStatus: "disconnected",
      toolCount: 0,
      lastError: "Connection refused",
      headers: {},
      authType: "none",
      oauthProvider: null,
      oauthStatus: "none",
      oauthErrorSummary: null,
      tokenExpiresAt: null,
      oauthScopes: [],
      updatedAt: "2026-12-15T12:00:00.000Z",
    },
  ];
}

function oauthRow(
  overrides: Partial<ConnectionFixture> & { id: string; name: string },
): ConnectionFixture {
  return {
    ...defaultConnections()[1]!,
    url: "https://oauth.example/mcp",
    enabled: true,
    projectId: "p1",
    workspaceId: null,
    liveStatus: "disconnected",
    toolCount: 0,
    lastError: null,
    headers: {},
    authType: "oauth",
    oauthProvider: "google",
    oauthStatus: "none",
    oauthErrorSummary: null,
    tokenExpiresAt: null,
    oauthScopes: [],
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

const defaultProviders = [
  { id: "google", configured: true },
  { id: "microsoft", configured: true },
  { id: "slack", configured: true },
];

let connections: ConnectionFixture[] = defaultConnections();
const projects = [{ id: "p1", name: "Progetto A" }];
const workspaces = [{ id: "w1", name: "Workspace B", projectId: "p1" }];

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function wrapperClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/**
 * Mounts the page on real routes so the row and header links resolve like they
 * do in the app and `navigate` has a history to move.
 */
function renderPage(initialEntries: string[] = ["/mcp-connections"]) {
  const client = wrapperClient();
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const mcpConnectionsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/mcp-connections",
    validateSearch: McpConnectionsFileRoute.options.validateSearch!,
    component: McpConnectionsFileRoute.options.component!,
  });
  const routes = [
    { path: "/mcp-connections/new", element: <p>nuova connessione</p> },
    {
      path: "/mcp-connections/$connectionId/edit",
      element: <p>modifica connessione</p>,
    },
  ].map((route) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: route.path,
      component: () => route.element,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([mcpConnectionsRoute as never, ...routes]),
    history: createMemoryHistory({ initialEntries }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function setup(
  handler: Handler = () => undefined,
  permissions = ["admin:settings", "mcp:oauth:manage"],
  initialEntries?: string[],
) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(me(permissions));
    if (url === "/api/mcp-connections/statuses") return ok(connections);
    if (url === "/api/mcp-connections/oauth/providers") {
      return ok({ providers: defaultProviders, scopeOptions: {} });
    }
    if (url === "/api/projects") return ok(projects);
    if (url === "/api/workspaces") return ok(workspaces);
    return ok({});
  });
  return renderPage(initialEntries);
}

async function card(name: string): Promise<HTMLElement> {
  const node = await screen.findByText(name);
  const item = node.closest("li");
  if (!item) throw new Error(`no card for ${name}`);
  return item;
}

/** The redirect runs in the route loader, before any component is rendered. */
async function loadAt(path: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient: new QueryClient(), i18nLanguage: "it" },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router;
}

describe("McpConnectionsPage", () => {
  beforeEach(() => {
    connections = defaultConnections();
  });

  it("lists connections and links to the form pages", async () => {
    const router = setup();
    const documenti = await card("Documenti");

    expect(within(documenti).getByRole("link", { name: "Modifica Documenti" })).toHaveAttribute(
      "href",
      "/mcp-connections/c1/edit",
    );
    expect(screen.getByRole("link", { name: "Nuova connessione" })).toHaveAttribute(
      "href",
      "/mcp-connections/new",
    );

    fireEvent.click(within(documenti).getByRole("link", { name: "Modifica Documenti" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/mcp-connections/c1/edit"));
  });

  it("redirects the old settings URL", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const router = await loadAt("/settings/connessioni-mcp");

    expect(router.state.location.pathname).toBe("/mcp-connections");
  });

  it("spiega che la sezione è riservata senza admin:settings e non legge nulla", async () => {
    setup(undefined, ["chat:read"]);
    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).not.toContain("/api/mcp-connections/statuses");
    // The destination lists are admin data too: nothing else may be fetched.
    expect(urls).not.toContain("/api/projects");
    expect(urls).not.toContain("/api/workspaces");
  });

  it("distingue un profilo illeggibile da un permesso mancante", async () => {
    setup((url) =>
      url === "/api/auth/me"
        ? Promise.resolve({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );
    expect(
      await screen.findByText(/Non è stato possibile leggere il tuo profilo/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/riservata agli amministratori/i)).toBeNull();
  });

  it("mostra le connessioni con stato, trasporto, destinazione e strumenti", async () => {
    setup();
    const documenti = await card("Documenti");
    expect(within(documenti).getByText(/Collegata/)).toBeInTheDocument();
    expect(within(documenti).getByText(/Progetto A/)).toBeInTheDocument();
    expect(within(documenti).getByText(/7 strumenti/)).toBeInTheDocument();
    expect(within(documenti).getByText(/SSE/)).toBeInTheDocument();
  });

  it("dice quando non ci sono connessioni", async () => {
    connections = [];
    setup();
    expect(await screen.findByText(/Nessuna connessione/)).toBeInTheDocument();
  });

  it("distingue una risposta illeggibile da una lista vuota", async () => {
    setup((url) => (url === "/api/mcp-connections/statuses" ? Promise.resolve(ok({})) : undefined));

    expect(await screen.findByText(/non so quali connessioni esistono/)).toBeInTheDocument();
    expect(screen.queryByText(/Nessuna connessione/)).toBeNull();
  });

  it("mostra l'errore della lista con la possibilità di riprovare", async () => {
    let attempts = 0;
    setup((url) => {
      if (url !== "/api/mcp-connections/statuses") return undefined;
      attempts += 1;
      if (attempts === 1)
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      return Promise.resolve(ok(connections));
    });

    expect(
      await screen.findByText(/Non è stato possibile leggere le connessioni/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("Documenti")).toBeInTheDocument();
  });

  it("attiva e disattiva una connessione", async () => {
    setup((url, init) => {
      if (url === "/api/mcp-connections/c1/toggle" && init.method === "POST") {
        connections = connections.map((row) =>
          row.id === "c1" ? { ...row, enabled: false, liveStatus: "disconnected" } : row,
        );
        return Promise.resolve(ok({ id: "c1", enabled: false }));
      }
      return undefined;
    });
    const documenti = await card("Documenti");
    fireEvent.click(within(documenti).getByLabelText("Documenti"));

    await waitFor(() =>
      expect(
        JSON.parse(
          String(fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/toggle"))?.[1].body),
        ),
      ).toEqual({
        enabled: false,
      }),
    );
  });

  it("prova una connessione e riporta il numero di strumenti", async () => {
    setup((url) =>
      url === "/api/mcp-connections/c1/test"
        ? Promise.resolve(ok({ success: true, toolCount: 4 }))
        : undefined,
    );
    const documenti = await card("Documenti");
    fireEvent.click(within(documenti).getByRole("button", { name: "Prova Documenti" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(String(toastSuccess.mock.calls[0]?.[0])).toMatch(/4/);
  });

  it("riporta l'errore della prova con l'hint localizzato e mai il messaggio grezzo", async () => {
    setup((url) =>
      url === "/api/mcp-connections/c1/test"
        ? Promise.resolve(
            ok({
              success: false,
              error: "RAW-SERVER-MESSAGE",
              code: "timeout",
              hintKey: "ignored",
            }),
          )
        : undefined,
    );
    const documenti = await card("Documenti");
    fireEvent.click(within(documenti).getByRole("button", { name: "Prova Documenti" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Connessione scaduta per timeout. Controlla la rete o lo stato del server.",
      ),
    );
    expect(toastError).not.toHaveBeenCalledWith("RAW-SERVER-MESSAGE");
  });

  it("in caso di prova fallita senza codice mostra il fallback localizzato", async () => {
    setup((url) =>
      url === "/api/mcp-connections/c1/test"
        ? Promise.resolve(ok({ success: false, error: "RAW-SERVER-MESSAGE" }))
        : undefined,
    );
    const documenti = await card("Documenti");
    fireEvent.click(within(documenti).getByRole("button", { name: "Prova Documenti" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Connessione non riuscita"),
    );
    expect(toastError).not.toHaveBeenCalledWith("RAW-SERVER-MESSAGE");
  });

  it("una prova riuscita con 0 strumenti mostra l'avviso empty_tools", async () => {
    setup((url) =>
      url === "/api/mcp-connections/c1/test"
        ? Promise.resolve(ok({ success: true, toolCount: 0, code: "empty_tools" }))
        : undefined,
    );
    const documenti = await card("Documenti");
    fireEvent.click(within(documenti).getByRole("button", { name: "Prova Documenti" }));

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(
        "Il server si è connesso ma non espone alcuno strumento.",
      ),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("una prova riuscita con code empty_tools e toolCount null mostra l'avviso", async () => {
    setup((url) =>
      url === "/api/mcp-connections/c1/test"
        ? Promise.resolve(ok({ success: true, toolCount: null, code: "empty_tools" }))
        : undefined,
    );
    const documenti = await card("Documenti");
    fireEvent.click(within(documenti).getByRole("button", { name: "Prova Documenti" }));

    await waitFor(() => expect(toastWarning).toHaveBeenCalledTimes(1));
  });

  it("elimina una connessione dopo conferma", async () => {
    setup((url, init) => {
      if (url === "/api/mcp-connections/c2" && init.method === "DELETE") {
        connections = connections.filter((row) => row.id !== "c2");
        return Promise.resolve(ok({ message: "deleted" }));
      }
      return undefined;
    });
    const wiki = await card("Wiki");
    fireEvent.click(within(wiki).getByRole("button", { name: "Elimina Wiki" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/strumenti/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Elimina" }));

    await waitFor(() => expect(screen.queryByText("Wiki")).toBeNull());
  });

  it("consuma oauth=authorized: toast localizzato, refresh degli status e URL ripulito", async () => {
    const router = setup(undefined, undefined, ["/mcp-connections?oauth=authorized"]);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(String(toastSuccess.mock.calls[0]?.[0])).toMatch(/autorizzata/i);
    expect(toastError).not.toHaveBeenCalled();

    await waitFor(() =>
      expect((router.state.location.search as Record<string, unknown>)["oauth"]).toBeUndefined(),
    );
    expect(router.state.location.search).not.toHaveProperty("oauth");

    await waitFor(() => {
      const statusCalls = fetchMock.mock.calls.filter(
        (call) => String(call[0]) === "/api/mcp-connections/statuses",
      );
      expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("mappa un valore oauth sconosciuto sull'errore e rimuove il parametro", async () => {
    const router = setup(undefined, undefined, ["/mcp-connections?oauth=boh"]);

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(String(toastError.mock.calls[0]?.[0])).toMatch(/non riuscita/i);
    expect(toastSuccess).not.toHaveBeenCalled();

    await waitFor(() =>
      expect((router.state.location.search as Record<string, unknown>)["oauth"]).toBeUndefined(),
    );
    expect(router.state.location.search).not.toHaveProperty("oauth");
  });

  it("mostra il badge OAuth per ogni stato e lascia il liveStatus alle righe non OAuth", async () => {
    connections = [
      ...defaultConnections(),
      oauthRow({ id: "c-none", name: "OAuth None", oauthStatus: "none" }),
      oauthRow({ id: "c-pending", name: "OAuth Pending", oauthStatus: "pending" }),
      oauthRow({ id: "c-authorized", name: "OAuth Authorized", oauthStatus: "authorized" }),
      oauthRow({ id: "c-expiring", name: "OAuth Expiring", oauthStatus: "expiring" }),
      oauthRow({
        id: "c-error",
        name: "OAuth Error",
        oauthStatus: "error",
        oauthErrorSummary: "Access denied",
      }),
    ];
    setup();

    expect(within(await card("OAuth None")).getByText("Da connettere")).toBeInTheDocument();
    expect(within(await card("OAuth Pending")).getByText("In attesa")).toBeInTheDocument();
    expect(within(await card("OAuth Authorized")).getByText("Connesso")).toBeInTheDocument();
    expect(within(await card("OAuth Expiring")).getByText("Da rinnovare")).toBeInTheDocument();
    const errorRow = await card("OAuth Error");
    expect(within(errorRow).getByText("Errore")).toBeInTheDocument();
    expect(within(errorRow).getByText("Access denied")).toBeInTheDocument();
    expect(within(await card("Documenti")).getByText("Collegata")).toBeInTheDocument();
  });

  it("Connect avvia oauth/start, naviga verso authorizeUrl e rilegge gli status", async () => {
    connections = [oauthRow({ id: "c-connect", name: "OAuth Connect", oauthStatus: "none" })];
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    setup((url, init) => {
      if (url === "/api/mcp-connections/c-connect/oauth/start" && init.method === "POST") {
        return Promise.resolve(
          ok({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc" }),
        );
      }
      return undefined;
    });

    const row = await card("OAuth Connect");
    fireEvent.click(within(row).getByRole("button", { name: "Connetti" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (call) => String(call[0]) === "/api/mcp-connections/c-connect/oauth/start",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=abc"),
    );
    await waitFor(() => {
      const statusCalls = fetchMock.mock.calls.filter(
        (call) => String(call[0]) === "/api/mcp-connections/statuses",
      );
      expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("disabilita Connect con una spiegazione quando il provider non è configurato", async () => {
    connections = [oauthRow({ id: "c-unconfigured", name: "OAuth Unconfigured" })];
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(ok({ providers: [{ id: "google", configured: false }], scopeOptions: {} }))
        : undefined,
    );

    const row = await card("OAuth Unconfigured");
    expect(within(row).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(within(row).getByText(/non è configurato/)).toBeInTheDocument();
  });

  it("su desktop Connect apre il browser di sistema e non naviga nella webview", async () => {
    connections = [oauthRow({ id: "c-desktop", name: "OAuth Desktop", oauthStatus: "none" })];
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const invoke = installTauri(async (command) =>
      command === "oauth_loopback_ready" ? true : undefined,
    );
    setup((url, init) => {
      if (url === "/api/mcp-connections/oauth/providers") {
        return Promise.resolve(
          ok({
            providers: defaultProviders,
            scopeOptions: {},
            desktop: { redirectUriConfigured: true },
          }),
        );
      }
      if (url === "/api/mcp-connections/c-desktop/oauth/start" && init.method === "POST") {
        return Promise.resolve(ok({ authorizeUrl: "https://accounts.google.com/auth?desktop=1" }));
      }
      return undefined;
    });

    const row = await card("OAuth Desktop");
    const connect = within(row).getByRole("button", { name: "Connetti" });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("open_system_browser", {
        url: "https://accounts.google.com/auth?desktop=1",
      }),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("su desktop segnala l'errore se il browser di sistema non si apre", async () => {
    connections = [oauthRow({ id: "c-browser-fail", name: "OAuth Browser Fail" })];
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const invoke = installTauri(async (command) => {
      if (command === "oauth_loopback_ready") return true;
      throw new Error("xdg-open failed");
    });
    setup((url, init) => {
      if (url === "/api/mcp-connections/oauth/providers") {
        return Promise.resolve(
          ok({
            providers: defaultProviders,
            scopeOptions: {},
            desktop: { redirectUriConfigured: true },
          }),
        );
      }
      if (url === "/api/mcp-connections/c-browser-fail/oauth/start" && init.method === "POST") {
        return Promise.resolve(ok({ authorizeUrl: "https://accounts.google.com/auth?fail=1" }));
      }
      return undefined;
    });

    const row = await card("OAuth Browser Fail");
    const connect = within(row).getByRole("button", { name: "Connetti" });
    await waitFor(() => expect(connect).toBeEnabled());
    fireEvent.click(connect);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("open_system_browser", {
        url: "https://accounts.google.com/auth?fail=1",
      }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Non è stato possibile aprire il browser di sistema per l'autorizzazione OAuth.",
      ),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("su desktop senza loopback pronto disabilita le azioni OAuth e spiega il fallback web", async () => {
    connections = [
      oauthRow({ id: "c-d-none", name: "Desktop None", oauthStatus: "none" }),
      oauthRow({ id: "c-d-auth", name: "Desktop Authorized", oauthStatus: "authorized" }),
      oauthRow({ id: "c-d-err", name: "Desktop Error", oauthStatus: "error" }),
      oauthRow({ id: "c-d-slack", name: "Desktop Slack", oauthProvider: "slack" }),
    ];
    installTauri(async () => false);
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: defaultProviders,
              scopeOptions: {},
              desktop: { redirectUriConfigured: true },
            }),
          )
        : undefined,
    );

    const none = await card("Desktop None");
    expect(within(none).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(within(none).getByText(/non è disponibile nell'app desktop/i)).toBeInTheDocument();
    expect(within(none).getByText(/istanza web di Simmetric Chat/i)).toBeInTheDocument();

    const authorized = await card("Desktop Authorized");
    expect(within(authorized).getByRole("button", { name: "Reautorizza" })).toBeDisabled();
    expect(within(authorized).getByText(/non è disponibile nell'app desktop/i)).toBeInTheDocument();

    const error = await card("Desktop Error");
    expect(within(error).getByRole("button", { name: "Riprova" })).toBeDisabled();
    expect(within(error).getByText(/istanza web di Simmetric Chat/i)).toBeInTheDocument();

    const slack = await card("Desktop Slack");
    expect(within(slack).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(within(slack).getByText(/Slack OAuth non è supportato/i)).toBeInTheDocument();
  });

  it("su desktop con desktop.redirectUriConfigured falso disabilita Connect", async () => {
    connections = [oauthRow({ id: "c-d-redirect", name: "Desktop Redirect" })];
    const invoke = installTauri(async () => true);
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: defaultProviders,
              scopeOptions: {},
              desktop: { redirectUriConfigured: false },
            }),
          )
        : undefined,
    );

    const row = await card("Desktop Redirect");
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("oauth_loopback_ready"));
    expect(within(row).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(within(row).getByText(/non è disponibile nell'app desktop/i)).toBeInTheDocument();
    expect(within(row).getByText(/istanza web di Simmetric Chat/i)).toBeInTheDocument();
  });

  it("mentre la readiness dei provider è in caricamento non dichiara il provider non configurato", async () => {
    connections = [oauthRow({ id: "c-loading", name: "OAuth Loading" })];
    let resolveProviders!: (value: Response) => void;
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? new Promise<Response>((resolve) => {
            resolveProviders = resolve;
          })
        : undefined,
    );

    const row = await card("OAuth Loading");
    expect(within(row).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(
      within(row).getByText("Verifica della configurazione dei provider OAuth…"),
    ).toBeInTheDocument();
    expect(within(row).queryByText(/non è configurato/)).toBeNull();

    resolveProviders(ok({ providers: [{ id: "google", configured: false }], scopeOptions: {} }));
    expect(await screen.findByText(/non è configurato/)).toBeInTheDocument();
  });

  it("se la readiness dei provider fallisce mostra un errore distinto", async () => {
    connections = [oauthRow({ id: "c-prov-err", name: "OAuth Provider Error" })];
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );

    const row = await card("OAuth Provider Error");
    expect(within(row).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(
      await within(row).findByText(
        "Non è stato possibile verificare la configurazione dei provider OAuth.",
      ),
    ).toBeInTheDocument();
    expect(within(row).queryByText(/non è configurato/)).toBeNull();
  });

  it("su desktop mentre il loopback è in verifica non dichiara l'app desktop non disponibile", async () => {
    connections = [oauthRow({ id: "c-d-loading", name: "Desktop Loading" })];
    let resolveLoopback!: (value: unknown) => void;
    const invoke = installTauri((command) => {
      if (command === "oauth_loopback_ready") {
        return new Promise((resolve) => {
          resolveLoopback = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: defaultProviders,
              scopeOptions: {},
              desktop: { redirectUriConfigured: true },
            }),
          )
        : undefined,
    );

    const row = await card("Desktop Loading");
    expect(within(row).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(
      await within(row).findByText("Verifica della configurazione dei provider OAuth…"),
    ).toBeInTheDocument();
    expect(within(row).queryByText(/non è disponibile nell'app desktop/i)).toBeNull();
    expect(within(row).queryByText(/non è configurato/)).toBeNull();

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("oauth_loopback_ready"));
    await act(async () => {
      resolveLoopback(false);
    });
    expect(
      await within(row).findByText(/non è disponibile nell'app desktop/i),
    ).toBeInTheDocument();
  });

  it("su desktop con readiness dei provider fallita mostra l'errore invece di indisponibilità", async () => {
    connections = [oauthRow({ id: "c-d-error", name: "Desktop Provider Error" })];
    installTauri(async (command) => (command === "oauth_loopback_ready" ? true : undefined));
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve({
            ok: false,
            status: 500,
            statusText: "Error",
            json: async () => ({ error: "boom" }),
          } as Response)
        : undefined,
    );

    const row = await card("Desktop Provider Error");
    expect(within(row).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(
      await within(row).findByText(
        "Non è stato possibile verificare la configurazione dei provider OAuth.",
      ),
    ).toBeInTheDocument();
    expect(within(row).queryByText(/non è disponibile nell'app desktop/i)).toBeNull();
    expect(within(row).queryByText(/non è configurato/)).toBeNull();
  });

  it("su web Connect usa ancora window.location.assign", async () => {
    connections = [oauthRow({ id: "c-web", name: "OAuth Web", oauthStatus: "none" })];
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    setup((url, init) => {
      if (url === "/api/mcp-connections/c-web/oauth/start" && init.method === "POST") {
        return Promise.resolve(ok({ authorizeUrl: "https://accounts.google.com/auth?web=1" }));
      }
      return undefined;
    });

    fireEvent.click(within(await card("OAuth Web")).getByRole("button", { name: "Connetti" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/auth?web=1"),
    );
  });

  it("senza mcp:oauth:manage non chiede i provider e spiega che serve il permesso", async () => {
    connections = [oauthRow({ id: "c-perm", name: "OAuth Permit" })];
    setup(undefined, ["admin:settings"]);

    const row = await card("OAuth Permit");
    expect(within(row).getByText(/mcp:oauth:manage/)).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Connetti" })).toBeNull();
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).not.toContain("/api/mcp-connections/oauth/providers");
  });

  it("chiama la lista con polling: true", async () => {
    setup();
    await card("Documenti");
    expect(listOptionsSpy).toHaveBeenCalledWith(true, { polling: true });
  });

  it("mostra le azioni OAuth secondo la matrice di stato", async () => {
    connections = [
      oauthRow({ id: "c-m-none", name: "Matrice None", oauthStatus: "none" }),
      oauthRow({ id: "c-m-auth", name: "Matrice Authorized", oauthStatus: "authorized" }),
      oauthRow({ id: "c-m-exp", name: "Matrice Expiring", oauthStatus: "expiring" }),
      oauthRow({ id: "c-m-err", name: "Matrice Error", oauthStatus: "error" }),
      oauthRow({
        id: "c-m-pend",
        name: "Matrice Pending",
        oauthStatus: "pending",
        updatedAt: new Date().toISOString(),
      }),
    ];
    setup();

    const none = await card("Matrice None");
    expect(within(none).getByRole("button", { name: "Connetti" })).toBeInTheDocument();
    expect(within(none).queryByRole("button", { name: "Reautorizza" })).toBeNull();
    expect(within(none).queryByRole("button", { name: "Riprova" })).toBeNull();
    expect(within(none).queryByRole("button", { name: "Revoca" })).toBeNull();
    expect(within(none).getByRole("button", { name: "Prova Matrice None" })).toBeInTheDocument();

    const authorized = await card("Matrice Authorized");
    expect(within(authorized).getByRole("button", { name: "Reautorizza" })).toBeInTheDocument();
    expect(within(authorized).getByRole("button", { name: "Revoca" })).toBeInTheDocument();
    expect(within(authorized).queryByRole("button", { name: "Connetti" })).toBeNull();
    expect(within(authorized).queryByRole("button", { name: "Riprova" })).toBeNull();
    expect(
      within(authorized).getByRole("button", { name: "Prova Matrice Authorized" }),
    ).toBeInTheDocument();

    const expiring = await card("Matrice Expiring");
    expect(within(expiring).getByRole("button", { name: "Reautorizza" })).toBeInTheDocument();
    expect(within(expiring).getByRole("button", { name: "Revoca" })).toBeInTheDocument();
    expect(within(expiring).queryByRole("button", { name: "Riprova" })).toBeNull();
    expect(within(expiring).queryByRole("button", { name: "Connetti" })).toBeNull();

    const error = await card("Matrice Error");
    expect(within(error).getByRole("button", { name: "Reautorizza" })).toBeInTheDocument();
    expect(within(error).getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(within(error).getByRole("button", { name: "Revoca" })).toBeInTheDocument();
    expect(within(error).queryByRole("button", { name: "Connetti" })).toBeNull();
    expect(within(error).getByRole("button", { name: "Prova Matrice Error" })).toBeInTheDocument();

    const pending = await card("Matrice Pending");
    expect(within(pending).getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(within(pending).getByRole("button", { name: "Revoca" })).toBeInTheDocument();
    expect(within(pending).queryByRole("button", { name: "Connetti" })).toBeNull();
    expect(within(pending).queryByRole("button", { name: "Reautorizza" })).toBeNull();
    expect(within(pending).getByRole("button", { name: "Prova Matrice Pending" })).toBeInTheDocument();
  });

  it("Reauthorize e Retry avviano oauth/start e navigano verso authorizeUrl", async () => {
    connections = [
      oauthRow({ id: "c-reauth", name: "OAuth Reauth", oauthStatus: "authorized" }),
      oauthRow({ id: "c-retry", name: "OAuth Retry", oauthStatus: "error" }),
    ];
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    setup((url, init) => {
      if (url === "/api/mcp-connections/c-reauth/oauth/start" && init.method === "POST") {
        return Promise.resolve(ok({ authorizeUrl: "https://accounts.google.com/auth?reauth=1" }));
      }
      if (url === "/api/mcp-connections/c-retry/oauth/start" && init.method === "POST") {
        return Promise.resolve(ok({ authorizeUrl: "https://accounts.google.com/auth?retry=1" }));
      }
      return undefined;
    });

    fireEvent.click(
      within(await card("OAuth Reauth")).getByRole("button", { name: "Reautorizza" }),
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/auth?reauth=1"),
    );

    fireEvent.click(within(await card("OAuth Retry")).getByRole("button", { name: "Riprova" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://accounts.google.com/auth?retry=1"),
    );
  });

  it("Revoca chiede conferma, chiama DELETE oauth e aggiorna gli status", async () => {
    connections = [
      oauthRow({ id: "c-revoke", name: "OAuth Revoke", oauthStatus: "authorized" }),
    ];
    setup((url, init) => {
      if (url === "/api/mcp-connections/c-revoke/oauth" && init.method === "DELETE") {
        connections = connections.map((row) =>
          row.id === "c-revoke" ? { ...row, oauthStatus: "none", enabled: false } : row,
        );
        return Promise.resolve(ok({ revoked: true }));
      }
      return undefined;
    });

    const row = await card("OAuth Revoke");
    fireEvent.click(within(row).getByRole("button", { name: "Revoca" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/Revocare l'accesso a OAuth Revoke\?/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoca" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (call) =>
            String(call[0]) === "/api/mcp-connections/c-revoke/oauth" &&
            (call[1] as RequestInit).method === "DELETE",
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Accesso revocato"));
    await waitFor(() => {
      const statusCalls = fetchMock.mock.calls.filter(
        (call) => String(call[0]) === "/api/mcp-connections/statuses",
      );
      expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("mostra l'errore se la revoca fallisce", async () => {
    connections = [
      oauthRow({ id: "c-revoke-err", name: "OAuth Revoke Fail", oauthStatus: "authorized" }),
    ];
    setup((url, init) => {
      if (url === "/api/mcp-connections/c-revoke-err/oauth" && init.method === "DELETE") {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Error",
          json: async () => ({ error: { code: "internal", message: "revoca negata" } }),
        } as Response);
      }
      return undefined;
    });

    const row = await card("OAuth Revoke Fail");
    fireEvent.click(within(row).getByRole("button", { name: "Revoca" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoca" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("revoca negata"));
  });

  it("mostra gli scope in un pannello collassabile senza materiale segreto", async () => {
    connections = [
      oauthRow({
        id: "c-scopes",
        name: "OAuth Scopes",
        oauthStatus: "authorized",
        oauthScopes: ["drive.readonly", "gmail.readonly"],
        credentialsEncrypted: "SECRET-BLOB",
        oauthError: "RAW-TOKEN-LEAK",
      }),
      oauthRow({ id: "c-no-scopes", name: "OAuth NoScopes", oauthStatus: "authorized" }),
    ];
    setup();

    const withScopes = await card("OAuth Scopes");
    const details = withScopes.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.querySelector("summary")?.textContent).toBe("Scope concessi");
    expect(within(withScopes).getByText("drive.readonly")).toBeInTheDocument();
    expect(within(withScopes).getByText("gmail.readonly")).toBeInTheDocument();
    expect(within(withScopes).queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/SECRET-BLOB/)).toBeNull();
    expect(screen.queryByText(/RAW-TOKEN-LEAK/)).toBeNull();

    const noScopes = await card("OAuth NoScopes");
    expect(within(noScopes).getByText("Nessuno scope concesso")).toBeInTheDocument();
  });

  it("mostra il suggerimento di recupero per un pending più vecchio di 10 minuti", async () => {
    const stale = new Date(Date.now() - 11 * 60_000).toISOString();
    connections = [
      oauthRow({
        id: "c-stale",
        name: "OAuth Stale",
        oauthStatus: "pending",
        updatedAt: stale,
      }),
    ];
    setup();

    const row = await card("OAuth Stale");
    expect(within(row).getByText(/più di 10 minuti/)).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Revoca" })).toBeInTheDocument();
  });

  it("non mostra il suggerimento stale per un pending recente", async () => {
    connections = [
      oauthRow({
        id: "c-fresh",
        name: "OAuth Fresh",
        oauthStatus: "pending",
        updatedAt: new Date().toISOString(),
      }),
    ];
    setup();

    const row = await card("OAuth Fresh");
    expect(within(row).queryByText(/più di 10 minuti/)).toBeNull();
    expect(within(row).getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("senza mcp:oauth:manage nasconde tutte le azioni OAuth", async () => {
    connections = [
      oauthRow({ id: "c-perm-auth", name: "Perm Authorized", oauthStatus: "authorized" }),
      oauthRow({ id: "c-perm-err", name: "Perm Error", oauthStatus: "error" }),
      oauthRow({
        id: "c-perm-pend",
        name: "Perm Pending",
        oauthStatus: "pending",
        updatedAt: new Date().toISOString(),
      }),
    ];
    setup(undefined, ["admin:settings"]);

    const authorized = await card("Perm Authorized");
    expect(within(authorized).queryByRole("button", { name: "Reautorizza" })).toBeNull();
    expect(within(authorized).queryByRole("button", { name: "Revoca" })).toBeNull();
    expect(within(authorized).getByText(/mcp:oauth:manage/)).toBeInTheDocument();

    const error = await card("Perm Error");
    expect(within(error).queryByRole("button", { name: "Riprova" })).toBeNull();
    expect(within(error).queryByRole("button", { name: "Reautorizza" })).toBeNull();

    const pending = await card("Perm Pending");
    expect(within(pending).queryByRole("button", { name: "Riprova" })).toBeNull();
    expect(within(pending).queryByRole("button", { name: "Revoca" })).toBeNull();
  });

  it("mostra il blocco diagnostica con hint, riga tecnica e timestamp", async () => {
    const at = "2026-12-15T12:00:00.000Z";
    connections = [
      {
        ...defaultConnections()[0]!,
        lastError: "Connection refused",
        lastErrorCode: "connect_refused",
        lastErrorAt: at,
      },
    ];
    setup();

    const row = await card("Documenti");
    expect(
      within(row).getByText(
        "Connessione rifiutata. Verifica che il server sia attivo e che la porta sia raggiungibile.",
      ),
    ).toBeInTheDocument();
    const technical = within(row).getByText(/Ultimo errore: Connection refused/);
    expect(technical.className).toContain("text-muted-foreground");
    const time = row.querySelector("time");
    expect(time).not.toBeNull();
    expect(time?.getAttribute("dateTime")).toBe(at);
  });

  it("senza ultimo errore non mostra il blocco diagnostica", async () => {
    setup();
    const documenti = await card("Documenti");
    expect(within(documenti).queryByText(/Ultimo errore/)).toBeNull();
    expect(documenti.querySelector("time")).toBeNull();
  });

  it("mostra Reconnect solo per le righe consentite", async () => {
    connections = [
      defaultConnections()[0]!,
      defaultConnections()[1]!,
      oauthRow({ id: "c-none", name: "OAuth None", oauthStatus: "none" }),
      oauthRow({ id: "c-pending", name: "OAuth Pending", oauthStatus: "pending" }),
      oauthRow({ id: "c-authorized", name: "OAuth Authorized", oauthStatus: "authorized" }),
      oauthRow({ id: "c-expiring", name: "OAuth Expiring", oauthStatus: "expiring" }),
      oauthRow({ id: "c-error", name: "OAuth Error", oauthStatus: "error" }),
    ];
    setup();

    expect(
      within(await card("Documenti")).getByRole("button", { name: "Riconnetti Documenti" }),
    ).toBeInTheDocument();
    expect(within(await card("Wiki")).queryByRole("button", { name: /^Riconnetti/ })).toBeNull();
    expect(within(await card("OAuth None")).queryByRole("button", { name: /^Riconnetti/ })).toBeNull();
    expect(
      within(await card("OAuth Pending")).queryByRole("button", { name: /^Riconnetti/ }),
    ).toBeNull();
    expect(
      within(await card("OAuth Authorized")).getByRole("button", {
        name: "Riconnetti OAuth Authorized",
      }),
    ).toBeInTheDocument();
    expect(
      within(await card("OAuth Expiring")).getByRole("button", {
        name: "Riconnetti OAuth Expiring",
      }),
    ).toBeInTheDocument();
    expect(within(await card("OAuth Error")).queryByRole("button", { name: /^Riconnetti/ })).toBeNull();
  });

  it("disabilita Reconnect mentre la mutazione è in corso", async () => {
    let resolveReconnect!: (value: Response) => void;
    setup((url) =>
      url === "/api/mcp-connections/c1/reconnect"
        ? new Promise<Response>((resolve) => {
            resolveReconnect = resolve;
          })
        : undefined,
    );
    const documenti = await card("Documenti");
    const button = within(documenti).getByRole("button", { name: "Riconnetti Documenti" });
    fireEvent.click(button);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some((call) => String(call[0]) === "/api/mcp-connections/c1/reconnect"),
      ).toBe(true),
    );
    await waitFor(() => expect(button).toBeDisabled());

    resolveReconnect(ok({ success: true, toolCount: 3 }));
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("con codice ma senza messaggio mostra solo l'hint", async () => {
    connections = [
      {
        ...defaultConnections()[0]!,
        lastError: null,
        lastErrorCode: "dns",
        lastErrorAt: null,
      },
    ];
    setup();

    const row = await card("Documenti");
    expect(
      within(row).getAllByText(
        "Non è stato possibile risolvere il nome host. Controlla l'indirizzo del server.",
      ),
    ).toHaveLength(1);
    expect(within(row).queryByText(/Ultimo errore/)).toBeNull();
    expect(row.querySelector("time")).toBeNull();
  });

  it("senza codice mostra solo la riga tecnica distruttiva e nessun timestamp", async () => {
    setup();
    const row = await card("Wiki");
    const technical = within(row).getByText("Ultimo errore: Connection refused");
    expect(technical.className).toContain("text-destructive");
    expect(technical.className).toContain("break-words");
    expect(technical.className).not.toContain("text-muted-foreground");
    expect(row.querySelector("time")).toBeNull();
  });

  it("con lastErrorAt invalido omette l'elemento time", async () => {
    connections = [
      {
        ...defaultConnections()[0]!,
        lastError: "Connection refused",
        lastErrorCode: "timeout",
        lastErrorAt: "not-a-date",
      },
    ];
    setup();

    const row = await card("Documenti");
    expect(
      within(row).getByText(
        "Connessione scaduta per timeout. Controlla la rete o lo stato del server.",
      ),
    ).toBeInTheDocument();
    expect(within(row).getByText(/Ultimo errore: Connection refused/)).toBeInTheDocument();
    expect(row.querySelector("time")).toBeNull();
  });

  it("con lastErrorCode sconosciuto normalizzato a null mostra solo la riga tecnica", async () => {
    connections = [
      {
        ...defaultConnections()[0]!,
        lastError: "Connection refused",
        lastErrorCode: "made_up_code",
        lastErrorAt: null,
      },
    ];
    setup();

    const row = await card("Documenti");
    const technical = within(row).getByText("Ultimo errore: Connection refused");
    expect(technical.className).toContain("text-destructive");
    expect(within(row).queryByText(/made_up_code/)).toBeNull();
    expect(within(row).queryByText(/errorHint/)).toBeNull();
    expect(row.querySelector("time")).toBeNull();
  });

  it("rende un solo blocco diagnostica per riga con hint e riga tecnica", async () => {
    const at = "2026-12-15T12:00:00.000Z";
    connections = [
      {
        ...defaultConnections()[0]!,
        lastError: "Connection refused",
        lastErrorCode: "connect_refused",
        lastErrorAt: at,
      },
    ];
    setup();

    const row = await card("Documenti");
    expect(
      within(row).getAllByText(
        "Connessione rifiutata. Verifica che il server sia attivo e che la porta sia raggiungibile.",
      ),
    ).toHaveLength(1);
    expect(within(row).getAllByText(/Ultimo errore: Connection refused/)).toHaveLength(1);
    expect(row.querySelectorAll("time")).toHaveLength(1);
  });

  it("cliccare Reconnect chiama l'endpoint, mostra reconnected e rilegge gli status", async () => {
    setup((url, init) => {
      if (url === "/api/mcp-connections/c1/reconnect" && init.method === "POST") {
        return Promise.resolve(ok({ success: true, toolCount: 2 }));
      }
      return undefined;
    });
    const row = await card("Documenti");
    fireEvent.click(within(row).getByRole("button", { name: "Riconnetti Documenti" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Connessione ristabilita."));
    await waitFor(() => {
      const statusCalls = fetchMock.mock.calls.filter(
        (call) => String(call[0]) === "/api/mcp-connections/statuses",
      );
      expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("un Reconnect fallito con code mostra l'hint localizzato, mai il messaggio grezzo", async () => {
    setup((url, init) => {
      if (url === "/api/mcp-connections/c1/reconnect" && init.method === "POST") {
        return Promise.resolve(
          ok({ success: false, code: "connect_refused", error: "RAW-RECONNECT-ERROR" }),
        );
      }
      return undefined;
    });
    const row = await card("Documenti");
    fireEvent.click(within(row).getByRole("button", { name: "Riconnetti Documenti" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Connessione rifiutata. Verifica che il server sia attivo e che la porta sia raggiungibile.",
      ),
    );
    expect(toastError).not.toHaveBeenCalledWith("RAW-RECONNECT-ERROR");
  });

  it("un Reconnect fallito senza code usa reconnectFailed", async () => {
    setup((url, init) => {
      if (url === "/api/mcp-connections/c1/reconnect" && init.method === "POST") {
        return Promise.resolve(ok({ success: false, error: "RAW-RECONNECT-ERROR" }));
      }
      return undefined;
    });
    const row = await card("Documenti");
    fireEvent.click(within(row).getByRole("button", { name: "Riconnetti Documenti" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Impossibile riconnettere la connessione."),
    );
    expect(toastError).not.toHaveBeenCalledWith("RAW-RECONNECT-ERROR");
  });

  it("un Reconnect con errore HTTP e code chiuso mostra l'hint, altrimenti reconnectFailed", async () => {
    connections = [
      { ...defaultConnections()[0]!, id: "c-http-code", name: "Http Code" },
      { ...defaultConnections()[0]!, id: "c-http-409", name: "Http 409" },
    ];
    setup((url, init) => {
      if (url === "/api/mcp-connections/c-http-code/reconnect" && init.method === "POST") {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Error",
          json: async () => ({ error: { code: "timeout", message: "RAW-HTTP-ERROR" } }),
        } as Response);
      }
      if (url === "/api/mcp-connections/c-http-409/reconnect" && init.method === "POST") {
        return Promise.resolve({
          ok: false,
          status: 409,
          statusText: "Conflict",
          json: async () => ({ error: "Connection is disabled" }),
        } as Response);
      }
      return undefined;
    });

    fireEvent.click(
      within(await card("Http Code")).getByRole("button", { name: "Riconnetti Http Code" }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Connessione scaduta per timeout. Controlla la rete o lo stato del server.",
      ),
    );
    expect(toastError).not.toHaveBeenCalledWith("RAW-HTTP-ERROR");

    fireEvent.click(
      within(await card("Http 409")).getByRole("button", { name: "Riconnetti Http 409" }),
    );
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Impossibile riconnettere la connessione."),
    );
  });

  it("mantiene le classi di wrapping e il nome accessibile univoco per riga", async () => {
    connections = [
      { ...defaultConnections()[0]!, id: "c-alfa", name: "Alfa" },
      {
        ...defaultConnections()[0]!,
        id: "c-beta",
        name: "Beta",
        lastError: "A very long sanitized connection error message that must wrap",
        lastErrorCode: "timeout",
        lastErrorAt: "2026-12-15T12:00:00.000Z",
      },
    ];
    setup();

    const alfa = await card("Alfa");
    const beta = await card("Beta");
    const alfaButton = within(alfa).getByRole("button", { name: "Riconnetti Alfa" });
    const betaButton = within(beta).getByRole("button", { name: "Riconnetti Beta" });
    expect(alfaButton).not.toBe(betaButton);
    expect(alfaButton.parentElement?.className).toContain("flex-wrap");
    expect(betaButton.parentElement?.className).toContain("flex-wrap");
    expect(beta.querySelector("p.mt-1.break-all")?.className).toContain("break-all");

    const hint = within(beta).getByText(
      "Connessione scaduta per timeout. Controlla la rete o lo stato del server.",
    );
    expect(hint.className).toContain("break-words");
    const technical = within(beta).getByText(/Ultimo errore:/);
    expect(technical.className).toContain("break-words");
  });

  // ─── Phase 293 (MCP-01/MCP-02, D-03/D-05/D-08/D-09) ───────────────────

  it("abilita Connect con clientConfigured anche senza env e sopprime il non configurato", async () => {
    connections = [
      oauthRow({
        id: "c-client",
        name: "OAuth Client",
        oauthClientId: "client-abc",
        clientConfigured: true,
        hasOAuthClientSecret: true,
      }),
    ];
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: [{ id: "google", configured: false, requiresSecret: true }],
              scopeOptions: {},
            }),
          )
        : undefined,
    );

    const row = await card("OAuth Client");
    const connect = within(row).getByRole("button", { name: "Connetti" });
    await waitFor(() => expect(connect).toBeEnabled());
    expect(within(row).queryByText(/non è configurato/)).toBeNull();
  });

  it("con clientConfigured falso e provider non configurato mantiene Connect disabilitato con lo hint", async () => {
    connections = [
      oauthRow({
        id: "c-both-false",
        name: "OAuth Both False",
        clientConfigured: false,
      }),
    ];
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: [{ id: "google", configured: false }],
              scopeOptions: {},
            }),
          )
        : undefined,
    );

    const row = await card("OAuth Both False");
    const connect = within(row).getByRole("button", { name: "Connetti" });
    await waitFor(() => expect(within(row).getByText(/non è configurato/)).toBeInTheDocument());
    expect(connect).toBeDisabled();
  });

  it("localizza i nuovi provider e degrada un id sconosciuto all'id", async () => {
    connections = [
      oauthRow({ id: "c-drop", name: "Dropbox Row", oauthProvider: "dropbox" }),
      oauthRow({ id: "c-slackmcp", name: "Slack MCP Row", oauthProvider: "slack_mcp" }),
      oauthRow({ id: "c-unknown", name: "Unknown Row", oauthProvider: "mystery_provider" }),
    ];
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: [
                { id: "dropbox", configured: false },
                { id: "slack_mcp", configured: false },
                { id: "mystery_provider", configured: false },
              ],
              scopeOptions: {},
            }),
          )
        : undefined,
    );

    const dropbox = await card("Dropbox Row");
    expect(
      await within(dropbox).findByText(
        "Il provider Dropbox non è configurato su questa istanza.",
      ),
    ).toBeInTheDocument();
    const slackMcp = await card("Slack MCP Row");
    expect(
      await within(slackMcp).findByText(
        "Il provider Slack MCP non è configurato su questa istanza.",
      ),
    ).toBeInTheDocument();
    const unknown = await card("Unknown Row");
    expect(
      await within(unknown).findByText(
        "Il provider mystery_provider non è configurato su questa istanza.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/settings\.mcp\.oauth\.provider/)).toBeNull();
  });

  it("su desktop la composizione resta invariata con clientReady", async () => {
    connections = [
      oauthRow({
        id: "c-d-client",
        name: "Desktop Client",
        clientConfigured: true,
      }),
      oauthRow({
        id: "c-d-slack",
        name: "Desktop Slack Client",
        oauthProvider: "slack",
        clientConfigured: true,
      }),
    ];
    installTauri(async (command) => (command === "oauth_loopback_ready" ? true : undefined));
    setup((url) =>
      url === "/api/mcp-connections/oauth/providers"
        ? Promise.resolve(
            ok({
              providers: [
                { id: "google", configured: false },
                { id: "slack", configured: false },
              ],
              scopeOptions: {},
              desktop: { redirectUriConfigured: true },
            }),
          )
        : undefined,
    );

    const client = await card("Desktop Client");
    const connect = within(client).getByRole("button", { name: "Connetti" });
    await waitFor(() => expect(connect).toBeEnabled());

    const slack = await card("Desktop Slack Client");
    expect(within(slack).getByRole("button", { name: "Connetti" })).toBeDisabled();
    expect(within(slack).getByText(/Slack OAuth non è supportato/i)).toBeInTheDocument();
  });
});

it("filtra sul workspace attivo e nomina le destinazioni eliminate quando mostra tutti", async () => {
  connections = [
    {
      ...defaultConnections()[1]!,
      id: "c-deleted",
      name: "Vecchia",
      workspaceId: "w-deleted",
      projectId: null,
      enabled: true,
      liveStatus: "connected",
    },
  ];
  setup((url) => {
    if (url === "/api/workspaces?deleted=true") {
      return Promise.resolve(ok([{ id: "w-deleted", name: "Elegregio", projectId: "p1" }]));
    }
    return undefined;
  });

  // The active workspace is w1: a connection attached to another workspace is
  // not part of its surface.
  expect(await screen.findByText("Nessuna connessione MCP.")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("switch", { name: "Mostra tutti i workspace" }));

  expect(await screen.findByText("Vecchia")).toBeInTheDocument();
  expect(screen.getByText("Workspace · Elegregio (eliminato)")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Connessioni disponibili" })).toHaveAttribute(
    "href",
    "/mcp-marketplace",
  );
});

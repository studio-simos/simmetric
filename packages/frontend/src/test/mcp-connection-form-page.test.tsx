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
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { McpConnectionFormPage } from "@/components/mcp/mcp-connection-form-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import type { McpConnection } from "@/lib/mcp-types";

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

const projects = [{ id: "p1", name: "Progetto A" }];
const workspaces = [{ id: "w1", name: "Workspace B" }];

const documenti: McpConnection = {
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
  headers: { Authorization: "Bearer x" },
  authType: "static",
  hasCredential: true,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
  oauthProvider: null,
  oauthStatus: "none",
  oauthErrorSummary: null,
  tokenExpiresAt: null,
  oauthScopes: [],
  updatedAt: null,
};

const oauth: McpConnection = {
  ...documenti,
  id: "c2",
  name: "Wiki",
  authType: "oauth",
  headers: { Authorization: "Bearer vecchio" },
};

const me = (permissions: string[]) => ({
  id: "u1",
  username: "anna",
  permissions,
  roles: [],
});

type Handler = (url: string, init: RequestInit) => Response | undefined;

function wrapperClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/**
 * Mounts the form on its real route so the breadcrumb links resolve and
 * `navigate` has a history to move.
 */
function renderAt(url: string, routes: Array<{ path: string; element: ReactNode }>) {
  const client = wrapperClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const children = routes.map((route) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: route.path,
      component: () => <SidebarProvider>{route.element}</SidebarProvider>,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: [url] }),
    context: { queryClient: client },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const LIST_ROUTE = { path: "/mcp-connections", element: <p>lista connessioni</p> };

function renderCreatePage(handler: Handler = () => undefined, permissions = ["admin:settings"]) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(me(permissions));
    if (url === "/api/mcp-connections/statuses") return ok([documenti, oauth]);
    if (url === "/api/projects") return ok(projects);
    if (url === "/api/workspaces") return ok(workspaces);
    return ok({ id: "c9" }, 201);
  });
  return renderAt("/mcp-connections/new", [
    LIST_ROUTE,
    { path: "/mcp-connections/new", element: <McpConnectionFormPage /> },
  ]);
}

function renderEditPage(
  connectionId = "c1",
  handler: Handler = () => undefined,
  permissions = ["admin:settings"],
) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(me(permissions));
    if (url === "/api/mcp-connections/statuses") return ok([documenti, oauth]);
    if (url === "/api/projects") return ok(projects);
    if (url === "/api/workspaces") return ok(workspaces);
    return ok({});
  });
  return renderAt(`/mcp-connections/${connectionId}/edit`, [
    LIST_ROUTE,
    {
      path: "/mcp-connections/$connectionId/edit",
      element: <McpConnectionFormPage connectionId={connectionId} />,
    },
  ]);
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

function writeTo(suffix: string): Array<[string, RequestInit]> {
  return calls().filter(
    ([url, init]) => String(url).endsWith(suffix) && (init.method ?? "GET") !== "GET",
  );
}

/** The destination list arrives with its own query: wait for the option. */
async function pickDestination(value: string, optionLabel: RegExp) {
  await screen.findByRole("option", { name: optionLabel });
  fireEvent.change(screen.getByLabelText("Destinazione"), { target: { value } });
}

async function fillForm() {
  fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Nuova" } });
  fireEvent.change(screen.getByLabelText("URL"), {
    target: { value: "https://nuova.example/mcp" },
  });
}

it("creates a connection and returns to the list", async () => {
  const router = renderCreatePage();
  expect(await screen.findByRole("heading", { name: "Nuova connessione MCP" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Connessioni MCP" })).toHaveAttribute(
    "href",
    "/mcp-connections",
  );

  await fillForm();
  await pickDestination("project:p1", /Progetto A/);
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi connessione" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/mcp-connections"));
  const body = JSON.parse(String(writeTo("/mcp-connections")[0]?.[1].body));
  expect(body.projectId).toBe("p1");
  expect(body).not.toHaveProperty("workspaceId");
});

it("creates a connection on a workspace", async () => {
  const router = renderCreatePage();
  await fillForm();
  await pickDestination("workspace:w1", /Workspace B/);
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi connessione" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/mcp-connections"));
  const body = JSON.parse(String(writeTo("/mcp-connections")[0]?.[1].body));
  expect(body.workspaceId).toBe("w1");
  expect(body).not.toHaveProperty("projectId");
});

it("non crea senza una destinazione", async () => {
  const router = renderCreatePage();
  await fillForm();
  fireEvent.click(await screen.findByRole("button", { name: "Aggiungi connessione" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/progetto o un workspace/i);
  expect(writeTo("/mcp-connections")).toHaveLength(0);
  expect(router.state.location.pathname).toBe("/mcp-connections/new");
});

it("non crea con un URL non valido", async () => {
  const router = renderCreatePage();
  fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Nuova" } });
  fireEvent.change(screen.getByLabelText("URL"), { target: { value: "non-un-url" } });
  await pickDestination("project:p1", /Progetto A/);
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi connessione" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/URL/i);
  expect(writeTo("/mcp-connections")).toHaveLength(0);
  expect(router.state.location.pathname).toBe("/mcp-connections/new");
});

it("scarta le righe di header vuote", async () => {
  const router = renderCreatePage();
  await fillForm();
  await pickDestination("project:p1", /Progetto A/);
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi header" }));
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi header" }));
  const names = screen.getAllByLabelText("Nome header");
  const values = screen.getAllByLabelText("Valore header");
  fireEvent.change(names[0]!, { target: { value: "X-Api-Key" } });
  fireEvent.change(values[0]!, { target: { value: "segreta" } });
  // The second row stays blank and must not travel.
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi connessione" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/mcp-connections"));
  const body = JSON.parse(String(writeTo("/mcp-connections")[0]?.[1].body));
  expect(body.headers).toEqual({ "X-Api-Key": "segreta" });
});

it("shows adminOnly without admin:settings", async () => {
  renderCreatePage(undefined, ["chat:read"]);

  expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
  expect(screen.queryByLabelText("Nome")).not.toBeInTheDocument();
});

it("loads an existing connection and locks its destination", async () => {
  renderEditPage("c1");

  expect(await screen.findByRole("heading", { name: "Documenti" })).toBeInTheDocument();
  expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Documenti");
  const select = await screen.findByLabelText("Destinazione");
  // The server's update schema cannot move a connection between scopes, so
  // an editable control here would promise a change it never sends.
  expect(select).toBeDisabled();
  expect(screen.getByText(/destinazione non si cambia/i)).toBeInTheDocument();
});

it("shows not-found for a missing connection", async () => {
  renderEditPage("missing");

  expect(await screen.findByText("Connessione non trovata.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Torna alle connessioni" })).toHaveAttribute(
    "href",
    "/mcp-connections",
  );
});

it("distingue una risposta illeggibile da una connessione mancante", async () => {
  renderEditPage("c1", (url) => (url === "/api/mcp-connections/statuses" ? ok({}) : undefined));

  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali connessioni esistono.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText("Connessione non trovata.")).toBeNull();
});

it("in modifica mostra la destinazione anche senza gli elenchi", async () => {
  const failure = {
    ok: false,
    status: 500,
    statusText: "Error",
    json: async () => ({ error: "boom" }),
  } as Response;
  renderEditPage("c1", (url) =>
    url === "/api/projects" || url === "/api/workspaces" ? failure : undefined,
  );

  const select = await screen.findByLabelText("Destinazione");
  expect(select).toBeDisabled();
  expect(select).toHaveProperty("value", "project:p1");
  // The locked select still names its destination instead of showing "—".
  expect(screen.getByRole("option", { name: "Progetto · p1" })).toBeInTheDocument();
});

it("non lascia creare quando gli elenchi di destinazione non si leggono", async () => {
  renderCreatePage((url) =>
    url === "/api/projects"
      ? ({
          ok: false,
          status: 500,
          statusText: "Error",
          json: async () => ({ error: "boom" }),
        } as Response)
      : undefined,
  );
  expect(
    await screen.findByText(/Non è stato possibile leggere progetti e workspace/),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Aggiungi connessione" })).toBeDisabled();
});

it("in modifica non invia gli header di una connessione OAuth", async () => {
  const router = renderEditPage("c2");
  expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Wiki");
  fireEvent.click(screen.getByRole("button", { name: "Salva modifiche" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/mcp-connections"));
  const body = JSON.parse(String(writeTo("/mcp-connections/c2")[0]?.[1].body));
  expect(body).not.toHaveProperty("headers");
  expect(body).not.toHaveProperty("authType");
});

it("mostra il messaggio del server", async () => {
  renderCreatePage((url) =>
    url === "/api/mcp-connections"
      ? ({
          ok: false,
          status: 400,
          statusText: "Bad Request",
          json: async () => ({ error: "Invalid MCP headers" }),
        } as Response)
      : undefined,
  );
  await fillForm();
  await pickDestination("project:p1", /Progetto A/);
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi connessione" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid MCP headers");
});

// ─── quick 261117-stu: masked static credential in the form ────────

it("crea una connessione statica con credenziale e forma dell'header", async () => {
  const router = renderCreatePage();
  await fillForm();
  await pickDestination("project:p1", /Progetto A/);
  fireEvent.click(screen.getByLabelText("Chiave API statica"));
  fireEvent.change(screen.getByLabelText("Chiave API o token"), {
    target: { value: "s3cr3t" },
  });
  fireEvent.change(screen.getByLabelText("Nome header"), { target: { value: "X-Api-Key" } });
  fireEvent.change(screen.getByLabelText("Prefisso del valore"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Aggiungi connessione" }));

  await waitFor(() => expect(router.state.location.pathname).toBe("/mcp-connections"));
  const body = JSON.parse(String(writeTo("/mcp-connections")[0]?.[1].body));
  expect(body.authType).toBe("static");
  expect(body.credential).toBe("s3cr3t");
  expect(body.authHeaderName).toBe("X-Api-Key");
  expect(body.authValuePrefix).toBe("");
});

it("in modifica mostra la credenziale configurata senza precompilarla", async () => {
  renderEditPage("c1");

  expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Documenti");
  const input = screen.getByLabelText("Chiave API o token") as HTMLInputElement;
  expect(input.value).toBe("");
  expect(screen.getByText(/già configurata/i)).toBeInTheDocument();
  // The stored secret is never rendered anywhere in the document.
  expect(document.body.textContent).not.toContain("Bearer x");
});

it("in modifica una connessione OAuth non mostra il campo credenziale", async () => {
  renderEditPage("c2");

  expect(await screen.findByLabelText("Nome")).toHaveProperty("value", "Wiki");
  expect(screen.queryByLabelText("Chiave API o token")).toBeNull();
  expect(screen.getByText(/usa OAuth/i)).toBeInTheDocument();
});

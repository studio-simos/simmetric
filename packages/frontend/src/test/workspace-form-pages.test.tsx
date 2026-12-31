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
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspaceCreatePage } from "@/components/knowledge/workspace-create-page";
import { WorkspaceEditPage } from "@/components/knowledge/workspace-edit-page";
import { WorkspacesPage } from "@/components/knowledge/workspaces-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
// The page's DLP read normalizes through WASM: stub it so the fetch is what
// the suite observes (the real loader cannot fetch the .wasm bytes in jsdom).
vi.mock(
  "@/lib/wasm-normalizers",
  async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule(),
);

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const PROJECT = { id: "p1", name: "Progetto", description: null, createdAt: "" };

const TEMPLATE = {
  id: "t1",
  slug: "legal",
  name: "Legale",
  description: "Studio legale",
  icon: "⚖️",
  systemPrompt: "Sei un assistente legale.",
  skills: ["rag_search"],
  constraints: { localLLMOnly: true, hybridSearchForced: false, citationRequired: true },
  parsingConfig: { ocrRequired: true },
  embeddingModel: null,
  templateId: null,
  allowMemberUploads: true,
  dlpDocumentScanEnabled: false,
  isBuiltIn: true,
};

const SKILLS = [
  { name: "rag_search", displayName: "Ricerca RAG", description: "Cerca", type: "builtin" },
  { name: "ws_list_files", displayName: "Elenca file", description: "File", type: "mcp" },
];

const PROVIDERS = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    baseUrl: "http://localhost:11434",
    isEnabled: true,
    isValid: true,
    models: [
      {
        id: "m1",
        name: "embeddinggemma",
        displayName: "Embedding Gemma",
        isEnabled: true,
        isAvailable: true,
        isEmbedding: true,
      },
    ],
  },
];

/** The chat-selectable models (`/providers/models/available`), provider-shaped. */
const MODEL_ROWS = [
  {
    id: "p1",
    name: "Ollama",
    type: "ollama",
    models: [
      {
        id: "m1",
        name: "qwen2.5:3b",
        displayName: "Qwen 2.5 3B",
        isOcr: false,
        isEmbedding: false,
      },
      {
        id: "m2",
        name: "qwen2.5:7b",
        displayName: "Qwen 2.5 7B",
        isOcr: false,
        isEmbedding: false,
      },
      {
        id: "m3",
        name: "text-embedding",
        displayName: "Embedding",
        isOcr: false,
        isEmbedding: true,
      },
      {
        id: "m4",
        name: "qwen2.5:14b",
        displayName: "Qwen 2.5 14B",
        isOcr: false,
        isEmbedding: false,
        isLocal: true,
      },
    ],
  },
  {
    id: "p2",
    name: "Anthropic",
    type: "anthropic",
    models: [
      {
        id: "m5",
        name: "claude-sonnet-5",
        displayName: "Claude Sonnet",
        isOcr: false,
        isEmbedding: false,
        isLocal: true,
      },
    ],
  },
];

interface Fixture {
  projects?: unknown[];
  workspaces?: unknown;
  skills?: unknown;
  permissions?: string[];
  models?: unknown;
  modelsError?: boolean;
  /** Opt-in reply for the admin-only DLP eval read (default: readable 200 `{}`). */
  dlpEvalReply?: { status: number; body: unknown };
}

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const target = String(url);
    const method = init?.method ?? "GET";
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
          id: "u1",
          username: "admin",
          permissions: fixture.permissions ?? ["project:create", "workspace:create"],
          roles: [],
        }),
      );
    }
    if (target.endsWith("/roles/me/menu-sections")) {
      return Promise.resolve(json({ menuSections: ["workspaces"], settingsSections: [] }));
    }
    if (target.endsWith("/api/projects") && method === "GET") {
      return Promise.resolve(json(fixture.projects ?? [PROJECT]));
    }
    if (target.endsWith("/api/workspaces") && method === "GET") {
      return Promise.resolve(json(fixture.workspaces ?? []));
    }
    if (target.endsWith("/api/templates") && method === "GET") {
      return Promise.resolve(json([TEMPLATE]));
    }
    if (target.endsWith("/api/templates") && method === "POST") {
      return Promise.resolve(json(TEMPLATE, 201));
    }
    if (target.endsWith("/agent/skills")) {
      return Promise.resolve(json(fixture.skills ?? SKILLS));
    }
    if (target.endsWith("/api/providers/models/available")) {
      return Promise.resolve(
        fixture.modelsError
          ? json({ error: "Internal server error" }, 500)
          : json(fixture.models ?? MODEL_ROWS),
      );
    }
    if (target.endsWith("/api/providers")) return Promise.resolve(json(PROVIDERS));
    if (target.includes("/api/workspaces") && method === "POST") {
      return Promise.resolve(json({ id: "w1", name: "Ops" }, 201));
    }
    if (target.includes("/api/workspaces/") && method === "PUT") {
      return Promise.resolve(json({ id: "w1" }));
    }
    if (target.endsWith("/system/dlp/eval/result")) {
      const reply = fixture.dlpEvalReply ?? { status: 200, body: {} };
      return Promise.resolve(json(reply.body, reply.status));
    }
    return Promise.resolve(json({}));
  });
}

function wrapperClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/**
 * Mounts the given page components on real routes, so `useNavigate` has a
 * history to move and the breadcrumb links resolve like they do in the app.
 */
function renderAtWithClient(url: string, routes: Array<{ path: string; element: ReactNode }>) {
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
  return { router, client };
}

function renderAt(url: string, routes: Array<{ path: string; element: ReactNode }>) {
  return renderAtWithClient(url, routes).router;
}

const LIST_ROUTE = { path: "/workspaces", element: <p>lista workspace</p> };

function renderCreatePage(projects: unknown[] = [PROJECT], permissions?: string[]) {
  respond({ projects, ...(permissions === undefined ? {} : { permissions }) });
  return renderAt("/workspaces/new", [
    { path: "/workspaces", element: <p>lista workspace</p> },
    { path: "/workspaces/new", element: <WorkspaceCreatePage /> },
  ]);
}

function renderEditPage(workspaceId = "w1") {
  return renderAtWithClient(`/workspaces/${workspaceId}/edit`, [
    LIST_ROUTE,
    {
      path: "/workspaces/$workspaceId/edit",
      element: <WorkspaceEditPage workspaceId={workspaceId} />,
    },
  ]);
}

const EDIT_ROUTES = [
  LIST_ROUTE,
  {
    path: "/workspaces/$workspaceId/edit",
    element: <WorkspaceEditPage workspaceId="w1" />,
  },
];

function lastBody(method: string) {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === method);
  return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body));
}

/** The page now issues two PUTs: locate the agent-config one by exact URL. */
async function agentConfigBody() {
  const url = "/api/workspaces/w1/agent-config";
  await waitFor(() => expect(fetchMock.mock.calls.some(([called]) => called === url)).toBe(true));
  const call = fetchMock.mock.calls.find(([called]) => called === url);
  return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body));
}

/**
 * The form is tabbed: an inactive panel is not rendered, so a test that reads
 * a field has to open the tab that owns it first (a real click, because Radix
 * Tabs switches on pointer/mouse down).
 */
async function openTab(name: string) {
  const tab = await screen.findByRole("tab", { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

/** The server shape of a workspace row: agent config as JSON strings. */
function rawWorkspace(agentConfig?: Record<string, unknown>) {
  return {
    id: "w1",
    name: "Ops",
    projectId: "p1",
    project: { name: "Progetto" },
    instructions: "Istruzioni salvate",
    icon: "📋",
    allowMemberUploads: true,
    dlpDocumentScanEnabled: false,
    agentConfig: agentConfig ?? {
      systemPrompt: "Prompt salvato",
      enabledSkills: JSON.stringify(["ws_list_files"]),
      constraints: JSON.stringify({
        localLLMOnly: false,
        hybridSearchForced: true,
        citationRequired: false,
      }),
      parsingConfig: JSON.stringify({ ocrRequired: false }),
    },
    _count: { chats: 0, documents: 0 },
    createdAt: "",
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("navigates from the list to the create page", async () => {
  respond({ workspaces: [rawWorkspace()] });
  const router = renderAt("/workspaces", [
    { path: "/workspaces", element: <WorkspacesPage /> },
    { path: "/workspaces/new", element: <WorkspaceCreatePage /> },
    {
      path: "/workspaces/$workspaceId/edit",
      element: <WorkspaceEditPage workspaceId="w1" />,
    },
  ]);

  fireEvent.click(await screen.findByRole("button", { name: "Nuovo workspace" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workspaces/new"));
});

it("la creazione mostra Wiki come testo negato e il link ai workspace", async () => {
  renderCreatePage();
  const nav = await screen.findByRole("navigation", { name: "Percorso di navigazione" });

  await waitFor(() =>
    expect(within(nav).queryByRole("link", { name: "Wiki" })).toBeNull(),
  );
  expect(within(nav).getByText("Wiki")).toBeInTheDocument();
  expect(within(nav).getByRole("link", { name: "Workspace" })).toHaveAttribute(
    "href",
    "/workspaces",
  );
  expect(screen.getByRole("heading", { name: "Nuovo workspace" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("navigates from the list to the edit page", async () => {
  respond({ workspaces: [rawWorkspace()] });
  const router = renderAt("/workspaces", [
    { path: "/workspaces", element: <WorkspacesPage /> },
    {
      path: "/workspaces/$workspaceId/edit",
      element: <WorkspaceEditPage workspaceId="w1" />,
    },
  ]);

  fireEvent.click(await screen.findByRole("button", { name: "Configura workspace" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/workspaces/w1/edit"));
});

it("renders the guidance when there are no projects", async () => {
  renderCreatePage([]);
  expect(
    await screen.findByText("Crea prima un progetto per poter creare un workspace."),
  ).toBeInTheDocument();
});

it("shows the forbidden state without workspace:create", async () => {
  renderCreatePage([PROJECT], []);
  expect(await screen.findByText("Non hai il permesso per questa azione.")).toBeInTheDocument();
});

it("loads the workspace for edit and saves back to the list", async () => {
  respond({ workspaces: [rawWorkspace()] });
  const { router } = renderEditPage();

  expect(await screen.findByRole("heading", { name: "Ops" })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Salva configurazione" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/workspaces"));
});

it("distinguishes an unreadable list from a missing workspace", async () => {
  respond({ workspaces: {} });
  renderEditPage();
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali workspace esistono.",
    ),
  ).toBeInTheDocument();
});

it("shows the not-found state when the workspace is missing", async () => {
  respond({ workspaces: [] });
  renderEditPage();
  expect(await screen.findByText("Workspace non trovato")).toBeInTheDocument();
});

it("tratta come illeggibile un id assente quando il server ha saltato righe", async () => {
  respond({ workspaces: [rawWorkspace(), { name: "riga rotta" }] });
  renderEditPage("missing");

  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali workspace esistono.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText("Workspace non trovato")).toBeNull();
});

it("ritira Salva quando una rilettura successiva non è leggibile", async () => {
  respond({ workspaces: [rawWorkspace()] });
  const { client } = renderAtWithClient("/workspaces/w1/edit", EDIT_ROUTES);

  expect(await screen.findByRole("button", { name: "Salva configurazione" })).toBeInTheDocument();

  // The next read no longer returns a list: the error body must not sit over
  // a still-enabled Save bound to the values read before.
  respond({ workspaces: {} });
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["workspaces"] });
  });

  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: non so quali workspace esistono.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Salva configurazione" })).not.toBeInTheDocument();
});

it("il template riempie competenze, vincoli e prompt, e il payload li porta al server", async () => {
  renderCreatePage();
  fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Ops" } });

  await openTab("Conoscenza");
  await screen.findByRole("option", { name: /Legale/ });
  fireEvent.change(screen.getByLabelText("Modello di settore"), { target: { value: "t1" } });

  await openTab("Agente");
  expect(await screen.findByLabelText(/Ricerca RAG/)).toBeChecked();
  await openTab("Vincoli");
  expect(screen.getByLabelText("Solo LLM locale")).toBeChecked();
  expect(screen.getByLabelText("Conoscenza generale")).not.toBeChecked();
  expect(screen.getByLabelText("OCR obbligatorio")).toBeChecked();

  fireEvent.click(screen.getByRole("button", { name: "Crea workspace" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
  );
  expect(lastBody("POST")).toMatchObject({
    projectId: "p1",
    name: "Ops",
    templateId: "t1",
    icon: "⚖️",
    systemPrompt: "Sei un assistente legale.",
    skills: ["rag_search"],
    constraints: {
      localLLMOnly: true,
      hybridSearchForced: false,
      citationRequired: true,
      allowGeneralKnowledge: false,
    },
    parsingConfig: { ocrRequired: true },
  });
});

it("senza catalogo leggibile il workspace non viene creato con competenze vuote", async () => {
  respond({ projects: [PROJECT], skills: { skills: [] } });
  renderAt("/workspaces/new", [
    LIST_ROUTE,
    { path: "/workspaces/new", element: <WorkspaceCreatePage /> },
  ]);
  fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Ops" } });
  await openTab("Agente");
  expect(
    await screen.findByText(
      "Il server ha risposto in una forma che non so leggere: la sezione resta invariata.",
    ),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Crea workspace" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true),
  );
  expect(lastBody("POST")).not.toHaveProperty("skills");
});

it("la modifica mostra i valori letti dal server", async () => {
  respond({ workspaces: [rawWorkspace()] });
  renderEditPage();

  await openTab("Agente");
  expect(await screen.findByDisplayValue("Prompt salvato")).toBeInTheDocument();
  expect(await screen.findByLabelText(/Elenca file/)).toBeChecked();
  expect(screen.getByLabelText(/Ricerca RAG/)).not.toBeChecked();
  await openTab("Vincoli");
  expect(screen.getByLabelText("Ricerca ibrida")).toBeChecked();
  expect(screen.getByLabelText("Conoscenza generale")).not.toBeChecked();
});

it("una configurazione illeggibile blocca la sezione e non viene sovrascritta", async () => {
  respond({
    workspaces: [
      rawWorkspace({
        systemPrompt: "Prompt",
        enabledSkills: "{not json",
        constraints: "{not json",
        parsingConfig: "{not json",
      }),
    ],
  });
  renderEditPage();

  const workspaceHeading = await screen.findByRole("heading", { name: "Ops" });
  expect(workspaceHeading).toBeInTheDocument();
  await openTab("Agente");
  expect(
    await screen.findByText(
      "La configurazione salvata non è leggibile: competenze e vincoli restano invariati.",
    ),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Salva configurazione" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  const body = lastBody("PUT");
  expect(body).not.toHaveProperty("skills");
  expect(body).not.toHaveProperty("constraints");
  expect(body).not.toHaveProperty("parsingConfig");
  expect(body).toMatchObject({ icon: "📋", instructions: "Istruzioni salvate" });
});

it("mostra e salva modello predefinito e modalità piano", async () => {
  respond({
    workspaces: [
      rawWorkspace({
        systemPrompt: "Prompt salvato",
        enabledSkills: JSON.stringify(["ws_list_files"]),
        constraints: JSON.stringify({
          localLLMOnly: false,
          hybridSearchForced: false,
          citationRequired: false,
        }),
        parsingConfig: JSON.stringify({ ocrRequired: false }),
        providerId: "p1",
        model: "qwen2.5:3b",
        planMode: true,
      }),
    ],
  });
  renderEditPage();

  await screen.findByRole("heading", { name: "Ops" });
  await openTab("Agente");

  const select = await screen.findByLabelText("Modello predefinito");
  expect(select).toHaveProperty("value", "p1::qwen2.5:3b");
  const planMode = screen.getByRole("switch", { name: "Modalità piano" });
  expect(planMode).toBeChecked();

  await screen.findByRole("option", { name: "Ollama — Qwen 2.5 7B · Cloud" });
  await screen.findByRole("option", { name: "Ollama — Qwen 2.5 14B · Locale" });
  await screen.findByRole("option", { name: "Anthropic — Claude Sonnet" });
  fireEvent.change(select, { target: { value: "p1::qwen2.5:7b" } });
  fireEvent.click(planMode);

  fireEvent.click(screen.getByRole("button", { name: "Salva configurazione" }));

  expect(await agentConfigBody()).toEqual({
    providerId: "p1",
    model: "qwen2.5:7b",
    planMode: false,
  });
});

it("scegliere il predefinito del server azzera il pin", async () => {
  respond({
    workspaces: [
      rawWorkspace({
        systemPrompt: "Prompt salvato",
        enabledSkills: JSON.stringify(["ws_list_files"]),
        constraints: JSON.stringify({
          localLLMOnly: false,
          hybridSearchForced: false,
          citationRequired: false,
        }),
        parsingConfig: JSON.stringify({ ocrRequired: false }),
        providerId: "p1",
        model: "qwen2.5:3b",
        planMode: false,
      }),
    ],
  });
  renderEditPage();
  await openTab("Agente");

  const select = await screen.findByLabelText("Modello predefinito");
  await screen.findByRole("option", { name: "Ollama — Qwen 2.5 3B · Cloud" });
  fireEvent.change(select, { target: { value: "" } });

  fireEvent.click(screen.getByRole("button", { name: "Salva configurazione" }));

  // `model` is a non-nullable column: "" is the sentinel, never null.
  expect(await agentConfigBody()).toEqual({ providerId: null, model: "", planMode: false });
});

it("una configurazione illeggibile disabilita i default dell'agente e salta la scrittura", async () => {
  respond({
    workspaces: [
      rawWorkspace({
        systemPrompt: "Prompt",
        enabledSkills: "{not json",
        constraints: "{not json",
        parsingConfig: "{not json",
        providerId: "p1",
        model: "qwen2.5:3b",
        planMode: true,
      }),
    ],
  });
  renderEditPage();
  await openTab("Agente");

  const select = await screen.findByLabelText("Modello predefinito");
  expect(select).toBeDisabled();
  expect(screen.getByRole("switch", { name: "Modalità piano" })).toBeDisabled();
  expect(
    screen.getByText(
      "La configurazione salvata non è leggibile: i valori predefiniti dell'agente restano invariati.",
    ),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Salva configurazione" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  expect(fetchMock.mock.calls.some(([url]) => url === "/api/workspaces/w1/agent-config")).toBe(
    false,
  );
});

it("se i modelli non si leggono i default restano disabilitati e non vengono scritti", async () => {
  respond({
    workspaces: [
      rawWorkspace({
        systemPrompt: "Prompt",
        enabledSkills: JSON.stringify(["ws_list_files"]),
        constraints: JSON.stringify({
          localLLMOnly: false,
          hybridSearchForced: false,
          citationRequired: false,
        }),
        parsingConfig: JSON.stringify({ ocrRequired: false }),
        providerId: "p1",
        model: "qwen2.5:3b",
        planMode: false,
      }),
    ],
    modelsError: true,
  });
  renderEditPage();
  await openTab("Agente");

  const select = await screen.findByLabelText("Modello predefinito");
  await waitFor(() => expect(select).toBeDisabled());
  expect(
    screen.getByText("Non è stato possibile leggere i modelli: il valore resta invariato."),
  ).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Modalità piano" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Salva configurazione" }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
  );
  expect(fetchMock.mock.calls.some(([url]) => url === "/api/workspaces/w1/agent-config")).toBe(
    false,
  );
});

it("un refetch fallito mantiene le opzioni in cache e salva il modello scelto", async () => {
  respond({
    workspaces: [
      rawWorkspace({
        systemPrompt: "Prompt salvato",
        enabledSkills: JSON.stringify(["ws_list_files"]),
        constraints: JSON.stringify({
          localLLMOnly: false,
          hybridSearchForced: false,
          citationRequired: false,
        }),
        parsingConfig: JSON.stringify({ ocrRequired: false }),
        providerId: "p1",
        model: "qwen2.5:3b",
        planMode: false,
      }),
    ],
  });
  const baseImpl = fetchMock.getMockImplementation()!;
  let failModels = false;
  fetchMock.mockImplementation((url: string, init?: RequestInit) =>
    String(url).endsWith("/providers/models/available") && failModels
      ? Promise.resolve(json({ error: "Internal server error" }, 500))
      : baseImpl(url, init),
  );
  const { router, client } = renderEditPage();
  await screen.findByRole("heading", { name: "Ops" });
  await openTab("Agente");

  const select = await screen.findByLabelText("Modello predefinito");
  await screen.findByRole("option", { name: "Ollama — Qwen 2.5 7B · Cloud" });

  failModels = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.providers.available });
  });

  expect(select).toBeEnabled();
  expect(
    screen.queryByText("Non è stato possibile leggere i modelli: il valore resta invariato."),
  ).toBeNull();
  expect(screen.getByRole("option", { name: "Ollama — Qwen 2.5 7B · Cloud" })).toBeInTheDocument();

  fireEvent.change(select, { target: { value: "p1::qwen2.5:7b" } });
  fireEvent.click(screen.getByRole("button", { name: "Salva configurazione" }));

  expect(await agentConfigBody()).toEqual({
    providerId: "p1",
    model: "qwen2.5:7b",
    planMode: false,
  });
  await waitFor(() => expect(router.state.location.pathname).toBe("/workspaces"));
});

it("la modifica espone la scheda Dati chat con l'esportazione", async () => {
  respond({ workspaces: [rawWorkspace()] });
  renderEditPage();

  await screen.findByRole("heading", { name: "Ops" });
  expect(await screen.findByRole("tab", { name: "Dati chat" })).toBeInTheDocument();

  await openTab("Dati chat");

  expect(await screen.findByRole("button", { name: "Esporta chat" })).toBeInTheDocument();
});

it("un 403 sulla valutazione DLP spiega che serve un amministratore", async () => {
  respond({
    workspaces: [rawWorkspace()],
    dlpEvalReply: { status: 403, body: { error: "Forbidden" } },
  });
  renderEditPage();
  await screen.findByRole("heading", { name: "Ops" });
  await openTab("Condivisione");

  expect(
    await screen.findByText(/solo un amministratore può eseguire e verificare la valutazione DLP/),
  ).toBeInTheDocument();
});

it("la creazione non mostra il campo icona del workspace", async () => {
  renderCreatePage();
  await screen.findByLabelText("Nome");

  expect(screen.queryByLabelText("Icona")).toBeNull();
  expect(screen.queryAllByLabelText(/Usa l'icona/)).toHaveLength(0);
  expect(document.getElementById("workspace-icon")).toBeNull();
});

it("la modifica non mostra il campo icona del workspace", async () => {
  respond({ workspaces: [rawWorkspace()] });
  renderEditPage();
  await screen.findByRole("heading", { name: "Ops" });

  expect(screen.queryByLabelText("Icona")).toBeNull();
  expect(screen.queryAllByLabelText(/Usa l'icona/)).toHaveLength(0);
  expect(document.getElementById("workspace-icon")).toBeNull();
});

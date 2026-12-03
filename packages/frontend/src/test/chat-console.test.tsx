// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ChatConsole, type ChatConsoleTab } from "@/components/chat/chat-console";
import { setToken } from "@/lib/auth-token";
import type { ChatPrivacyTarget } from "@/lib/console-privacy-window";
vi.mock("@/lib/wasm-normalizers", async () => (await import("@/test/wasm-normalizers-mock")).wasmNormalizersMockModule());

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  Element.prototype.scrollIntoView = () => {};
});

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const failure = (status: number, message = "Forbidden") =>
  ({
    ok: false,
    status,
    statusText: message,
    json: async () => ({ error: message }),
  }) as Response;

const TODAY = ok({ totalInput: 0, totalOutput: 0, total: 0, since: "2026-11-08T00:00:00.000Z" });
const CHAT_TOKENS = ok({ totalInput: 0, totalOutput: 0, total: 0, perMessage: [] });
const MEMBER = ok({ id: "u1", permissions: [] });
const ADMIN = ok({ id: "u2", permissions: ["admin:settings"] });

/** A `/auth/me` that never resolves — the unresolved-permission state. */
const pendingMe = () => new Promise<Response>(() => {});

function respond(
  today: Response,
  tokens: Response,
  privacy?: Response,
  mcp?: Response,
  me: Response | Promise<Response> = MEMBER,
) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) return Promise.resolve(me);
    if (url.endsWith("/mcp-connections/statuses")) return Promise.resolve(mcp ?? ok([]));
    if (url.endsWith("/workspaces/w1/tokens/today")) return Promise.resolve(today);
    if (url.endsWith("/workspaces/w1/chats/c1/tokens")) return Promise.resolve(tokens);
    if (url.includes("/workspaces/w1/chats/c1/privacy-ledger")) {
      return Promise.resolve(privacy ?? ok({ logs: [], total: 0 }));
    }
    return Promise.resolve(ok({}));
  });
}

function callsWith(fragment: string): string[] {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes(fragment));
}

const privacyCalls = () => callsWith("/privacy-ledger");
const mcpCalls = () => callsWith("/mcp-connections/statuses");

interface ConsoleRenderOptions {
  chatId?: string | null;
  activeTab?: ChatConsoleTab;
  privacyTarget?: ChatPrivacyTarget | null;
  targetIsLive?: boolean;
  open?: boolean;
  projectId?: string | null;
  workspaceId?: string | null;
}

function renderConsole(options: ConsoleRenderOptions = {}) {
  const {
    chatId = "c1",
    activeTab = "tokens",
    privacyTarget = null,
    targetIsLive = false,
    open = true,
    projectId = "p1",
    workspaceId = "w1",
  } = options;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ChatConsole
        open={open}
        onOpenChange={() => {}}
        activeTab={activeTab}
        onActiveTabChange={() => {}}
        workspaceId={workspaceId}
        projectId={projectId}
        chatId={chatId}
        privacyTarget={privacyTarget}
        privacyTargetIsLive={targetIsLive}
      />
    </QueryClientProvider>,
  );
}

const UNREADABLE = "Il server ha risposto in una forma che non so leggere.";
const LOAD_ERROR = "Impossibile caricare le statistiche token.";
const PANEL_ERROR = "Impossibile caricare i dettagli privacy";
const PANEL_EMPTY = "Nessuna voce registrata per questa richiesta";
const PANEL_HINT =
  "Seleziona il badge privacy di un messaggio per vedere i dettagli della richiesta.";
const PANEL_RUNNING = "Elaborazione in corso — dati parziali";

describe("ChatConsole token section", () => {
  it("un giorno a zero mostra tre trattini e la frase, mai tre zeri", async () => {
    respond(
      ok({ totalInput: 0, totalOutput: 0, total: 0, since: "2026-11-08T00:00:00.000Z" }),
      ok({ totalInput: 0, totalOutput: 0, total: 0, perMessage: [] }),
    );
    renderConsole();

    expect(await screen.findByText("Nessun utilizzo token oggi")).toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.queryByText(UNREADABLE)).toBeNull();
  });

  it("un corpo illeggibile mostra la copia dedicata e il retry", async () => {
    respond(ok({ nope: true }), ok({ nope: true }));
    renderConsole();

    expect(await screen.findByText(UNREADABLE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un 403 mostra l'errore di caricamento, mai un risultato vuoto", async () => {
    respond(failure(403), failure(403));
    renderConsole();

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText("Nessun utilizzo token oggi")).toBeNull();
    expect(screen.queryByText(UNREADABLE)).toBeNull();
  });

  it("un giorno popolato mostra i tre totali formattati", async () => {
    respond(
      ok({ totalInput: 120, totalOutput: 340, total: 460, since: "2026-11-08T00:00:00.000Z" }),
      ok({ totalInput: 10, totalOutput: 20, total: 30, perMessage: [] }),
    );
    renderConsole();

    expect(await screen.findByText("120")).toBeInTheDocument();
    expect(screen.getByText("340")).toBeInTheDocument();
    expect(screen.getByText("460")).toBeInTheDocument();
    expect(screen.queryByText("Nessun utilizzo token oggi")).toBeNull();
  });

  it("elenca tre risposte ordinali e nessun id di messaggio", async () => {
    const perMessage = [
      { id: "usage-aaa", role: "assistant", input: 10, output: 20, total: 30 },
      { id: "usage-bbb", role: "assistant", input: 11, output: 21, total: 32 },
      { id: "usage-ccc", role: "assistant", input: 12, output: 22, total: 34 },
    ];
    respond(
      ok({ totalInput: 33, totalOutput: 63, total: 96, since: "2026-11-08T00:00:00.000Z" }),
      ok({ totalInput: 33, totalOutput: 63, total: 96, perMessage }),
    );
    renderConsole();

    fireEvent.click(await screen.findByRole("button", { name: "Dettaglio per risposta" }));

    expect(await screen.findByText("Risposta 1")).toBeInTheDocument();
    expect(screen.getByText("Risposta 2")).toBeInTheDocument();
    expect(screen.getByText("Risposta 3")).toBeInTheDocument();
    expect(screen.queryByText("usage-aaa")).toBeNull();
  });

  it("una conversazione senza righe dice che il dettaglio non c'è", async () => {
    respond(
      ok({ totalInput: 0, totalOutput: 0, total: 0, since: "2026-11-08T00:00:00.000Z" }),
      ok({ totalInput: 0, totalOutput: 0, total: 0, perMessage: [] }),
    );
    renderConsole();

    fireEvent.click(await screen.findByRole("button", { name: "Dettaglio per risposta" }));

    expect(await screen.findByText("Nessun dettaglio disponibile")).toBeInTheDocument();
  });

  it("senza una chat aperta la riga della conversazione lo dice", async () => {
    respond(
      ok({ totalInput: 1, totalOutput: 2, total: 3, since: "2026-11-08T00:00:00.000Z" }),
      ok({ totalInput: 0, totalOutput: 0, total: 0, perMessage: [] }),
    );
    renderConsole({ chatId: null });

    expect(await screen.findByText("Nessuna conversazione aperta")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dettaglio per risposta" })).toBeNull();
  });

  it("un Retry senza chat non trasforma 'nessuna conversazione' in illeggibile", async () => {
    // The first day read fails, so the error branch owns the Retry button. The
    // retry must not force the disabled conversation read: its `null` would be
    // painted as "the server replied in a form I cannot read".
    let todayAttempt = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) return Promise.resolve(MEMBER);
      if (url.endsWith("/mcp-connections/statuses")) return Promise.resolve(ok([]));
      if (url.endsWith("/workspaces/w1/tokens/today")) {
        todayAttempt += 1;
        return Promise.resolve(todayAttempt === 1 ? failure(403) : TODAY);
      }
      return Promise.resolve(ok({}));
    });
    renderConsole({ chatId: null });

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByText("Nessuna conversazione aperta")).toBeInTheDocument();
    expect(screen.queryByText(UNREADABLE)).toBeNull();
  });
});

const TARGET: ChatPrivacyTarget = {
  messageId: "m1",
  from: "2026-11-08T10:00:00.000Z",
  to: "2026-11-08T10:01:00.000Z",
  online: true,
};

interface RowOverrides {
  id?: string;
  kind?: "online" | "local";
  origin?: "server" | "collector";
  pipeline?: string;
  providerId?: string | null;
  model?: string | null;
  bytes?: number | null;
  statusCode?: number | null;
  payload?: string | null;
  createdAt?: string;
}

function row(overrides: RowOverrides = {}) {
  return {
    id: "log-1",
    kind: "online",
    origin: "server",
    pipeline: "chat",
    providerId: "ollama",
    model: "llama3",
    userId: "u1",
    chatId: "c1",
    documentId: null,
    bytes: 2048,
    statusCode: 429,
    payload: '{"msg":"[REDACTED]"}',
    createdAt: "2026-11-08T10:00:00.000Z",
    ...overrides,
  };
}

function renderPrivacy(
  privacy: Response,
  options: { privacyTarget?: ChatPrivacyTarget | null; targetIsLive?: boolean } = {},
) {
  respond(TODAY, CHAT_TOKENS, privacy);
  return renderConsole({
    activeTab: "privacy",
    privacyTarget: options.privacyTarget === undefined ? TARGET : options.privacyTarget,
    targetIsLive: options.targetIsLive ?? false,
  });
}

describe("ChatConsole privacy section", () => {
  it("senza target mostra il suggerimento e non interroga il ledger", async () => {
    renderPrivacy(ok({ logs: [], total: 0 }), { privacyTarget: null });

    expect(await screen.findByText(PANEL_HINT)).toBeInTheDocument();
    expect(privacyCalls()).toHaveLength(0);
    expect(screen.queryByText(PANEL_EMPTY)).toBeNull();
  });

  it("mostra una riga per voce con tutti i metadati D-09", async () => {
    renderPrivacy(
      ok({
        logs: [
          row(),
          row({
            id: "log-2",
            kind: "local",
            origin: "collector",
            pipeline: "embed",
            providerId: null,
            model: null,
            bytes: 12,
            statusCode: null,
            payload: null,
            createdAt: "2026-11-08T10:01:00.000Z",
          }),
        ],
        total: 2,
      }),
    );

    expect(await screen.findByText("server · chat · ollama · llama3 · HTTP 429")).toBeInTheDocument();
    expect(screen.getByText("collector · embed")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.getByText("12 B")).toBeInTheDocument();
  });

  it("mostra il payload mascherato solo dopo il toggle", async () => {
    renderPrivacy(ok({ logs: [row()], total: 1 }));

    expect(await screen.findByText("Privacy della richiesta")).toBeInTheDocument();
    expect(screen.queryByText('{"msg":"[REDACTED]"}')).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Payload" })[0]!);

    expect(await screen.findByText('{"msg":"[REDACTED]"}')).toBeInTheDocument();
    expect(screen.getByText("Payload mascherato dal server")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Nascondi payload" }));
    expect(screen.queryByText('{"msg":"[REDACTED]"}')).toBeNull();
  });

  it("rende un payload con markup come testo, mai come elemento", async () => {
    renderPrivacy(ok({ logs: [row({ payload: "<script>alert(1)</script>" })], total: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: "Payload" }));

    expect(document.querySelectorAll("script")).toHaveLength(0);
    // The popover is portalled, so the `<pre>` lives outside the render root.
    expect(screen.getByText("<script>alert(1)</script>").tagName).toBe("PRE");
  });

  it("una riga locale è solo metadati, senza pre", async () => {
    renderPrivacy(
      ok({
        logs: [
          row({
            kind: "local",
            origin: "collector",
            pipeline: "embed",
            providerId: null,
            model: null,
            statusCode: null,
            payload: null,
          }),
        ],
        total: 1,
      }),
    );

    expect(await screen.findByText("Locale")).toBeInTheDocument();
    expect(screen.queryByText(/HTTP/)).toBeNull();

    // A local row has no renderable payload, so it carries no inert toggle.
    expect(screen.queryByRole("button", { name: "Payload" })).toBeNull();
    expect(document.querySelector("pre")).toBeNull();
    expect(screen.queryByText("Payload mascherato dal server")).toBeNull();
  });

  it("il toggle dichiara il controllo solo quando il pannello esiste", async () => {
    renderPrivacy(ok({ logs: [row()], total: 1 }));

    const toggle = await screen.findByRole("button", { name: "Payload" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Collapsed: no IDREF, so it never dangles.
    expect(toggle).not.toHaveAttribute("aria-controls");
    expect(toggle).toHaveClass("focus-visible:ring-1");

    fireEvent.click(toggle);

    const expanded = screen.getByRole("button", { name: "Nascondi payload" });
    const controls = expanded.getAttribute("aria-controls");
    expect(controls).not.toBeNull();
    const panel = document.getElementById(controls!);
    expect(panel).not.toBeNull();
    expect(panel).toHaveAttribute("aria-labelledby", expanded.id);
  });

  it("una riga online con payload null non mostra un toggle inerte", async () => {
    renderPrivacy(ok({ logs: [row({ payload: null })], total: 1 }));

    expect((await screen.findAllByText("Online")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Payload" })).toBeNull();
  });

  it("un elenco vuoto è un fatto, distinto dall'unreadable e dall'errore", async () => {
    renderPrivacy(ok({ logs: [], total: 0 }));

    expect(await screen.findByText(PANEL_EMPTY)).toBeInTheDocument();
    expect(screen.queryByText(PANEL_ERROR)).toBeNull();
    expect(screen.queryByText(UNREADABLE)).toBeNull();
    expect(screen.queryByText("Air-gapped")).toBeNull();
    expect(screen.queryByText("Online")).toBeNull();
  });

  it("un 403 mostra l'errore con retry, mai un elenco vuoto", async () => {
    renderPrivacy(failure(403));

    expect(await screen.findByText(PANEL_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(PANEL_EMPTY)).toBeNull();
    expect(screen.queryByText(UNREADABLE)).toBeNull();
  });

  it("un corpo illeggibile non è l'errore HTTP", async () => {
    renderPrivacy(ok({ nope: true }));

    expect(await screen.findByText(UNREADABLE)).toBeInTheDocument();
    expect(screen.queryByText(PANEL_ERROR)).toBeNull();
    expect(screen.queryByText(PANEL_EMPTY)).toBeNull();
  });

  it("durante lo streaming aggiunge l'avviso parziale e lascia le righe", async () => {
    renderPrivacy(ok({ logs: [row()], total: 1 }), { targetIsLive: true });

    expect(await screen.findByText(PANEL_RUNNING)).toBeInTheDocument();
    expect(screen.getByText("server · chat · ollama · llama3 · HTTP 429")).toBeInTheDocument();
  });

  it("mescola online e locale: il verdetto dice Online oltre al badge di riga", async () => {
    renderPrivacy(
      ok({
        logs: [row(), row({ id: "log-2", kind: "local", origin: "collector", payload: null })],
        total: 2,
      }),
    );

    await screen.findByText("server · chat · ollama · llama3 · HTTP 429");
    expect(screen.getAllByText("Online")).toHaveLength(2);
    expect(screen.getByText("Locale")).toBeInTheDocument();
  });

  it("un elenco tutto locale porta il verdetto Air-gapped", async () => {
    renderPrivacy(
      ok({
        logs: [row({ kind: "local", origin: "collector", statusCode: null, payload: null })],
        total: 1,
      }),
      { privacyTarget: { ...TARGET, online: false } },
    );

    expect(await screen.findByText("Air-gapped")).toBeInTheDocument();
    expect(screen.queryByText("Online")).toBeNull();
  });

  it("un elenco con sole righe illeggibili non è un elenco vuoto", async () => {
    // The reply named two rows, but both failed normalization: unreadable.
    renderPrivacy(ok({ logs: [], total: 2 }));

    expect(await screen.findByText(UNREADABLE)).toBeInTheDocument();
    expect(screen.queryByText(PANEL_EMPTY)).toBeNull();
  });

  it("dice quante righe su quante quando il totale supera quelle mostrate", async () => {
    const logs = Array.from({ length: 21 }, (_, index) =>
      row({
        id: `log-${index}`,
        createdAt: `2026-11-08T10:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
    renderPrivacy(ok({ logs, total: 25 }));

    expect(await screen.findByText("Mostrate 20 di 25 righe")).toBeInTheDocument();
  });

  it("il verdetto segue l'aggregato del messaggio, non le righe troncate", async () => {
    // The message badge says Online; the rows that fit are all local.
    renderPrivacy(
      ok({ logs: [row({ kind: "local", origin: "collector", payload: null })], total: 1 }),
      { privacyTarget: { ...TARGET, online: true } },
    );

    expect(await screen.findByText("Online")).toBeInTheDocument();
    expect(screen.queryByText("Air-gapped")).toBeNull();
  });

  it("non rende più di venti righe", async () => {
    const logs = Array.from({ length: 21 }, (_, index) =>
      row({ id: `log-${index}`, createdAt: `2026-11-08T10:${String(index).padStart(2, "0")}:00.000Z` }),
    );
    renderPrivacy(ok({ logs, total: 21 }));

    await screen.findByText("Privacy della richiesta");
    // One payload toggle per rendered row; the 21st is sliced away.
    expect(screen.getAllByRole("button", { name: "Payload" })).toHaveLength(20);
  });
});

const BUILTIN_NAMES = [
  "Ricerca RAG (Ibrida)",
  "Memoria Workspace",
  "Query Wiki",
  "Scrittura Wiki",
  "Elaborazione Documenti Temporanea",
];
const SKILLS_TITLE = "Skill integrate";
const MCP_TITLE = "Connessioni MCP";
const MCP_EMPTY = "Nessuna connessione nell'ambito";
const MCP_LOAD_ERROR = "Non è stato possibile leggere le connessioni.";
const MCP_UNREADABLE =
  "Il server ha risposto in una forma che non so leggere: non so quali connessioni esistono.";

interface McpRowOverrides {
  id?: string;
  name?: string;
  url?: string;
  workspaceId?: string | null;
  projectId?: string | null;
  liveStatus?: "connected" | "connecting" | "disconnected" | "error";
  toolCount?: number;
  lastError?: string | null;
}

/** The statuses payload carries `url` and static `headers` on purpose. */
const mcpRow = (overrides: McpRowOverrides = {}) => ({
  id: "mc1",
  name: "Documenti",
  url: "https://mcp.internal.example/sse",
  transportType: "sse",
  enabled: true,
  projectId: "p1",
  workspaceId: null,
  liveStatus: "connected",
  toolCount: 7,
  lastError: null,
  headers: { Authorization: "Bearer super-secret-token" },
  authType: "static",
  ...overrides,
});

function renderSkills(mcp: Response, me: Response | Promise<Response>, open = true) {
  respond(TODAY, CHAT_TOKENS, undefined, mcp, me);
  return renderConsole({ activeTab: "skills", open });
}

describe("ChatConsole skills and MCP section", () => {
  it("elenca esattamente le cinque skill integrate nell'ordine storico", async () => {
    respond(TODAY, CHAT_TOKENS);
    renderConsole({ activeTab: "skills" });

    expect(await screen.findByText(SKILLS_TITLE)).toBeInTheDocument();
    const text = document.body.textContent ?? "";
    const positions = BUILTIN_NAMES.map((name) => text.indexOf(name));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    // No invocation affordance anywhere in the list.
    expect(rows.some((row) => row.querySelector("button") !== null)).toBe(false);
  });

  it("senza admin:settings il blocco MCP è assente e non si chiedono gli stati", async () => {
    respond(TODAY, CHAT_TOKENS);
    renderConsole({ activeTab: "skills" });

    expect(await screen.findByText(SKILLS_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(MCP_TITLE)).toBeNull();
    expect(mcpCalls()).toHaveLength(0);
  });

  it("mentre /auth/me è irrisolto il blocco MCP non rende nulla", async () => {
    respond(TODAY, CHAT_TOKENS, undefined, ok([]), pendingMe());
    renderConsole({ activeTab: "skills" });

    expect(await screen.findByText(SKILLS_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(MCP_TITLE)).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(mcpCalls()).toHaveLength(0);
  });

  it("un amministratore legge una volta all'apertura e zero a pannello chiuso", async () => {
    respond(TODAY, CHAT_TOKENS, undefined, ok([mcpRow()]), ADMIN);
    const closed = renderConsole({ activeTab: "skills", open: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mcpCalls()).toHaveLength(0);
    closed.unmount();

    renderConsole({ activeTab: "skills" });
    expect(await screen.findByText(MCP_TITLE)).toBeInTheDocument();
    await vi.waitFor(() => expect(mcpCalls()).toHaveLength(1));
    // No polling: nothing re-reads while the panel stays open.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mcpCalls()).toHaveLength(1);
  });

  it("filtra per ambito: una dentro, una fuori, una globale rendono una riga", async () => {
    renderSkills(
      ok([
        mcpRow({ id: "mc-ws", name: "Documenti", workspaceId: "w1", projectId: null }),
        mcpRow({ id: "mc-out", name: "Altro workspace", workspaceId: "w2", projectId: null }),
        mcpRow({ id: "mc-global", name: "Globale", workspaceId: null, projectId: null }),
      ]),
      ADMIN,
    );

    expect(await screen.findByText("Documenti")).toBeInTheDocument();
    expect(screen.queryByText("Altro workspace")).toBeNull();
    expect(screen.queryByText("Globale")).toBeNull();
    // The five built-ins plus exactly one MCP row.
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });

  it("rende nome e tool count, mai url o credenziali", async () => {
    renderSkills(ok([mcpRow()]), ADMIN);

    expect(await screen.findByText("Documenti")).toBeInTheDocument();
    expect(screen.getByText("7 strumenti")).toBeInTheDocument();

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("https://mcp.internal.example/sse");
    expect(text).not.toContain("Bearer");
    expect(text).not.toContain("super-secret-token");
    expect(text).not.toContain("Authorization");
  });

  it("un errore porta il punto distruttivo e il testo accessibile dello stato", async () => {
    renderSkills(ok([mcpRow({ liveStatus: "error", lastError: "Connessione rifiutata" })]), ADMIN);

    const status = await screen.findByText("Errore");
    expect(status.className).toContain("sr-only");
    expect(status.previousElementSibling?.className).toContain("bg-destructive");
    // The stored error rides on the row title, never as rendered text.
    expect(screen.queryByText("Connessione rifiutata")).toBeNull();
    expect(screen.getByText("Documenti").closest("li")?.getAttribute("title")).toBe(
      "Connessione rifiutata",
    );
  });

  it("un elenco in ambito vuoto è un fatto, non un errore", async () => {
    renderSkills(ok([mcpRow({ workspaceId: null, projectId: null })]), ADMIN);

    expect(await screen.findByText(MCP_EMPTY)).toBeInTheDocument();
    expect(screen.queryByText(MCP_LOAD_ERROR)).toBeNull();
    expect(screen.queryByText(MCP_UNREADABLE)).toBeNull();
  });

  it("un elenco con sole righe illeggibili non è l'elenco vuoto", async () => {
    // The reply named connections, but every row failed normalization.
    renderSkills(ok([{ id: 1 }, { name: "" }]), ADMIN);

    expect(await screen.findByText(MCP_UNREADABLE)).toBeInTheDocument();
    expect(screen.queryByText(MCP_EMPTY)).toBeNull();
    expect(screen.queryByText(MCP_LOAD_ERROR)).toBeNull();
  });

  it("un 403 mostra l'errore con retry, mai l'elenco vuoto", async () => {
    renderSkills(failure(403), ADMIN);

    expect(await screen.findByText(MCP_LOAD_ERROR)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(MCP_EMPTY)).toBeNull();
    expect(screen.queryByText(MCP_UNREADABLE)).toBeNull();
  });

  it("un corpo illeggibile non è l'errore HTTP", async () => {
    renderSkills(ok({ nope: true }), ADMIN);

    expect(await screen.findByText(MCP_UNREADABLE)).toBeInTheDocument();
    expect(screen.queryByText(MCP_LOAD_ERROR)).toBeNull();
    expect(screen.queryByText(MCP_EMPTY)).toBeNull();
  });
});

/** Radix activates on the left mousedown it handles; a click alone is inert. */
function selectTab(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}

/**
 * A stateful Console so a tab click really goes through Radix (the other
 * harness passes a no-op `onActiveTabChange`, which is right for section tests
 * and useless for a "one panel at a time" guard).
 */
function StatefulConsole() {
  const [activeTab, setActiveTab] = useState<ChatConsoleTab>("tokens");
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <ChatConsole
        open
        onOpenChange={() => {}}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        workspaceId="w1"
        projectId="p1"
        chatId="c1"
        privacyTarget={null}
        privacyTargetIsLive={false}
      />
    </QueryClientProvider>
  );
}

describe("ChatConsole boundaries", () => {
  it("ha esattamente tre tab e un solo pannello montato per volta", async () => {
    respond(TODAY, CHAT_TOKENS);
    render(<StatefulConsole />);

    await screen.findByRole("tablist");
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Token", "Privacy", "Skill & MCP"]);

    // The vendored `Tabs` is plain Radix: the inactive panels unmount, so a
    // second simultaneous body (let alone three) would fail here.
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByRole("tabpanel")).toHaveTextContent("Oggi (workspace)"),
    );

    // Radix activates a tab on the mousedown it handles, not on click alone.
    selectTab("Privacy");
    await waitFor(() =>
      expect(screen.getByRole("tabpanel")).toHaveTextContent(
        "Seleziona il badge privacy di un messaggio",
      ),
    );
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);

    selectTab("Skill & MCP");
    await waitFor(() =>
      expect(screen.getByRole("tabpanel")).toHaveTextContent("Skill integrate"),
    );
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.getAllByRole("tab")).toHaveLength(3);
  });

  it("nessun controllo modello, wiki o archivio è raggiungibile nel pannello", async () => {
    respond(TODAY, CHAT_TOKENS);
    render(<StatefulConsole />);

    await screen.findByRole("tablist");

    // Behavioural, not a source grep: no combobox and no button whose
    // accessible name speaks of the model picker, the wiki or an archive.
    for (const name of ["Token", "Privacy", "Skill & MCP"]) {
      selectTab(name);
      await waitFor(() => expect(screen.getByRole("tabpanel")).toBeInTheDocument());
      const panel = screen.getByRole("tabpanel");
      expect(within(panel).queryAllByRole("combobox")).toHaveLength(0);
      const controlNames = within(panel)
        .queryAllByRole("button")
        .map((control) => `${control.getAttribute("aria-label") ?? ""} ${control.textContent ?? ""}`);
      expect(controlNames.some((text) => /modello|model|wiki|archivio|archive/i.test(text))).toBe(
        false,
      );
    }

    // No fourth section ever mounts.
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });
});

describe("ChatConsole without a workspace", () => {
  const NO_WORKSPACE = "Nessun workspace aperto";

  it("il tab Token dice che non c'è un workspace, mai uno skeleton perpetuo", async () => {
    respond(TODAY, CHAT_TOKENS);
    renderConsole({ activeTab: "tokens", workspaceId: null });

    expect(await screen.findByText(NO_WORKSPACE)).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("il tab Privacy dice che non c'è un workspace anche con un target rimasto", async () => {
    respond(TODAY, CHAT_TOKENS);
    renderConsole({ activeTab: "privacy", workspaceId: null, privacyTarget: TARGET });

    expect(await screen.findByText(NO_WORKSPACE)).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("il blocco MCP dice che non c'è un workspace, mai uno skeleton perpetuo", async () => {
    respond(TODAY, CHAT_TOKENS, undefined, ok([]), ADMIN);
    renderConsole({ activeTab: "skills", workspaceId: null });

    expect(await screen.findByText(SKILLS_TITLE)).toBeInTheDocument();
    expect(await screen.findByText(NO_WORKSPACE)).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { TemplatesPanel } from "@/components/settings/templates-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const LONG_PROMPT =
  "You are a legal assistant with a very long prompt that has to be truncated after eighty characters for the list view.";

const LEGAL = {
  id: "t1",
  slug: "legal",
  name: "Legal Case",
  description: "Legal work",
  icon: "⚖️",
  systemPrompt: LONG_PROMPT,
  skills: ["rag_search", "workspace_memory"],
  embeddingModel: null,
  isBuiltIn: true,
};

const MEDICAL = {
  ...LEGAL,
  id: "t2",
  slug: "medical",
  name: "Medical",
  icon: null,
  description: null,
  systemPrompt: "You are a medical assistant.",
  skills: ["rag_search"],
  isBuiltIn: true,
};

const CUSTOM_Z = {
  ...LEGAL,
  id: "t3",
  slug: "zeta",
  name: "Zeta",
  icon: "🧪",
  description: null,
  systemPrompt: "You are a zeta assistant.",
  isBuiltIn: false,
  skills: ["a", "b", "c", "d"],
};

const CUSTOM_A = {
  ...LEGAL,
  id: "t4",
  slug: "alfa",
  name: "Alfa",
  description: null,
  systemPrompt: "You are an alfa assistant.",
  isBuiltIn: false,
  skills: [],
};

interface Overrides {
  permissions?: string[];
  reply?: unknown;
  replyStatus?: number;
  meStatus?: number;
}

function meBody(permissions: string[]) {
  return {
    id: "u1",
    username: "anna",
    email: "a@b.it",
    firstName: "Anna",
    lastName: "Rossi",
    avatar: null,
    customInstructions: null,
    textSize: null,
    mustChangePassword: false,
    hasOnboarded: true,
    roles: [],
    permissions,
  };
}

function stubFetch(overrides: Overrides = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json(meBody(overrides.permissions ?? ["admin:settings"]), overrides.meStatus ?? 200),
      );
    }
    if (url.includes("/templates") && method === "GET") {
      return Promise.resolve(
        json(overrides.reply ?? [CUSTOM_Z, LEGAL, CUSTOM_A, MEDICAL], overrides.replyStatus ?? 200),
      );
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<TemplatesPanel />, { wrapper });
}

function templateGets() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/templates") && method === "GET";
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("TemplatesPanel", () => {
  it("senza admin:settings la sezione è riservata e non legge i modelli", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(/riservata agli amministratori/i)).toBeInTheDocument();
    expect(templateGets()).toHaveLength(0);
  });

  it("elenca predefiniti e personalizzati con icona, badge, prompt e skill", async () => {
    stubFetch();
    renderPanel();

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent("Legal Case");
    expect(rows[1]).toHaveTextContent("Medical");
    expect(rows[2]).toHaveTextContent("Alfa");
    expect(rows[3]).toHaveTextContent("Zeta");

    expect(screen.getAllByText("Predefinito")).toHaveLength(2);
    expect(screen.getAllByText("Personalizzato")).toHaveLength(2);
    expect(screen.getByText("legal")).toBeInTheDocument();
    expect(screen.getByText("Legal work")).toBeInTheDocument();
    expect(screen.getByText("📋")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
    expect(screen.getByText("workspace_memory")).toBeInTheDocument();

    const prompt = screen.getByTitle(LONG_PROMPT);
    expect(prompt).toHaveTextContent(/…/);

    // Only the first three skills are shown; the fourth is the "+1".
    expect(screen.getByText("a")).toBeInTheDocument();
    expect(screen.getByText("b")).toBeInTheDocument();
    expect(screen.getByText("c")).toBeInTheDocument();
    expect(screen.queryByText("d")).toBeNull();
  });

  it("un'icona vuota usa il fallback", async () => {
    stubFetch({ reply: [{ ...LEGAL, icon: "" }] });
    renderPanel();

    expect(await screen.findByText("📋")).toBeInTheDocument();
  });

  it("non produce chiavi duplicate con skill ripetute", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    stubFetch({ reply: [{ ...LEGAL, skills: ["dup", "dup", "dup", "dup"] }] });
    renderPanel();

    expect(await screen.findAllByText("dup")).toHaveLength(3);
    const duplicateWarning = errorSpy.mock.calls.find(([message]) =>
      String(message).includes("same key"),
    );
    expect(duplicateWarning).toBeUndefined();
    errorSpy.mockRestore();
  });

  it("tronca per code point, senza spezzare un'emoji", async () => {
    const withEmoji = `${"a".repeat(79)}😀b`;
    stubFetch({ reply: [{ ...LEGAL, systemPrompt: withEmoji }] });
    renderPanel();

    const prompt = await screen.findByTitle(withEmoji);
    expect(prompt.textContent).toContain("😀");
    expect(prompt.textContent).toContain("…");
  });

  it("con più righe illeggibili usa il plurale giusto", async () => {
    stubFetch({ reply: [{ name: "r1" }, { name: "r2" }] });
    renderPanel();

    expect(await screen.findByText(/Il server ha elencato 2 modelli/i)).toBeInTheDocument();
  });

  it("un catalogo vuoto dice che non c'è nulla, non che non si sa leggere", async () => {
    stubFetch({ reply: [] });
    renderPanel();

    expect(await screen.findByText(/Nessun modello di settore installato/i)).toBeInTheDocument();
    expect(screen.queryByText(/non so leggere/i)).toBeNull();
  });

  it("una risposta illeggibile non diventa «nessun modello installato»", async () => {
    stubFetch({ reply: { templates: [] } });
    renderPanel();

    expect(await screen.findByText(/non so leggere/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nessun modello di settore installato/i)).toBeNull();
  });

  it("se nessuna riga è leggibile lo dice, senza fingere un catalogo vuoto", async () => {
    stubFetch({ reply: [{ name: "rotto" }] });
    renderPanel();

    expect(await screen.findByText(/Il server ha elencato 1 modello/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nessun modello di settore installato/i)).toBeNull();
  });

  it("tiene le righe valide e dice quante ne ha omesse", async () => {
    stubFetch({ reply: [LEGAL, { name: "rotto" }] });
    renderPanel();

    expect(await screen.findByText("Legal Case")).toBeInTheDocument();
    expect(screen.getByText(/Voci non leggibili omesse: 1/i)).toBeInTheDocument();
  });

  it("i predefiniti sono di sola lettura, i personalizzati hanno le azioni", async () => {
    stubFetch();
    renderPanel();

    expect(
      await screen.findByText(/predefiniti sono il catalogo di partenza e non si modificano/i),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Sola lettura")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Modifica Legal Case/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Elimina Legal Case/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Modifica Zeta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Elimina Zeta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nuovo modello" })).toBeInTheDocument();
  });

  it("un errore di lettura offre di riprovare", async () => {
    stubFetch({ replyStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere i modelli di settore/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  });

  it("un profilo in errore non si confonde con un problema dei modelli", async () => {
    stubFetch({ meStatus: 500 });
    renderPanel();

    expect(
      await screen.findByText(/Non è stato possibile leggere il tuo profilo/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(screen.queryByText(/modelli di settore/i)).toBeNull();
  });
});

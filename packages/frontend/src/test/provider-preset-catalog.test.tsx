// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ProviderPresetCatalog } from "@/components/settings/provider-preset-catalog";
import { setToken } from "@/lib/auth-token";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (message: string) => toastSuccess(message),
    error: (message: string) => toastError(message),
  },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const fail = (status: number, body: unknown) =>
  ({
    ok: false,
    status,
    statusText: "Error",
    json: async () => body,
  }) as Response;

/** The wire shape of the catalog: every row is the untrusted input. */
function presets() {
  return [
    {
      id: "deepseek",
      slug: "deepseek",
      name: "DeepSeek",
      type: "openai",
      baseUrl: "https://api.deepseek.com",
      defaultModel: "deepseek-chat",
      authMethod: "bearer",
      docsUrl: "https://api-docs.deepseek.com/",
      requiresOAuth: false,
      category: "OpenAI-compatible",
      description: "Modelli chat DeepSeek",
      isInstalled: false,
      supported: true,
      verification: {
        date: "2026-11-27",
        source: "https://api-docs.deepseek.com/quick_start/pricing",
        method: "doc",
        stale: false,
      },
    },
    {
      id: "lmstudio",
      slug: "lmstudio",
      name: "LM Studio",
      type: "openai",
      baseUrl: "http://llmster:1234/v1",
      defaultModel: null,
      authMethod: "none",
      docsUrl: "https://lmstudio.ai/docs/openai-api",
      requiresOAuth: false,
      category: "Local",
      description: "Server locale",
      isInstalled: false,
      supported: true,
      verification: {
        date: "2026-01-01",
        source: "https://lmstudio.ai/docs/api/openai-api",
        method: "doc",
        stale: true,
      },
    },
    {
      id: "xiaomi-mimo",
      slug: "xiaomi-mimo",
      name: "Xiaomi MiMo",
      type: "xiaomi",
      baseUrl: "https://api.xiaomi.com/mimo/v1",
      defaultModel: "mimo-7b",
      authMethod: "bearer",
      docsUrl: "https://www.xiaomi.com/mimo",
      requiresOAuth: false,
      category: "Native",
      description: "Modello nativo",
      isInstalled: false,
      supported: true,
      verification: null,
    },
    {
      id: "github-copilot",
      slug: "github-copilot",
      name: "GitHub Copilot",
      type: "openai",
      baseUrl: null,
      defaultModel: null,
      authMethod: "oauth",
      docsUrl: "https://docs.github.com/copilot",
      requiresOAuth: true,
      category: "OAuth (manual)",
      description: "Solo configurazione manuale",
      isInstalled: false,
      supported: true,
      verification: null,
    },
    {
      id: "mistral",
      slug: "mistral",
      name: "Mistral",
      type: "openai",
      baseUrl: "https://api.mistral.ai/v1",
      defaultModel: "mistral-large-latest",
      authMethod: "bearer",
      docsUrl: "https://docs.mistral.ai/",
      requiresOAuth: false,
      category: "OpenAI-compatible",
      description: "Modelli Mistral",
      isInstalled: true,
      supported: true,
      verification: {
        date: "2026-10-30",
        source: "https://docs.mistral.ai/",
        method: "probe",
        stale: false,
      },
    },
    {
      id: "codex",
      slug: "codex",
      name: "OpenAI Codex",
      type: "openai",
      baseUrl: "https://chatgpt.com/backend-api/codex",
      defaultModel: null,
      authMethod: "bearer",
      docsUrl: "https://platform.openai.com/docs/codex",
      requiresOAuth: false,
      category: "OpenAI-compatible",
      description: "Harness con auth ChatGPT",
      isInstalled: false,
      supported: false,
      verification: {
        date: "2026-11-27",
        source: "https://platform.openai.com/docs/codex",
        method: "doc",
        stale: false,
      },
    },
    {
      id: "nous-portal",
      slug: "nous-portal",
      name: "Nous Portal",
      type: "openai",
      baseUrl: "https://inference.nousportal.com/v1",
      defaultModel: null,
      authMethod: "bearer",
      docsUrl: null,
      requiresOAuth: false,
      category: "OpenAI-compatible",
      description: "Nessuna fonte di prima parte",
      isInstalled: false,
      supported: true,
      verification: {
        date: "2026-10-01",
        source: "https://nousresearch.com",
        method: "doc",
        stale: true,
      },
    },
  ];
}

type Handler = (url: string, init: RequestInit) => Promise<Response> | undefined;

function renderCatalog(handler: Handler = () => undefined) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/provider-presets") return ok(presets());
    return ok({});
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<ProviderPresetCatalog open onOpenChange={() => {}} />, { wrapper });
}

async function card(name: string): Promise<HTMLElement> {
  const node = await screen.findByText(name);
  const item = node.closest("li");
  if (!item) throw new Error(`no card for ${name}`);
  return item;
}

describe("ProviderPresetCatalog", () => {
  it("mostra nome, tipo, modello predefinito e stato installato", async () => {
    renderCatalog();

    const mistral = await card("Mistral");
    expect(within(mistral).getByText("openai")).toBeInTheDocument();
    expect(within(mistral).getByText("Modello predefinito: mistral-large-latest")).toBeInTheDocument();
    // The badge (a div) and the disabled button both read "Installato".
    expect(within(mistral).getByText("Installato", { selector: "div" })).toBeInTheDocument();
    expect(within(mistral).getByRole("button", { name: "Installato" })).toBeDisabled();

    const deepseek = await card("DeepSeek");
    expect(within(deepseek).getByText("https://api.deepseek.com")).toBeInTheDocument();
    expect(within(deepseek).queryByText("Installato")).toBeNull();
  });

  it("le categorie restringono l'elenco e Tutti lo ripristina", async () => {
    renderCatalog();
    await card("DeepSeek");

    fireEvent.click(screen.getByRole("button", { name: "Nativo" }));
    expect(screen.getByText("Xiaomi MiMo")).toBeInTheDocument();
    expect(screen.queryByText("DeepSeek")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tutti" }));
    expect(await screen.findByText("DeepSeek")).toBeInTheDocument();
    expect(screen.getByText("Xiaomi MiMo")).toBeInTheDocument();
  });

  it("la ricerca restringe per nome", async () => {
    renderCatalog();
    await card("DeepSeek");

    fireEvent.change(screen.getByLabelText("Cerca provider…"), {
      target: { value: "xiaomi" },
    });
    expect(screen.getByText("Xiaomi MiMo")).toBeInTheDocument();
    expect(screen.queryByText("DeepSeek")).toBeNull();
  });

  it("un preset OAuth mostra solo il link alla documentazione, mai Installa", async () => {
    renderCatalog();
    const copilot = await card("GitHub Copilot");

    expect(within(copilot).getByText("Configurazione manuale")).toBeInTheDocument();
    const docs = within(copilot).getByRole("link", { name: "Documentazione" });
    expect(docs).toHaveAttribute("href", "https://docs.github.com/copilot");
    expect(docs).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(copilot).queryByRole("button", { name: "Installa" })).toBeNull();
  });

  it("un preset con chiave la chiede inline e la invia una sola volta", async () => {
    renderCatalog((url, init) =>
      url === "/api/provider-presets/deepseek/install" && init.method === "POST"
        ? Promise.resolve(ok({ id: "p1" }, 201))
        : undefined,
    );
    const deepseek = await card("DeepSeek");

    fireEvent.click(within(deepseek).getByRole("button", { name: "Installa" }));
    const keyInput = within(deepseek).getByLabelText("Chiave API");
    expect(keyInput).toHaveAttribute("type", "password");

    fireEvent.change(keyInput, { target: { value: "  sk-test  " } });
    const keyRow = keyInput.parentElement as HTMLElement;
    fireEvent.click(within(keyRow).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === "/api/provider-presets/deepseek/install"),
      ).toBe(true),
    );
    const call = fetchMock.mock.calls.find(
      ([url]) => url === "/api/provider-presets/deepseek/install",
    );
    expect(JSON.parse(String((call?.[1] as RequestInit | undefined)?.body))).toEqual({ apiKey: "sk-test" });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("DeepSeek installato correttamente."));
  });

  it("un preset senza chiave si installa subito con un corpo vuoto", async () => {
    renderCatalog((url, init) =>
      url === "/api/provider-presets/lmstudio/install" && init.method === "POST"
        ? Promise.resolve(ok({ id: "p2" }, 201))
        : undefined,
    );
    const lmstudio = await card("LM Studio");

    fireEvent.click(within(lmstudio).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === "/api/provider-presets/lmstudio/install"),
      ).toBe(true),
    );
    const call = fetchMock.mock.calls.find(
      ([url]) => url === "/api/provider-presets/lmstudio/install",
    );
    expect(JSON.parse(String((call?.[1] as RequestInit | undefined)?.body))).toEqual({});
    expect(screen.queryByLabelText("Chiave API")).toBeNull();
  });

  it("un 409 spiega che il nome è già in uso", async () => {
    renderCatalog((url, init) =>
      url === "/api/provider-presets/lmstudio/install" && init.method === "POST"
        ? Promise.resolve(fail(409, { error: "Provider with this name already exists" }))
        : undefined,
    );
    const lmstudio = await card("LM Studio");

    fireEvent.click(within(lmstudio).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Esiste già un provider con questo nome."),
    );
  });

  it("un 422 spiega che il provider OAuth va configurato a mano", async () => {
    renderCatalog((url, init) =>
      url === "/api/provider-presets/lmstudio/install" && init.method === "POST"
        ? Promise.resolve(
            fail(422, { error: "OAuth provider — manual configuration required" }),
          )
        : undefined,
    );
    const lmstudio = await card("LM Studio");

    fireEvent.click(within(lmstudio).getByRole("button", { name: "Installa" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Provider OAuth: configurazione manuale necessaria. Vedi il link alla documentazione.",
      ),
    );
  });

  it("un errore di lettura offre Riprova", async () => {
    let attempts = 0;
    renderCatalog((url) => {
      if (url !== "/api/provider-presets") return undefined;
      attempts += 1;
      if (attempts === 1) return Promise.resolve(fail(500, { error: "Internal server error" }));
      return Promise.resolve(ok(presets()));
    });

    expect(
      await screen.findByText("Non è stato possibile leggere il catalogo."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByText("DeepSeek")).toBeInTheDocument();
  });

  it("catalogo vuoto e nessuna corrispondenza restano due stati distinti", async () => {
    renderCatalog((url) => (url === "/api/provider-presets" ? Promise.resolve(ok([])) : undefined));
    expect(await screen.findByText("Il catalogo è vuoto.")).toBeInTheDocument();
    expect(screen.queryByText("Nessun provider corrisponde alla ricerca.")).toBeNull();
  });

  it("una ricerca senza risultati non è un catalogo vuoto", async () => {
    renderCatalog();
    await card("DeepSeek");

    fireEvent.change(screen.getByLabelText("Cerca provider…"), {
      target: { value: "zzz-niente" },
    });
    expect(
      screen.getByText("Nessun provider corrisponde alla ricerca."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Il catalogo è vuoto.")).toBeNull();
  });

  // ===== Phase 257 — verification row =====

  it("una verifica fresca mostra data ISO, metodo e link alla fonte", async () => {
    renderCatalog();
    const deepseek = await card("DeepSeek");

    expect(within(deepseek).getByText("Verificato il 2026-11-27")).toBeInTheDocument();
    expect(within(deepseek).getByText("documentazione")).toBeInTheDocument();

    const source = within(deepseek).getByRole("link", { name: "Fonte — DeepSeek" });
    expect(source).toHaveAttribute(
      "href",
      "https://api-docs.deepseek.com/quick_start/pricing",
    );
    expect(source).toHaveAttribute("rel", "noopener noreferrer");
    expect(source).toHaveAttribute(
      "title",
      "https://api-docs.deepseek.com/quick_start/pricing",
    );
  });

  it("una verifica scaduta cambia il testo e non dichiara «Verificato»", async () => {
    renderCatalog();
    const lmstudio = await card("LM Studio");

    expect(within(lmstudio).getByText("Ultima verifica: 2026-01-01")).toBeInTheDocument();
    expect(within(lmstudio).queryByText(/Verificato/)).toBeNull();
  });

  it("una verifica assente rende la riga onesta, senza link", async () => {
    renderCatalog();
    const xiaomi = await card("Xiaomi MiMo");

    expect(within(xiaomi).getByText("Nessuna verifica registrata")).toBeInTheDocument();
    expect(within(xiaomi).queryByRole("link", { name: "Fonte — Xiaomi MiMo" })).toBeNull();
  });

  // todo 2026-11-29 (257 WR-04): with 17 presets every source link used to be
  // named "Fonte" — a screen reader could not tell DeepSeek's source from
  // LM Studio's. The visible text stays the prefix of the accessible name
  // (WCAG 2.5.3).
  it("ogni link «Fonte» ha un nome accessibile distinto per preset", async () => {
    renderCatalog();
    const deepseek = await card("DeepSeek");
    const lmstudio = await card("LM Studio");

    const deepseekSource = within(deepseek).getByRole("link", { name: "Fonte — DeepSeek" });
    const lmstudioSource = within(lmstudio).getByRole("link", { name: "Fonte — LM Studio" });

    expect(deepseekSource).not.toBe(lmstudioSource);
    expect(deepseekSource).toHaveAccessibleName("Fonte — DeepSeek");
    expect(lmstudioSource).toHaveAccessibleName("Fonte — LM Studio");
  });

  it("la riga di verifica precede baseUrl nella colonna testo", async () => {
    renderCatalog();
    const deepseek = await card("DeepSeek");

    const verificationRow = within(deepseek).getByText("Verificato il 2026-11-27");
    const baseUrl = within(deepseek).getByText("https://api.deepseek.com");
    expect(
      verificationRow.compareDocumentPosition(baseUrl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("una fonte non http non diventa un link (nessun segmento «Fonte»)", async () => {
    const deepseekRow = presets()[0]!;
    renderCatalog((url) =>
      url === "/api/provider-presets"
        ? Promise.resolve(
            ok([
              {
                ...deepseekRow,
                verification: {
                  date: "2026-11-27",
                  source: "javascript:alert(1)",
                  method: "doc",
                  stale: false,
                },
              },
            ]),
          )
        : undefined,
    );
    const deepseek = await card("DeepSeek");

    expect(within(deepseek).getByText("Verificato il 2026-11-27")).toBeInTheDocument();
    expect(within(deepseek).queryByRole("link", { name: "Fonte — DeepSeek" })).toBeNull();
  });

  it("un payload senza verification resta fail-closed: «Nessuna verifica registrata»", async () => {
    const partial = { ...presets()[0]! } as Record<string, unknown>;
    delete partial["supported"];
    delete partial["verification"];
    renderCatalog((url) =>
      url === "/api/provider-presets" ? Promise.resolve(ok([partial])) : undefined,
    );
    const deepseek = await card("DeepSeek");

    expect(within(deepseek).getByText("Nessuna verifica registrata")).toBeInTheDocument();
    expect(within(deepseek).getByText("Non supportato")).toBeInTheDocument();
    expect(within(deepseek).getByRole("button", { name: "Installa" })).toBeDisabled();
  });

  // ===== Phase 257 — supported/stale/install =====

  describe("Phase 257 — supported/stale/install", () => {
    it("un preset non supportato porta il badge, il title sul wrapper e non apre il campo chiave", async () => {
      renderCatalog();
      const codex = await card("OpenAI Codex");

      expect(within(codex).getByText("Non supportato")).toBeInTheDocument();
      const install = within(codex).getByRole("button", { name: "Installa" });
      expect(install).toBeDisabled();
      expect(install.closest("span")).toHaveAttribute(
        "title",
        "Questo preset non è installabile: il catalogo non può confermare che funzioni come dichiarato. Vedi la descrizione.",
      );
      // todo 2026-11-29 (257 WR-05): the reason must reach keyboard and screen
      // reader users, not only a pointer hover on a non-focusable span. The
      // wrapper points at a real sr-only node that carries the phrase.
      const wrapper = install.closest("span") as HTMLElement;
      const describedBy = wrapper.getAttribute("aria-describedby");
      expect(describedBy).toBe("unsupported-codex");
      expect(document.getElementById(describedBy as string)).toHaveTextContent(
        "Questo preset non è installabile: il catalogo non può confermare che funzioni come dichiarato. Vedi la descrizione.",
      );

      fireEvent.click(install);
      expect(within(codex).queryByLabelText("Chiave API")).toBeNull();
    });

    it("un preset scaduto ma supportato mostra «Da riverificare» e resta installabile", async () => {
      renderCatalog();
      const nous = await card("Nous Portal");

      expect(within(nous).getByText("Da riverificare")).toBeInTheDocument();
      expect(within(nous).queryByText("Non supportato")).toBeNull();
      expect(within(nous).getByRole("button", { name: "Installa" })).toBeEnabled();
    });

    it("un preset supportato e fresco non mostra nessuno dei due badge", async () => {
      renderCatalog();
      const deepseek = await card("DeepSeek");

      expect(within(deepseek).queryByText("Non supportato")).toBeNull();
      expect(within(deepseek).queryByText("Da riverificare")).toBeNull();
    });

    it("un 422 con codice unsupported usa la copy dedicata, non quella OAuth", async () => {
      renderCatalog((url, init) =>
        url === "/api/provider-presets/deepseek/install" && init.method === "POST"
          ? Promise.resolve(fail(422, { error: { message: "x", code: "unsupported" } }))
          : undefined,
      );
      const deepseek = await card("DeepSeek");

      fireEvent.click(within(deepseek).getByRole("button", { name: "Installa" }));
      const keyInput = within(deepseek).getByLabelText("Chiave API");
      fireEvent.change(keyInput, { target: { value: "sk-test" } });
      fireEvent.click(
        within(keyInput.parentElement as HTMLElement).getByRole("button", { name: "Installa" }),
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Questo preset è marcato come non supportato e non può essere installato. Vedi la descrizione.",
        ),
      );
    });
  });

  // ===== Phase 257 — state matrix =====

  describe("Phase 257 — state matrix", () => {
    it("lo stato di caricamento è lo skeleton role=status e i campi restano interattivi", () => {
      renderCatalog((url) =>
        url === "/api/provider-presets" ? new Promise<Response>(() => {}) : undefined,
      );

      expect(screen.getByRole("status")).toBeInTheDocument();
      expect(screen.getByLabelText("Cerca provider…")).toBeEnabled();
    });

    it("il bottone in stato pending è disabilitato e mostra l'etichetta di installazione", async () => {
      renderCatalog((url, init) =>
        url === "/api/provider-presets/lmstudio/install" && init.method === "POST"
          ? new Promise<Response>(() => {})
          : undefined,
      );
      const lmstudio = await card("LM Studio");

      fireEvent.click(within(lmstudio).getByRole("button", { name: "Installa" }));

      await waitFor(() =>
        expect(within(lmstudio).getByRole("button", { name: "Installazione…" })).toBeDisabled(),
      );
    });

    it("il dialog scorre entro max-h-[85vh] e la riga dei badge va a capo", async () => {
      renderCatalog();
      const deepseek = await card("DeepSeek");

      const dialog = screen.getByRole("dialog");
      expect(dialog.className).toContain("max-h-[85vh]");
      expect(dialog.className).toContain("overflow-y-auto");

      const badgeRow = within(deepseek).getByText("DeepSeek").closest("div");
      expect(badgeRow?.className).toContain("flex-wrap");
    });

    it("una lista di un preset e una di cinque usano la stessa card <li>", async () => {
      renderCatalog((url) =>
        url === "/api/provider-presets" ? Promise.resolve(ok([presets()[0]!])) : undefined,
      );
      const single = await screen.findByText("DeepSeek");
      const oneCard = single.closest("li");
      expect(oneCard).not.toBeNull();
      expect(oneCard!.className).toContain("rounded-lg");
      cleanup();

      renderCatalog((url) =>
        url === "/api/provider-presets" ? Promise.resolve(ok(presets().slice(0, 5))) : undefined,
      );
      await screen.findByText("DeepSeek");
      const cards = screen.getAllByRole("listitem");
      expect(cards).toHaveLength(5);
      for (const item of cards) {
        expect(item.tagName).toBe("LI");
        expect(item.className).toContain("rounded-lg");
      }
    });

    it("una key digitata e abbandonata viene azzerata alla chiusura della riga", async () => {
      renderCatalog();
      const deepseek = await card("DeepSeek");

      fireEvent.click(within(deepseek).getByRole("button", { name: "Installa" }));
      fireEvent.change(within(deepseek).getByLabelText("Chiave API"), {
        target: { value: "sk-abbandonata" },
      });
      fireEvent.click(within(deepseek).getByRole("button", { name: "Annulla" }));
      expect(within(deepseek).queryByLabelText("Chiave API")).toBeNull();

      fireEvent.click(within(deepseek).getByRole("button", { name: "Installa" }));
      expect(within(deepseek).getByLabelText("Chiave API")).toHaveValue("");
    });
  });

  // ===== Phase 257 — autofill suppression (PROV-03) =====

  describe("Phase 257 — autofill suppression (PROV-03)", () => {
    const ANTI_AUTOFILL: ReadonlyArray<[string, string]> = [
      ["data-1p-ignore", "true"],
      ["data-bwignore", "true"],
      ["data-lpignore", "true"],
      ["data-form-type", "other"],
      ["data-protonpass-ignore", "true"],
    ];

    function expectAntiAutofill(
      field: HTMLElement,
      type: string,
      autocomplete: string,
      name: string,
    ) {
      expect(field).toHaveAttribute("type", type);
      expect(field).toHaveAttribute("autocomplete", autocomplete);
      expect(field).toHaveAttribute("name", name);
      for (const [attribute, value] of ANTI_AUTOFILL) {
        expect(field).toHaveAttribute(attribute, value);
      }
    }

    it("la ricerca porta gli otto segnali anti-autofill", async () => {
      renderCatalog();
      await card("DeepSeek");

      expectAntiAutofill(
        screen.getByLabelText("Cerca provider…"),
        "search",
        "off",
        "provider-catalog-search",
      );
    });

    it("il campo API key porta gli otto segnali e li conserva dopo due aperture", async () => {
      renderCatalog();
      const deepseek = await card("DeepSeek");

      for (let cycle = 0; cycle < 2; cycle += 1) {
        fireEvent.click(within(deepseek).getByRole("button", { name: "Installa" }));
        const key = within(deepseek).getByLabelText("Chiave API");
        expectAntiAutofill(key, "password", "new-password", "provider-catalog-api-key");

        fireEvent.change(key, { target: { value: `sk-cycle-${cycle}` } });
        fireEvent.click(
          within(key.parentElement as HTMLElement).getByRole("button", { name: "Annulla" }),
        );
        expect(within(deepseek).queryByLabelText("Chiave API")).toBeNull();
      }
    });
  });

});

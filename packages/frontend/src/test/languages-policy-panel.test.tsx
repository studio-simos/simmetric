// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { LanguagesPolicyPanel } from "@/components/settings/languages-policy-panel";
import { LanguagesSettingsPanel } from "@/components/settings/languages-settings-panel";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";
import { UI_LANGUAGES } from "@/lib/ui-language";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: toastSuccess, error: vi.fn(), warning: vi.fn() },
}));

const ALL_CODES = UI_LANGUAGES.map((language) => language.code);

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
  envOverridden?: boolean;
}

interface Policy {
  enabledLanguages: string[];
  defaultUiLanguage: string;
}

interface Scenario {
  permissions?: string[];
  entries?: Entry[];
  authConfig?: Policy;
  putStatus?: number;
  putEcho?: Policy;
  deferPut?: boolean;
  settingsStatus?: number;
  authConfigStatus?: number;
  meStatus?: number;
}

const DEFAULT_POLICY: Policy = { enabledLanguages: ALL_CODES, defaultUiLanguage: "it" };

function entriesFor(policy: Policy): Entry[] {
  return [
    { key: "UI_LANGUAGES_ENABLED", value: policy.enabledLanguages.join(",") },
    { key: "UI_DEFAULT_LANGUAGE", value: policy.defaultUiLanguage },
  ];
}

// Mutable server state: a successful PUT lands the echo, and the subsequent
// refetches (systemSettings + authConfig are both invalidated) see it. That is
// the real server's behaviour, not a test shortcut.
let currentAuth: Policy = DEFAULT_POLICY;
let currentEntries: Entry[] = entriesFor(DEFAULT_POLICY);
let releasePut: ((response: Response) => void) | undefined;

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

function stubFetch(overrides: Scenario = {}) {
  currentAuth = overrides.authConfig ?? DEFAULT_POLICY;
  currentEntries = overrides.entries ?? entriesFor(DEFAULT_POLICY);
  releasePut = undefined;

  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json(meBody(overrides.permissions ?? ["admin:settings"]), overrides.meStatus ?? 200),
      );
    }
    if (url.endsWith("/auth/auth-config")) {
      return Promise.resolve(json(currentAuth, overrides.authConfigStatus ?? 200));
    }
    if (url.includes("/system/settings/languages") && method === "PUT") {
      const status = overrides.putStatus ?? 200;
      if (status >= 400) return Promise.resolve(json({ error: "refused" }, status));
      if (overrides.deferPut) {
        return new Promise<Response>((resolve) => {
          releasePut = resolve;
        });
      }
      const echo = overrides.putEcho ?? currentAuth;
      currentAuth = echo;
      currentEntries = entriesFor(echo);
      return Promise.resolve(json(echo));
    }
    if (url.includes("/system/settings") && method === "GET") {
      return Promise.resolve(json(currentEntries, overrides.settingsStatus ?? 200));
    }
    return Promise.resolve(json({}));
  });
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

function renderPolicy(): QueryClient {
  const client = newClient();
  render(<LanguagesPolicyPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function renderWrapper(): QueryClient {
  const client = newClient();
  render(<LanguagesSettingsPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function puts(): [string, RequestInit][] {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  ) as [string, RequestInit][];
}

const saveButton = () => screen.getByRole("button", { name: "Salva le lingue" });

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => vi.unstubAllGlobals());

describe("LanguagesPolicyPanel", () => {
  it("un non-admin non vede la sezione policy né alcun radio personale", async () => {
    stubFetch({ permissions: [] });
    renderWrapper();

    // Let the permission read settle before asserting the section is empty.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me")),
      ).toBe(true),
    );

    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    expect(screen.queryByText("Lingue dell'istanza")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);
  });

  it("un admin vede 8 checkbox e il selettore predefinito elenca solo le lingue abilitate", async () => {
    stubFetch({
      permissions: ["admin:settings"],
      entries: entriesFor({ enabledLanguages: ["it", "fr"], defaultUiLanguage: "it" }),
      authConfig: { enabledLanguages: ["it", "fr"], defaultUiLanguage: "it" },
    });
    renderWrapper();

    expect(await screen.findByText("Lingue dell'istanza")).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(8);
    expect(screen.getByRole("checkbox", { name: "Italiano" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "English" })).not.toBeChecked();

    fireEvent.click(screen.getByRole("combobox"));
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Italiano", "Français"]);
  });

  it("l'ultima lingua abilitata non è deselezionabile e la nota è presente", async () => {
    stubFetch({
      entries: entriesFor({ enabledLanguages: ["it"], defaultUiLanguage: "it" }),
      authConfig: { enabledLanguages: ["it"], defaultUiLanguage: "it" },
    });
    renderPolicy();

    const italiano = await screen.findByRole("checkbox", { name: "Italiano" });
    expect(italiano).toBeDisabled();
    expect(italiano).toHaveAttribute("aria-describedby", "ui-language-policy-last-note");
    expect(screen.getByText("Almeno una lingua deve restare abilitata.")).toBeInTheDocument();
    // The other rows stay available, so a second language can be re-enabled.
    expect(screen.getByRole("checkbox", { name: "English" })).not.toBeDisabled();
  });

  it("togliere il default lo sposta sulla prima abilitata e mostra la nota", async () => {
    stubFetch();
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    // A non-default removal is silent.
    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));
    expect(screen.queryByText(/La lingua predefinita è passata/)).toBeNull();

    // Removing the current default moves it to the first still-enabled code.
    fireEvent.click(screen.getByRole("checkbox", { name: "Italiano" }));
    expect(
      await screen.findByText(/La lingua predefinita è passata a English/),
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveTextContent("English");
  });

  it("la nota dello spostamento resta finché il default non torna disponibile", async () => {
    stubFetch();
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    fireEvent.click(screen.getByRole("checkbox", { name: "Italiano" }));
    expect(
      await screen.findByText(/La lingua predefinita è passata a English/),
    ).toBeInTheDocument();

    // An unrelated toggle must not erase the note while the default stays moved.
    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));
    expect(screen.getByText(/La lingua predefinita è passata a English/)).toBeInTheDocument();

    // Re-enabling the language the default moved away from makes the note obsolete.
    fireEvent.click(screen.getByRole("checkbox", { name: "Italiano" }));
    await waitFor(() =>
      expect(screen.queryByText(/La lingua predefinita è passata/)).toBeNull(),
    );
  });

  it("il conteggio dell'anteprima usa il totale UI_LANGUAGES e cambia col toggle", async () => {
    stubFetch();
    renderPolicy();

    expect(
      await screen.findByText(`${ALL_CODES.length} di ${ALL_CODES.length} lingue abilitate`),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "English" }));

    expect(
      await screen.findByText(`${ALL_CODES.length - 1} di ${ALL_CODES.length} lingue abilitate`),
    ).toBeInTheDocument();
  });

  it("con il form pulito l'anteprima legge la policy pubblica di auth-config", async () => {
    stubFetch({ authConfig: { enabledLanguages: ["it", "de"], defaultUiLanguage: "de" } });
    renderPolicy();

    expect(await screen.findByText("2 di 8 lingue abilitate")).toBeInTheDocument();
    const group = await screen.findByRole("group", { name: "Lingue offerte dall'istanza" });
    expect(within(group).getByText("Italiano")).not.toHaveAttribute("aria-current");
    expect(within(group).getByText("Deutsch")).toHaveAttribute("aria-current", "true");
    expect(within(group).queryByText("English")).toBeNull();
    // A static list, never a combobox that accepts clicks and reaches nothing.
    expect(within(group).queryByRole("combobox")).toBeNull();
  });

  it("con modifiche pendenti l'anteprima mostra la bozza, non auth-config", async () => {
    stubFetch({ authConfig: { enabledLanguages: ["it", "de"], defaultUiLanguage: "de" } });
    renderPolicy();
    await screen.findByText("2 di 8 lingue abilitate");

    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));

    expect(await screen.findByText("7 di 8 lingue abilitate")).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Lingue offerte dall'istanza" });
    expect(within(group).queryByText("Français")).toBeNull();
    expect(within(group).getByText("Italiano")).toHaveAttribute("aria-current", "true");
  });

  it("una chiave definita dall'ambiente mostra la nota e lascia il controllo abilitato", async () => {
    stubFetch({
      entries: [
        { key: "UI_LANGUAGES_ENABLED", value: "it,en", envOverridden: true },
        { key: "UI_DEFAULT_LANGUAGE", value: "it" },
      ],
      authConfig: { enabledLanguages: ["it", "en"], defaultUiLanguage: "it" },
    });
    renderPolicy();

    const italiano = await screen.findByRole("checkbox", { name: "Italiano" });
    expect(screen.getByText(/definita anche dalle variabili d'ambiente/)).toBeInTheDocument();
    // A saved row wins over ENV: the control stays enabled, never readOnly.
    expect(italiano).not.toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "English" })).not.toBeDisabled();
  });

  it("un 400 spiega che la selezione non è valida", async () => {
    stubFetch({ putStatus: 400 });
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));
    fireEvent.click(saveButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(/La selezione non è valida/);
  });

  it("un 403 si legge come permesso mancante", async () => {
    stubFetch({ putStatus: 403 });
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));
    fireEvent.click(saveButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(/riservata agli amministratori/);
  });

  it("un salvataggio riuscito mostra l'echo del server e il toast", async () => {
    stubFetch({ putEcho: { enabledLanguages: ["it", "de"], defaultUiLanguage: "de" } });
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));
    await screen.findByText("7 di 8 lingue abilitate");
    fireEvent.click(saveButton());

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Lingue salvate."));
    expect(await screen.findByText("2 di 8 lingue abilitate")).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Lingue offerte dall'istanza" });
    expect(within(group).getByText("Deutsch")).toHaveAttribute("aria-current", "true");

    // The whole policy is sent, never an organizationId (D-08).
    const call = puts()[0];
    expect(call).toBeDefined();
    const body = JSON.parse(String(call![1].body)) as Record<string, unknown>;
    expect(body).toEqual({
      enabledLanguages: ["it", "en", "es", "de", "pt", "ru", "zh"],
      defaultUiLanguage: "it",
    });
    expect(body).not.toHaveProperty("organizationId");
  });

  it("salvare un form pulito non invia nulla e lo dice", async () => {
    stubFetch();
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    fireEvent.click(saveButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("Nessuna modifica da salvare.");
    expect(puts()).toHaveLength(0);
  });

  it("il pulsante di salvataggio è disabilitato mentre la richiesta è in volo", async () => {
    stubFetch({ deferPut: true });
    renderPolicy();
    await screen.findByText("Lingue dell'istanza");

    fireEvent.click(screen.getByRole("checkbox", { name: "Français" }));
    const button = saveButton();
    fireEvent.click(button);

    await waitFor(() => expect(button).toBeDisabled());
    releasePut?.(json({ enabledLanguages: ALL_CODES, defaultUiLanguage: "it" }));
    await waitFor(() => expect(button).not.toBeDisabled());
  });
});

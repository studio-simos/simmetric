// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { TwoFactorPolicyPanel } from "@/components/settings/two-factor-policy-panel";
import { TwoFactorPolicySettingsPanel } from "@/components/settings/two-factor-policy-settings-panel";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn(), warning: vi.fn() },
}));

const TITLE = "Policy due fattori";
const OPTIONAL_LABEL = "Facoltativa";
const INSTANCE_LABEL = "Obbligatoria per tutti";
const ROLES_LABEL = "Obbligatoria per ruoli selezionati";
const DEFAULT_BADGE = "Predefinita";
const ROLES_GROUP_LABEL = "Ruoli obbligati a usare l'autenticazione a due fattori";
const EMPTY_SELECTION = "Seleziona almeno un ruolo oppure scegli un'altra opzione.";
const NO_ROLES = "Non esistono ancora ruoli. Crea prima un ruolo oppure scegli un'altra opzione.";
const ROLES_LOAD_ERROR = "Impossibile caricare i ruoli.";
const ENV_NOTE =
  "Questa impostazione è definita anche dalle variabili d'ambiente; una scelta salvata qui prevale.";
const SAVE = "Salva la policy due fattori";
const SAVED = "Policy due fattori salvata.";
const INVALID = "La policy selezionata non è valida.";
const ADMIN_ONLY = "Questa sezione è riservata agli amministratori.";
const SAVE_ERROR = "Impossibile salvare la policy due fattori. Riprova.";
const LOAD_ERROR = "Impossibile leggere l'impostazione della policy due fattori.";

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
  envOverridden?: boolean;
}

interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  isDefault?: boolean;
  permissions?: string[];
  menuSections?: string[];
}

const ROLE_A: RoleRow = { id: "a-role", name: "Alpha", description: "Primo ruolo" };
const ROLE_B: RoleRow = { id: "b-role", name: "Beta", description: null };
const ROLE_C: RoleRow = { id: "c-role", name: "Gamma", description: "Terzo ruolo", isDefault: true };

interface Scenario {
  permissions?: string[];
  entries?: Entry[];
  roles?: RoleRow[];
  rolesFailOnce?: number;
  settingsStatus?: number;
  settingsFailOnce?: number;
  settingsFailFromCall?: number;
  putStatus?: number;
  putEcho?: unknown;
  deferPut?: boolean;
  deferMe?: boolean;
  deferSettings?: boolean;
  deferRoles?: boolean;
  networkError?: boolean;
}

const OPTIONAL_POLICY = JSON.stringify({ requirement: "optional", roleIds: [] });
const DEFAULT_ENTRIES: Entry[] = [{ key: "MFA_POLICY", value: OPTIONAL_POLICY }];

let currentEntries: Entry[] = DEFAULT_ENTRIES;
let releasePut: ((response: Response) => void) | undefined;
let releaseMe: ((response: Response) => void) | undefined;
let releaseSettings: ((response: Response) => void) | undefined;
let releaseRoles: ((response: Response) => void) | undefined;

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function meBody(permissions: string[]) {
  return {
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
    permissions,
  };
}

function stubFetch(overrides: Scenario = {}) {
  currentEntries = overrides.entries ?? DEFAULT_ENTRIES;
  releasePut = undefined;
  releaseMe = undefined;
  releaseSettings = undefined;
  releaseRoles = undefined;
  let settingsCalls = 0;
  let roleCalls = 0;

  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      if (overrides.deferMe) {
        return new Promise<Response>((resolve) => {
          releaseMe = resolve;
        });
      }
      return Promise.resolve(json(meBody(overrides.permissions ?? ["admin:settings"])));
    }
    if (url.includes("/system/settings/two-factor-policy") && method === "PUT") {
      if (overrides.networkError) return Promise.reject(new TypeError("Failed to fetch"));
      const status = overrides.putStatus ?? 200;
      if (status >= 400) return Promise.resolve(json({ error: "refused" }, status));
      const sent = JSON.parse(String(init?.body)) as {
        requirement?: string;
        roleIds?: string[];
      };
      const echo = overrides.putEcho ?? {
        requirement: sent.requirement,
        roleIds: sent.roleIds ?? [],
      };
      if (overrides.deferPut) {
        currentEntries = [{ key: "MFA_POLICY", value: JSON.stringify(echo) }];
        return new Promise<Response>((resolve) => {
          releasePut = resolve;
        });
      }
      if (echo !== null && typeof echo === "object") {
        const candidate = echo as { requirement?: unknown; roleIds?: unknown };
        if (typeof candidate.requirement === "string" && Array.isArray(candidate.roleIds)) {
          currentEntries = [{ key: "MFA_POLICY", value: JSON.stringify(echo) }];
        }
      }
      return Promise.resolve(json(echo));
    }
    if (url.includes("/system/settings") && method === "GET") {
      settingsCalls += 1;
      if (
        overrides.settingsFailFromCall !== undefined &&
        settingsCalls >= overrides.settingsFailFromCall
      ) {
        return Promise.resolve(json({ error: "boom" }, 500));
      }
      if (overrides.settingsFailOnce !== undefined && settingsCalls === 1) {
        return Promise.resolve(json({ error: "boom" }, overrides.settingsFailOnce));
      }
      if (overrides.deferSettings) {
        return new Promise<Response>((resolve) => {
          releaseSettings = resolve;
        });
      }
      return Promise.resolve(json(currentEntries, overrides.settingsStatus ?? 200));
    }
    if (url.endsWith("/roles") && method === "GET") {
      roleCalls += 1;
      if (overrides.rolesFailOnce !== undefined && roleCalls === 1) {
        return Promise.resolve(json({ error: "boom" }, overrides.rolesFailOnce));
      }
      if (overrides.deferRoles) {
        return new Promise<Response>((resolve) => {
          releaseRoles = resolve;
        });
      }
      return Promise.resolve(json(overrides.roles ?? [ROLE_C, ROLE_A, ROLE_B]));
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

function renderWrapper(): QueryClient {
  const client = newClient();
  render(<TwoFactorPolicySettingsPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function renderPanel(): QueryClient {
  const client = newClient();
  render(<TwoFactorPolicyPanel />, { wrapper: wrapperFor(client) });
  return client;
}

function puts(): [string, RequestInit][] {
  return fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === "PUT",
  ) as [string, RequestInit][];
}

function requestsTo(fragment: string, method = "GET"): unknown[] {
  return fetchMock.mock.calls
    .filter(
      ([url, init]) =>
        String(url).includes(fragment) &&
        ((init as RequestInit | undefined)?.method ?? "GET") === method,
    )
    .map(([url]) => url);
}

const saveButton = () => screen.getByRole("button", { name: SAVE });

async function switchToRoles(): Promise<void> {
  fireEvent.click(await screen.findByRole("radio", { name: ROLES_LABEL }));
}

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
  await i18n.changeLanguage("it");
});

afterEach(() => vi.unstubAllGlobals());

describe("TwoFactorPolicySettingsPanel", () => {
  it("un non-admin non vede il pannello e non chiede settings né roles", async () => {
    stubFetch({ permissions: [] });
    renderWrapper();

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(requestsTo("/system/settings")).toHaveLength(0);
    expect(requestsTo("/roles")).toHaveLength(0);
  });

  it("mostra lo scheletro mentre /auth/me è in corso senza montare il pannello", async () => {
    stubFetch({ deferMe: true });
    renderWrapper();

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(requestsTo("/system/settings")).toHaveLength(0);
    expect(requestsTo("/roles")).toHaveLength(0);

    await waitFor(() => expect(releaseMe).toBeDefined());
    releaseMe?.(json(meBody(["admin:settings"])));

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
  });
});

describe("TwoFactorPolicyPanel — loading and read failures", () => {
  it("ripete il controllo admin e non rende nulla senza permesso", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());

    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("mostra lo scheletro mentre le impostazioni caricano", async () => {
    stubFetch({ deferSettings: true });
    renderPanel();

    expect(await screen.findByRole("status")).toHaveAccessibleName("Caricamento…");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    await waitFor(() => expect(releaseSettings).toBeDefined());
    releaseSettings?.(json(DEFAULT_ENTRIES));

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
  });

  it("un errore di lettura iniziale mostra loadError e Riprova senza opzioni né Salva", async () => {
    stubFetch({ settingsFailOnce: 500 });
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(LOAD_ERROR);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: SAVE })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: OPTIONAL_LABEL })).toBeChecked();
    expect(requestsTo("/system/settings")).toHaveLength(2);
  });
});

describe("TwoFactorPolicyPanel — baseline and options", () => {
  it.each([
    ["mancante", [] as Entry[]],
    ["vuoto", [{ key: "MFA_POLICY", value: "" }]],
    ["malformato", [{ key: "MFA_POLICY", value: "not-json" }]],
    ["sconosciuto", [{ key: "MFA_POLICY", value: JSON.stringify({ requirement: "bogus", roleIds: [] }) }]],
    ["ruoli mancanti", [{ key: "MFA_POLICY", value: JSON.stringify({ requirement: "roles" }) }]],
  ])("un valore %s risolve la baseline a optional", async (_label, entries) => {
    stubFetch({ entries });
    renderPanel();

    expect(await screen.findByRole("radio", { name: OPTIONAL_LABEL })).toBeChecked();
  });

  it("mostra tre opzioni in ordine, descrizioni collegate e badge Predefinita solo su optional", async () => {
    stubFetch();
    renderPanel();

    await screen.findByText(TITLE);
    const group = screen.getByRole("radiogroup", { name: "Requisito" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => radio.id)).toEqual([
      "two-factor-policy-mode-optional",
      "two-factor-policy-mode-instance",
      "two-factor-policy-mode-roles",
    ]);
    expect(radios[0]).toBeChecked();
    expect(radios[1]).not.toBeChecked();
    expect(radios[2]).not.toBeChecked();

    for (const mode of ["optional", "instance", "roles"]) {
      expect(document.getElementById(`two-factor-policy-mode-${mode}`)).toHaveAttribute(
        "aria-describedby",
        `two-factor-policy-mode-${mode}-description`,
      );
      expect(
        document.getElementById(`two-factor-policy-mode-${mode}-description`),
      ).toBeInTheDocument();
    }

    expect(screen.getAllByText(DEFAULT_BADGE)).toHaveLength(1);
    const badge = screen.getByText(DEFAULT_BADGE);
    expect(badge).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(radios[0]!.closest("div.flex")?.textContent).toContain(DEFAULT_BADGE);
    expect(radios[1]!.closest("div.flex")?.textContent).not.toContain(DEFAULT_BADGE);
    expect(radios[2]!.closest("div.flex")?.textContent).not.toContain(DEFAULT_BADGE);
  });

  it("mostra la nota ambiente quando envOverridden è vero e lascia i controlli abilitati", async () => {
    stubFetch({
      entries: [
        { key: "MFA_POLICY", value: OPTIONAL_POLICY, envOverridden: true },
      ],
    });
    renderPanel();

    const instance = await screen.findByRole("radio", { name: INSTANCE_LABEL });
    expect(screen.getByText(ENV_NOTE)).toBeInTheDocument();
    expect(instance).not.toBeDisabled();

    fireEvent.click(instance);
    expect(saveButton()).toBeEnabled();
  });

  it("Salva è disabilitato finché la bozza non differisce dalla baseline", async () => {
    stubFetch();
    renderPanel();

    const save = await screen.findByRole("button", { name: SAVE });
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: INSTANCE_LABEL }));
    expect(save).toBeEnabled();

    fireEvent.click(screen.getByRole("radio", { name: OPTIONAL_LABEL }));
    expect(save).toBeDisabled();
  });
});

describe("TwoFactorPolicyPanel — role checklist", () => {
  it("ordina i ruoli per id crescente, mostra descrizioni e avvisa della selezione vuota", async () => {
    stubFetch();
    renderPanel();
    await screen.findByText(TITLE);

    await switchToRoles();

    const group = await screen.findByRole("group", { name: ROLES_GROUP_LABEL });
    await within(group).findByRole("checkbox", { name: "Alpha" });
    const checkboxes = within(group).getAllByRole("checkbox");
    expect(checkboxes.map((checkbox) => checkbox.id)).toEqual([
      "two-factor-policy-role-a-role",
      "two-factor-policy-role-b-role",
      "two-factor-policy-role-c-role",
    ]);
    expect(group).toHaveTextContent("Alpha");
    expect(group).toHaveTextContent("Primo ruolo");
    expect(group).toHaveTextContent("Gamma");

    expect(checkboxes[0]).toHaveAttribute(
      "aria-describedby",
      "two-factor-policy-role-a-role-description",
    );
    expect(document.getElementById("two-factor-policy-role-a-role-description")).toHaveTextContent(
      "Primo ruolo",
    );
    expect(checkboxes[1]).not.toHaveAttribute("aria-describedby");

    const emptyNotice = screen.getByText(EMPTY_SELECTION);
    expect(emptyNotice).toHaveAttribute("role", "status");
    expect(emptyNotice).toHaveClass("border-amber-500/30");
    expect(saveButton()).toBeDisabled();
  });

  it("mostra lo scheletro e disabilita Salva mentre i ruoli caricano", async () => {
    stubFetch({ deferRoles: true });
    renderPanel();
    await screen.findByText(TITLE);

    await switchToRoles();

    const loading = await screen.findByRole("status", { name: "Caricamento…" });
    expect(loading.querySelector(".h-24")).not.toBeNull();
    expect(saveButton()).toBeDisabled();

    await waitFor(() => expect(releaseRoles).toBeDefined());
    releaseRoles?.(json([ROLE_A, ROLE_B]));

    expect(await screen.findByRole("checkbox", { name: "Alpha" })).toBeInTheDocument();
  });

  it("mostra rolesLoadError con Riprova e disabilita Salva finché i ruoli non caricano", async () => {
    stubFetch({ rolesFailOnce: 500 });
    renderPanel();
    await screen.findByText(TITLE);

    await switchToRoles();

    expect(await screen.findByText(ROLES_LOAD_ERROR)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));

    expect(await screen.findByRole("checkbox", { name: "Alpha" })).toBeInTheDocument();
    expect(requestsTo("/roles")).toHaveLength(2);
    // Still no role selected, so Save stays disabled.
    expect(saveButton()).toBeDisabled();
  });

  it("dice quando non esistono ruoli e mantiene Salva disabilitato", async () => {
    stubFetch({ roles: [] });
    renderPanel();
    await screen.findByText(TITLE);

    await switchToRoles();

    expect(await screen.findByText(NO_ROLES)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it("conserva le selezioni dei ruoli cambiando requisito e le invia ordinate", async () => {
    stubFetch();
    renderPanel();
    await screen.findByText(TITLE);

    await switchToRoles();
    const alpha = await screen.findByRole("checkbox", { name: "Alpha" });
    const gamma = screen.getByRole("checkbox", { name: "Gamma" });

    fireEvent.click(gamma);
    fireEvent.click(alpha);
    expect(alpha).toBeChecked();
    expect(gamma).toBeChecked();
    expect(screen.queryByText(EMPTY_SELECTION)).toBeNull();
    expect(saveButton()).toBeEnabled();

    fireEvent.click(screen.getByRole("radio", { name: OPTIONAL_LABEL }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(saveButton()).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: ROLES_LABEL }));
    expect(await screen.findByRole("checkbox", { name: "Alpha" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Gamma" })).toBeChecked();
    expect(saveButton()).toBeEnabled();

    fireEvent.click(saveButton());

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    const call = puts()[0];
    expect(call).toBeDefined();
    expect(call![0]).toBe("/api/system/settings/two-factor-policy");
    expect(JSON.parse(String(call![1].body))).toEqual({
      requirement: "roles",
      roleIds: ["a-role", "c-role"],
    });
    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(screen.getByRole("checkbox", { name: "Alpha" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Gamma" })).toBeChecked();
  });
});

describe("TwoFactorPolicyPanel — save and error mapping", () => {
  it("salva instance con roleIds vuoti, mostra il toast e aggiorna la baseline", async () => {
    stubFetch();
    renderPanel();
    await screen.findByText(TITLE);

    fireEvent.click(screen.getByRole("radio", { name: INSTANCE_LABEL }));
    fireEvent.click(saveButton());

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));

    const call = puts()[0];
    expect(call).toBeDefined();
    expect(call![0]).toBe("/api/system/settings/two-factor-policy");
    expect(JSON.parse(String(call![1].body))).toEqual({ requirement: "instance", roleIds: [] });

    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(screen.getByRole("radio", { name: INSTANCE_LABEL })).toBeChecked();
  });

  it("salva optional con roleIds vuoti partendo da una baseline roles", async () => {
    stubFetch({
      entries: [
        {
          key: "MFA_POLICY",
          value: JSON.stringify({ requirement: "roles", roleIds: ["a-role"] }),
        },
      ],
    });
    renderPanel();
    await screen.findByRole("checkbox", { name: "Alpha" });
    expect(screen.getByRole("checkbox", { name: "Alpha" })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: OPTIONAL_LABEL }));
    fireEvent.click(saveButton());

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(JSON.parse(String(puts()[0]![1].body))).toEqual({
      requirement: "optional",
      roleIds: [],
    });
    await waitFor(() => expect(screen.getByRole("radio", { name: OPTIONAL_LABEL })).toBeChecked());
    expect(saveButton()).toBeDisabled();
  });

  it("un refetch fallito dopo il salvataggio mantiene la baseline salvata", async () => {
    stubFetch({ settingsFailFromCall: 2 });
    renderPanel();
    await screen.findByRole("radio", { name: OPTIONAL_LABEL });

    fireEvent.click(screen.getByRole("radio", { name: INSTANCE_LABEL }));
    fireEvent.click(saveButton());

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: INSTANCE_LABEL })).toBeChecked(),
    );
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  const errorCases: Array<[string, Scenario, string]> = [
    ["400", { putStatus: 400 }, INVALID],
    ["401", { putStatus: 401 }, ADMIN_ONLY],
    ["403", { putStatus: 403 }, ADMIN_ONLY],
    ["500", { putStatus: 500 }, SAVE_ERROR],
    ["di rete", { networkError: true }, SAVE_ERROR],
    ["eco non valido", { putEcho: { requirement: "bogus", roleIds: [] } }, SAVE_ERROR],
  ];

  it.each(errorCases)(
    "un errore %s mostra il messaggio mappato e conserva la selezione",
    async (_label, overrides, expected) => {
      stubFetch(overrides);
      renderPanel();
      await screen.findByText(TITLE);

      fireEvent.click(screen.getByRole("radio", { name: INSTANCE_LABEL }));
      fireEvent.click(saveButton());

      expect(await screen.findByRole("alert")).toHaveTextContent(expected);
      expect(screen.getByRole("radio", { name: INSTANCE_LABEL })).toBeChecked();
      expect(saveButton()).toBeEnabled();
      expect(toastSuccess).not.toHaveBeenCalled();
    },
  );

  it("una modifica fatta mentre il salvataggio è in volo sopravvive alla risposta", async () => {
    stubFetch({ deferPut: true });
    renderPanel();
    await screen.findByText(TITLE);

    fireEvent.click(screen.getByRole("radio", { name: INSTANCE_LABEL }));
    const save = saveButton();
    fireEvent.click(save);

    await waitFor(() => expect(releasePut).toBeDefined());
    expect(save).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: OPTIONAL_LABEL }));
    releasePut?.(json({ requirement: "instance", roleIds: [] }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(SAVED));
    expect(screen.getByRole("radio", { name: OPTIONAL_LABEL })).toBeChecked();
    await waitFor(() => expect(save).toBeEnabled());
  });
});

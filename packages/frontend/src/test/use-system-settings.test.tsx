// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearToken, setToken } from "@/lib/auth-token";
import type { DlpModelEcho } from "@/lib/dlp-model-normalize";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsEntry } from "@/lib/system-settings-types";
import {
  SYSTEM_SETTINGS_UPDATED_EVENT,
  useDlpModelState,
  useSystemSettings,
  useUpdateAdminPrivacy,
  useUpdateAvatarCap,
  useUpdateDlpModel,
  useUpdateMfaPolicy,
  useUpdateSystemSettings,
} from "@/queries/use-system-settings";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("useSystemSettings", () => {
  it("legge le impostazioni di installazione", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok([{ key: "QUOTA_COST_EUR_DEFAULT", value: "25", readOnly: false }]),
    );
    const { result } = renderHook(() => useSystemSettings(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls()[0]?.[0]).toBe("/api/system/settings");
    expect(result.current.data?.[0]?.value).toBe("25");
  });

  it("non legge senza il permesso", () => {
    const { wrapper } = setup();
    renderHook(() => useSystemSettings(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // quick 261116-qyj: a plugin chunk (the branding panel) writes settings
  // through its own route, so the host cache is invalidated by the announced
  // event — otherwise the header/welcome logo kept the previous icon until the
  // 30s stale window elapsed.
  it("rifetcha quando un chunk plugin annuncia una scrittura", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(
      ok([{ key: "BRANDING_APP_ICON_URL", value: "/branding/app-icon.png?v=abc123", readOnly: false }]),
    );
    const { result } = renderHook(() => useSystemSettings(true), { wrapper });
    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event(SYSTEM_SETTINGS_UPDATED_EVENT));
    });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("smette di ascoltare l'evento dopo l'unmount", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValue(ok([]));
    const { result, unmount } = renderHook(() => useSystemSettings(true), { wrapper });
    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    unmount();

    window.dispatchEvent(new Event(SYSTEM_SETTINGS_UPDATED_EVENT));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("useUpdateSystemSettings", () => {
  it("manda un lotto e riporta aggiornate e rifiutate", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(
      ok({ updated: ["QUOTA_COST_EUR_DEFAULT"], rejected: ["QUOTA_COST_TIERS"] }),
    );
    const { result } = renderHook(() => useUpdateSystemSettings(), { wrapper });

    let outcome: { updated: string[]; rejected: string[] } | undefined;
    await act(async () => {
      outcome = await result.current.mutateAsync({
        configs: [{ key: "QUOTA_COST_EUR_DEFAULT", value: "25" }],
      });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/system/settings");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "QUOTA_COST_EUR_DEFAULT", value: "25" }],
    });
    expect(outcome).toEqual({
      updated: ["QUOTA_COST_EUR_DEFAULT"],
      rejected: ["QUOTA_COST_TIERS"],
    });
  });

  it("un rifiuto non riportato è una lista vuota, non un errore", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ updated: ["A"] }));
    const { result } = renderHook(() => useUpdateSystemSettings(), { wrapper });

    let outcome: { updated: string[]; rejected: string[] } | undefined;
    await act(async () => {
      outcome = await result.current.mutateAsync({ configs: [{ key: "A", value: "1" }] });
    });
    expect(outcome?.rejected).toEqual([]);
  });

  it("invalida le impostazioni dopo il salvataggio", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.systemSettings.all, []);
    fetchMock.mockResolvedValueOnce(ok({ updated: ["A"], rejected: [] }));
    const { result } = renderHook(() => useUpdateSystemSettings(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ configs: [{ key: "A", value: "1" }] });
    });

    expect(client.getQueryState(queryKeys.systemSettings.all)?.isInvalidated).toBe(true);
  });

  it("invalida sia le impostazioni sia auth-config dopo il salvataggio", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.systemSettings.all, []);
    client.setQueryData(queryKeys.authLifecycle.authConfig, {});
    fetchMock.mockResolvedValueOnce(ok({ updated: ["ALLOW_REGISTRATION"], rejected: [] }));
    const { result } = renderHook(() => useUpdateSystemSettings(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({
        configs: [{ key: "ALLOW_REGISTRATION", value: "true" }],
      });
    });

    expect(client.getQueryState(queryKeys.systemSettings.all)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.authLifecycle.authConfig)?.isInvalidated).toBe(true);
  });
});

describe("useUpdateAvatarCap", () => {
  it("manda il cap come whole-value write e riporta l'eco", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ maxSizeKb: 5120, maxAvatarBytes: 5242880 }));
    const { result } = renderHook(() => useUpdateAvatarCap(), { wrapper });

    let echo: { maxSizeKb: number | null; maxAvatarBytes: number } | undefined;
    await act(async () => {
      echo = await result.current.mutateAsync({ maxSizeKb: 999999 });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/system/settings/avatar-cap");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ maxSizeKb: 999999 });
    expect(echo).toEqual({ maxSizeKb: 5120, maxAvatarBytes: 5242880 });
  });

  it("semina la cache pubblica auth-config con l'eco", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ maxSizeKb: 2048, maxAvatarBytes: 2097152 }));
    const { result } = renderHook(() => useUpdateAvatarCap(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ maxSizeKb: 2048 });
    });

    const seeded = client.getQueryData<{ maxAvatarBytes?: number }>(
      queryKeys.authLifecycle.authConfig,
    );
    expect(seeded?.maxAvatarBytes).toBe(2097152);
  });

  it("invalida sia le impostazioni sia auth-config", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.systemSettings.all, []);
    client.setQueryData(queryKeys.authLifecycle.authConfig, {});
    fetchMock.mockResolvedValueOnce(ok({ maxSizeKb: null, maxAvatarBytes: 524288 }));
    const { result } = renderHook(() => useUpdateAvatarCap(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ maxSizeKb: null });
    });

    expect(client.getQueryState(queryKeys.systemSettings.all)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.authLifecycle.authConfig)?.isInvalidated).toBe(true);
  });

  it("rifiuta un eco senza la chiave scritta", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({}));
    const { result } = renderHook(() => useUpdateAvatarCap(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ maxSizeKb: 512 })).rejects.toThrow(
        "Invalid avatar cap echo",
      );
    });
  });
});

describe("useUpdateAdminPrivacy", () => {
  it("manda solo { mode } alla route dedicata e riporta l'eco", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ mode: "none" }));
    const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

    let echo: { mode: string } | undefined;
    await act(async () => {
      echo = await result.current.mutateAsync({ mode: "none" });
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/system/settings/admin-privacy");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ mode: "none" });
    expect(echo).toEqual({ mode: "none" });
  });

  it.each([{}, { mode: "bogus" }, { mode: "" }, { mode: null }])(
    "rifiuta un eco non valido (%j)",
    async (body) => {
      const { wrapper } = setup();
      fetchMock.mockResolvedValueOnce(ok(body));
      const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

      await act(async () => {
        await expect(result.current.mutateAsync({ mode: "explicit" })).rejects.toThrow(
          "Invalid admin privacy echo",
        );
      });
    },
  );

  it("invalida le impostazioni dopo il salvataggio", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.systemSettings.all, []);
    fetchMock.mockResolvedValueOnce(ok({ mode: "explicit" }));
    const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ mode: "explicit" });
    });

    expect(client.getQueryState(queryKeys.systemSettings.all)?.isInvalidated).toBe(true);
  });

  it("resta pending finché l'invalidazione delle impostazioni non si risolve", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ mode: "none" }));
    let resolveInvalidation: (() => void) | undefined;
    const invalidateSpy = vi.spyOn(client, "invalidateQueries").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInvalidation = resolve;
        }),
    );
    const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

    let pending: Promise<{ mode: string }> | undefined;
    act(() => {
      pending = result.current.mutateAsync({ mode: "none" });
    });

    await vi.waitFor(() => expect(invalidateSpy).toHaveBeenCalled());
    expect(result.current.isPending).toBe(true);

    await act(async () => {
      resolveInvalidation?.();
      await pending;
    });
    await vi.waitFor(() => expect(result.current.isPending).toBe(false));
  });

  it("semina l'eco nella voce esistente preservando readOnly ed envOverridden", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, [
      { key: "ADMIN_PRIVACY_MODE", value: "explicit", readOnly: true, envOverridden: true },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
    fetchMock.mockResolvedValueOnce(ok({ mode: "full" }));
    const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ mode: "full" });
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      { key: "ADMIN_PRIVACY_MODE", value: "full", readOnly: true, envOverridden: true },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
  });

  it("aggiunge la voce quando manca dalla cache", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, []);
    fetchMock.mockResolvedValueOnce(ok({ mode: "none" }));
    const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ mode: "none" });
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      { key: "ADMIN_PRIVACY_MODE", value: "none", readOnly: false, envOverridden: false },
    ]);
  });

  it("scrive l'eco nella cache prima di invalidare", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, [
      { key: "ADMIN_PRIVACY_MODE", value: "explicit", readOnly: false, envOverridden: false },
    ]);
    const seenAtInvalidation: string[] = [];
    const invalidateSpy = vi
      .spyOn(client, "invalidateQueries")
      .mockImplementation(async () => {
        const cached = client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all) ?? [];
        const entry = cached.find((item) => item.key === "ADMIN_PRIVACY_MODE");
        if (entry) seenAtInvalidation.push(entry.value);
      });
    fetchMock.mockResolvedValueOnce(ok({ mode: "full" }));
    const { result } = renderHook(() => useUpdateAdminPrivacy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ mode: "full" });
    });

    expect(seenAtInvalidation).toEqual(["full"]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.systemSettings.all });
  });
});

describe("useUpdateMfaPolicy", () => {
  const policy = { requirement: "roles" as const, roleIds: ["r1", "r2"] };

  it("manda { requirement, roleIds } alla route dedicata e riporta l'eco", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(policy));
    const { result } = renderHook(() => useUpdateMfaPolicy(), { wrapper });

    let echo: { requirement: string; roleIds: string[] } | undefined;
    await act(async () => {
      echo = await result.current.mutateAsync(policy);
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/system/settings/two-factor-policy");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual(policy);
    expect(echo).toEqual(policy);
  });

  it("semina l'eco JSON in MFA_POLICY preservando le altre righe ed envOverridden", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, [
      {
        key: "MFA_POLICY",
        value: JSON.stringify({ requirement: "optional", roleIds: [] }),
        readOnly: false,
        envOverridden: true,
      },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
    fetchMock.mockResolvedValueOnce(ok(policy));
    const { result } = renderHook(() => useUpdateMfaPolicy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(policy);
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      {
        key: "MFA_POLICY",
        value: JSON.stringify(policy),
        readOnly: false,
        envOverridden: true,
      },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
  });

  it("aggiunge la riga MFA_POLICY quando manca dalla cache", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, []);
    fetchMock.mockResolvedValueOnce(ok(policy));
    const { result } = renderHook(() => useUpdateMfaPolicy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(policy);
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      {
        key: "MFA_POLICY",
        value: JSON.stringify(policy),
        readOnly: false,
        envOverridden: false,
      },
    ]);
  });

  it("invalida le impostazioni dopo il salvataggio", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.systemSettings.all, []);
    fetchMock.mockResolvedValueOnce(ok(policy));
    const { result } = renderHook(() => useUpdateMfaPolicy(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(policy);
    });

    expect(client.getQueryState(queryKeys.systemSettings.all)?.isInvalidated).toBe(true);
  });

  it("resta pending finché l'invalidazione delle impostazioni non si risolve", async () => {
    const { client, wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(policy));
    let resolveInvalidation: (() => void) | undefined;
    const invalidateSpy = vi.spyOn(client, "invalidateQueries").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveInvalidation = resolve;
        }),
    );
    const { result } = renderHook(() => useUpdateMfaPolicy(), { wrapper });

    let pending: Promise<{ requirement: string; roleIds: string[] }> | undefined;
    act(() => {
      pending = result.current.mutateAsync(policy);
    });

    await vi.waitFor(() => expect(invalidateSpy).toHaveBeenCalled());
    expect(result.current.isPending).toBe(true);

    await act(async () => {
      resolveInvalidation?.();
      await pending;
    });
    await vi.waitFor(() => expect(result.current.isPending).toBe(false));
  });

  it.each([
    {},
    { requirement: "bogus", roleIds: [] },
    { requirement: "optional", roleIds: "r1" },
    { requirement: "roles", roleIds: [42] },
    { requirement: "optional", roleIds: [], extra: true },
    null,
  ])("rifiuta un eco non valido (%j) e non semina", async (body) => {
    const { client, wrapper } = setup();
    const previous: SettingsEntry[] = [
      { key: "MFA_POLICY", value: "optional", readOnly: false, envOverridden: false },
    ];
    client.setQueryData(queryKeys.systemSettings.all, previous);
    fetchMock.mockResolvedValueOnce(ok(body));
    const { result } = renderHook(() => useUpdateMfaPolicy(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync(policy)).rejects.toThrow(
        "Invalid two-factor policy echo",
      );
    });

    expect(client.getQueryData(queryKeys.systemSettings.all)).toEqual(previous);
  });
});

describe("useDlpModelState", () => {
  const state = {
    setting: { providerId: "", model: "", allowCloud: false },
    resolved: { providerId: "p1", model: "llama3", cloud: false },
    egressBlocked: false,
    models: [
      {
        providerId: "p1",
        providerName: "Local Ollama",
        providerType: "ollama",
        model: "llama3",
        displayName: "Llama 3",
        cloud: false,
      },
      {
        providerId: "p2",
        providerName: "OpenAI",
        providerType: "openai",
        model: "gpt-4o",
        displayName: null,
        cloud: true,
      },
    ],
  };

  it("legge lo stato DLP model dalla route dedicata", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(state));
    const { result } = renderHook(() => useDlpModelState(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isSuccess).toBe(true));
    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/system/settings/dlp-model");
    expect(init.method).toBe("GET");
    expect(result.current.data).toEqual(state);
  });

  it("rifiuta uno stato non valido invece di restituirlo", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok({ setting: null }));
    const { result } = renderHook(() => useDlpModelState(true), { wrapper });

    await vi.waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error?.message).toBe("Invalid DLP model state");
  });

  it("non legge senza token", () => {
    clearToken();
    const { wrapper } = setup();
    renderHook(() => useDlpModelState(true), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("non legge quando è disabilitato", () => {
    const { wrapper } = setup();
    renderHook(() => useDlpModelState(false), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useUpdateDlpModel", () => {
  const explicitSetting = { providerId: "p1", model: "llama3", allowCloud: false };
  const explicitEcho = {
    setting: explicitSetting,
    resolved: { providerId: "p1", model: "llama3", cloud: false },
    egressBlocked: false,
  };
  const autoEcho = {
    setting: { providerId: "", model: "", allowCloud: false },
    resolved: { providerId: "p1", model: "llama3", cloud: false },
    egressBlocked: false,
  };

  it("manda l'intera selezione alla route dedicata e riporta l'eco", async () => {
    const { wrapper } = setup();
    fetchMock.mockResolvedValueOnce(ok(explicitEcho));
    const { result } = renderHook(() => useUpdateDlpModel(), { wrapper });

    let echo: DlpModelEcho | undefined;
    await act(async () => {
      echo = await result.current.mutateAsync(explicitSetting);
    });

    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/system/settings/dlp-model");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual(explicitSetting);
    expect(echo).toEqual(explicitEcho);
  });

  it("semina l'eco JSON in DLP_MODEL preservando le altre righe ed envOverridden", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, [
      {
        key: "DLP_MODEL",
        value: "",
        readOnly: false,
        envOverridden: true,
      },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
    fetchMock.mockResolvedValueOnce(ok(explicitEcho));
    const { result } = renderHook(() => useUpdateDlpModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(explicitSetting);
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      {
        key: "DLP_MODEL",
        value: JSON.stringify(explicitSetting),
        readOnly: false,
        envOverridden: true,
      },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
  });

  it("semina la stringa vuota per l'eco automatico preservando i flag", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, [
      {
        key: "DLP_MODEL",
        value: JSON.stringify(explicitSetting),
        readOnly: true,
        envOverridden: true,
      },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
    fetchMock.mockResolvedValueOnce(ok(autoEcho));
    const { result } = renderHook(() => useUpdateDlpModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ providerId: "", model: "", allowCloud: false });
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      { key: "DLP_MODEL", value: "", readOnly: true, envOverridden: true },
      { key: "OTHER_KEY", value: "x", readOnly: false, envOverridden: false },
    ]);
  });

  it("aggiunge la riga DLP_MODEL quando manca dalla cache", async () => {
    const { client, wrapper } = setup();
    client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, []);
    fetchMock.mockResolvedValueOnce(ok(explicitEcho));
    const { result } = renderHook(() => useUpdateDlpModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(explicitSetting);
    });

    expect(client.getQueryData<SettingsEntry[]>(queryKeys.systemSettings.all)).toEqual([
      {
        key: "DLP_MODEL",
        value: JSON.stringify(explicitSetting),
        readOnly: false,
        envOverridden: false,
      },
    ]);
  });

  it("invalida sia le impostazioni sia lo stato del modello DLP", async () => {
    const { client, wrapper } = setup();
    client.setQueryData(queryKeys.systemSettings.all, []);
    client.setQueryData(queryKeys.dlp.model, {});
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce(ok(explicitEcho));
    const { result } = renderHook(() => useUpdateDlpModel(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync(explicitSetting);
    });

    expect(client.getQueryState(queryKeys.systemSettings.all)?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.dlp.model)?.isInvalidated).toBe(true);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.systemSettings.all });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.dlp.model });
  });

  it.each([
    {},
    { setting: explicitSetting, resolved: null },
    { setting: { providerId: "p1", model: "", allowCloud: false }, resolved: null, egressBlocked: false },
    { ...explicitEcho, extra: true },
    null,
  ])("rifiuta un eco non valido (%j) e non semina", async (body) => {
    const { client, wrapper } = setup();
    const previous: SettingsEntry[] = [
      { key: "DLP_MODEL", value: "", readOnly: false, envOverridden: false },
    ];
    client.setQueryData(queryKeys.systemSettings.all, previous);
    fetchMock.mockResolvedValueOnce(ok(body));
    const { result } = renderHook(() => useUpdateDlpModel(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync(explicitSetting)).rejects.toThrow(
        "Invalid DLP model echo",
      );
    });

    expect(client.getQueryData(queryKeys.systemSettings.all)).toEqual(previous);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  normalizeUiLanguagePolicy,
  type ResolvedUiLanguagePolicy,
} from "@simmetric-chat/shared/constants/uiLanguages";
import {
  adminPrivacyModeSchema,
  showServerErrorsSettingSchema,
  type AdminPrivacyMode,
  type AdminPrivacySettingInput,
  type AvatarCapInput,
  type LanguagePolicyInput,
  type ShowServerErrorsSettingInput,
} from "@simmetric-chat/shared/schemas/config.schema";
import type {
  MfaPolicy,
  MfaPolicyRequirement,
} from "@simmetric-chat/shared/schemas/mfa.schema";

import { apiGet, apiPut, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { normalizeAuthConfig, type AuthConfig } from "@/lib/auth-config-normalize";
import {
  dlpModelSettingValue,
  normalizeDlpModelEcho,
  normalizeDlpModelState,
  type DlpModelEcho,
  type DlpModelSetting,
  type DlpModelState,
} from "@/lib/dlp-model-normalize";
import { normalizeMfaPolicy } from "@/lib/mfa-normalize";
import {
  normalizeSettingsEntries,
  normalizeSettingsUpdateResult,
} from "@/lib/system-settings-normalize";
import type {
  SettingsConfig,
  SettingsEntry,
  SettingsUpdateResult,
} from "@/lib/system-settings-types";
import { queryKeys } from "@/lib/query-keys";

/**
 * quick 261116-qyj: the window event a plugin UI chunk fires AFTER it has
 * written settings directly (the branding panel's icon upload is the first
 * user — it writes through its own route, not through `useUpdateSystemSettings`,
 * so the host cache was never invalidated and the header/welcome logo kept the
 * previous value until the 30s stale window elapsed).
 *
 * The literal is duplicated in the plugin chunk by necessity: `src/ui` may
 * import only `react`, `./i18n` and `./use-json` (the single-React invariant),
 * so it cannot import this constant. Keep both spellings identical.
 */
export const SYSTEM_SETTINGS_UPDATED_EVENT = "simmetric:system-settings-updated";

/**
 * The installation settings. The server answers the full list only to an
 * `admin:settings` holder — everyone else gets a whitelisted, read-only subset
 * — so callers gate on that permission and pass `enabled` down.
 */
export function useSystemSettings(enabled = true) {
  const client = useQueryClient();

  // quick 261116-qyj: a plugin chunk that writes settings directly cannot reach
  // this cache — it announces the write instead, and every mounted reader
  // (header logo, welcome mark, panels) refetches.
  useEffect(() => {
    const onUpdated = () => {
      void client.invalidateQueries({ queryKey: queryKeys.systemSettings.all });
    };
    window.addEventListener(SYSTEM_SETTINGS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(SYSTEM_SETTINGS_UPDATED_EVENT, onUpdated);
  }, [client]);

  return useQuery<SettingsEntry[], ApiError>({
    queryKey: queryKeys.systemSettings.all,
    queryFn: async () => normalizeSettingsEntries(await apiGet<unknown>("/system/settings")),
    enabled,
    staleTime: 30_000,
  });
}

export interface UpdateSystemSettingsInput {
  configs: SettingsConfig[];
}

/**
 * One batched write. The answer is partial by construction: `rejected` names
 * the keys that did not pass, and a caller that ignores it would report a
 * success that did not happen for every one of them.
 */
export function useUpdateSystemSettings() {
  const client = useQueryClient();
  return useMutation<SettingsUpdateResult, ApiError, UpdateSystemSettingsInput>({
    mutationFn: async (input) =>
      normalizeSettingsUpdateResult(await apiPut<unknown>("/system/settings", input)),
    onSuccess: () => {
      // A toggle such as ALLOW_REGISTRATION changes the public login/register
      // policy, so auth-config must refetch too (Phase 288, D-03).
      return Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.systemSettings.all }),
        client.invalidateQueries({ queryKey: queryKeys.authLifecycle.authConfig }),
      ]);
    },
  });
}

/**
 * One whole-policy write through the dedicated route (D-08/D-10). The 200 body
 * is the resolved echo in the `auth-config` shape, normalised with the same
 * shared resolver the server uses (D-12) and seeded into the public seam's
 * cache. Both reads are invalidated and the promise is returned, so
 * `isPending` lasts until the refetch has landed — the panel's "saved" state
 * never precedes the data it claims to have saved.
 */
export function useUpdateLanguagePolicy() {
  const client = useQueryClient();
  return useMutation<ResolvedUiLanguagePolicy, ApiError, LanguagePolicyInput>({
    mutationFn: async (policy) => {
      const raw = await apiPut<Record<string, unknown>>("/system/settings/languages", policy);
      return normalizeUiLanguagePolicy(raw["enabledLanguages"], raw["defaultUiLanguage"]);
    },
    onSuccess: (policy) => {
      client.setQueryData<AuthConfig>(queryKeys.authLifecycle.authConfig, (previous) => ({
        ...(previous ?? normalizeAuthConfig(undefined)),
        ...policy,
      }));
      return Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.systemSettings.all }),
        client.invalidateQueries({ queryKey: queryKeys.authLifecycle.authConfig }),
      ]);
    },
  });
}

/**
 * The 200 echo of the dedicated admin route: the value the server actually
 * stored (`maxSizeKb`, `null` after a reset) plus the effective byte cap it
 * resolved. Both are untrusted input — a 200 that does not carry them is not a
 * success, so they are validated here and the panel shows `saveError`.
 */
export interface AvatarCapEcho {
  maxSizeKb: number | null;
  maxAvatarBytes: number;
}

/**
 * One whole-value write of the instance avatar cap (Phase 259, PROF-01) through
 * `PUT /api/system/settings/avatar-cap`. The server clamps the number into the
 * effective window before persisting, so the echo — not the submitted value —
 * is what the panel must show. It seeds the public `auth-config` cache with the
 * echoed `maxAvatarBytes` and invalidates both reads, returning the promise so
 * `isPending` covers the refetch (the same shape as `useUpdateLanguagePolicy`).
 */
export function useUpdateAvatarCap() {
  const client = useQueryClient();
  return useMutation<AvatarCapEcho, ApiError, AvatarCapInput>({
    mutationFn: async (input) => {
      const raw = await apiPut<Record<string, unknown>>("/system/settings/avatar-cap", input);
      const maxSizeKb = raw["maxSizeKb"];
      const maxAvatarBytes = raw["maxAvatarBytes"];
      if (
        (maxSizeKb !== null &&
          !(typeof maxSizeKb === "number" && Number.isInteger(maxSizeKb) && maxSizeKb >= 0)) ||
        !(typeof maxAvatarBytes === "number" && Number.isFinite(maxAvatarBytes) && maxAvatarBytes > 0)
      ) {
        // A 200 without the written key proves nothing was applied.
        throw new Error("Invalid avatar cap echo");
      }
      return { maxSizeKb, maxAvatarBytes };
    },
    onSuccess: ({ maxAvatarBytes }) => {
      client.setQueryData<AuthConfig>(queryKeys.authLifecycle.authConfig, (previous) => ({
        ...(previous ?? normalizeAuthConfig(undefined)),
        maxAvatarBytes,
      }));
      return Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.systemSettings.all }),
        client.invalidateQueries({ queryKey: queryKeys.authLifecycle.authConfig }),
      ]);
    },
  });
}

const ADMIN_PRIVACY_KEY = "ADMIN_PRIVACY_MODE";

/**
 * One whole-value write of the instance admin privacy mode (Phase 277, RBAC-03,
 * D-03/D-04) through `PUT /api/system/settings/admin-privacy`. The 200 body is
 * the stored `{ mode }` echo, untrusted input validated with the shared
 * `adminPrivacyModeSchema`: an invalid echo is a failure, so the panel shows
 * `saveError`. The validated echo seeds the cached `ADMIN_PRIVACY_MODE` entry
 * (preserving `readOnly`/`envOverridden`, upserting when absent) before the
 * settings read is invalidated, so a failed post-save refetch keeps the saved
 * mode instead of snapping back to the stale baseline. The invalidation
 * promise is returned, so `isPending` still covers the refetch (G-277-4).
 */
export function useUpdateAdminPrivacy() {
  const client = useQueryClient();
  return useMutation<{ mode: AdminPrivacyMode }, ApiError, AdminPrivacySettingInput>({
    mutationFn: async (input) => {
      const raw = await apiPut<Record<string, unknown>>("/system/settings/admin-privacy", input);
      const mode = adminPrivacyModeSchema.safeParse(raw["mode"]);
      if (!mode.success) throw new Error("Invalid admin privacy echo");
      return { mode: mode.data };
    },
    onSuccess: ({ mode }) => {
      client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, (current) => {
        const entries = current ?? [];
        let found = false;
        const next = entries.map((entry) => {
          if (entry.key !== ADMIN_PRIVACY_KEY) return entry;
          found = true;
          return { ...entry, value: mode };
        });
        if (!found) {
          next.push({
            key: ADMIN_PRIVACY_KEY,
            value: mode,
            readOnly: false,
            envOverridden: false,
          });
        }
        return next;
      });
      return client.invalidateQueries({ queryKey: queryKeys.systemSettings.all });
    },
  });
}

const SHOW_SERVER_ERRORS_KEY = "SHOW_SERVER_ERRORS";

/**
 * One whole-value write of the global chat error-detail toggle (Phase 290,
 * DIAG-01, D-02) through `PUT /api/system/settings/server-errors`. The 200
 * body is the stored `{ enabled }` echo, untrusted input validated with the
 * shared `showServerErrorsSettingSchema`: an invalid echo is a failure. The
 * validated echo seeds the cached `SHOW_SERVER_ERRORS` entry as
 * `String(enabled)` (preserving `readOnly`/`envOverridden`, upserting when
 * absent) before the settings read is invalidated, so a failed post-save
 * refetch keeps the saved value instead of snapping back to the stale
 * baseline. The invalidation promise is returned, so `isPending` covers the
 * refetch.
 */
export function useUpdateServerErrors() {
  const client = useQueryClient();
  return useMutation<{ enabled: boolean }, ApiError, ShowServerErrorsSettingInput>({
    mutationFn: async (input) => {
      const raw = await apiPut<Record<string, unknown>>("/system/settings/server-errors", input);
      const enabled = showServerErrorsSettingSchema.safeParse(raw);
      if (!enabled.success) throw new Error("Invalid server errors echo");
      return { enabled: enabled.data.enabled };
    },
    onSuccess: ({ enabled }) => {
      const value = String(enabled);
      client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, (current) => {
        const entries = current ?? [];
        let found = false;
        const next = entries.map((entry) => {
          if (entry.key !== SHOW_SERVER_ERRORS_KEY) return entry;
          found = true;
          return { ...entry, value };
        });
        if (!found) {
          next.push({
            key: SHOW_SERVER_ERRORS_KEY,
            value,
            readOnly: false,
            envOverridden: false,
          });
        }
        return next;
      });
      return client.invalidateQueries({ queryKey: queryKeys.systemSettings.all });
    },
  });
}

const MFA_POLICY_KEY = "MFA_POLICY";

export interface UpdateMfaPolicyInput {
  requirement: MfaPolicyRequirement;
  roleIds: string[];
}

/**
 * One whole-value write of the global 2FA policy (Phase 279, SEC-04, D-17/D-19)
 * through `PUT /api/system/settings/two-factor-policy`. The 200 body is the
 * resolved echo — untrusted input validated with `normalizeMfaPolicy`: an
 * invalid echo is a failure, so the panel shows `saveError`. The validated echo
 * is JSON-encoded into the cached `MFA_POLICY` string entry (preserving
 * `readOnly`/`envOverridden` and every other row, upserting when absent) before
 * the settings read is invalidated, and the invalidation promise is returned so
 * `isPending` lasts until the refetch lands.
 */
export function useUpdateMfaPolicy() {
  const client = useQueryClient();
  return useMutation<MfaPolicy, ApiError, UpdateMfaPolicyInput>({
    mutationFn: async (input) => {
      const raw = await apiPut<unknown>("/system/settings/two-factor-policy", input);
      const policy = normalizeMfaPolicy(raw);
      if (policy === null) throw new Error("Invalid two-factor policy echo");
      return policy;
    },
    onSuccess: (policy) => {
      const value = JSON.stringify(policy);
      client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, (current) => {
        const entries = current ?? [];
        let found = false;
        const next = entries.map((entry) => {
          if (entry.key !== MFA_POLICY_KEY) return entry;
          found = true;
          return { ...entry, value };
        });
        if (!found) {
          next.push({
            key: MFA_POLICY_KEY,
            value,
            readOnly: false,
            envOverridden: false,
          });
        }
        return next;
      });
      return client.invalidateQueries({ queryKey: queryKeys.systemSettings.all });
    },
  });
}

/**
 * The admin DLP analysis model state (Phase 280, DLP-01, D-04/D-10): stored
 * setting, server-resolved target, runtime egress flag and the
 * server-classified model catalog. The payload is untrusted input validated
 * with `normalizeDlpModelState` — a malformed 2xx is an error, never guessed
 * or stale data. Respects the token gate like the other authenticated reads.
 */
export function useDlpModelState(enabled = true) {
  return useQuery<DlpModelState, ApiError>({
    queryKey: queryKeys.dlp.model,
    queryFn: async () => {
      const state = normalizeDlpModelState(await apiGet<unknown>("/system/settings/dlp-model"));
      if (state === null) throw new Error("Invalid DLP model state");
      return state;
    },
    enabled: enabled && hasToken(),
    staleTime: 30_000,
  });
}

const DLP_MODEL_KEY = "DLP_MODEL";

/**
 * One whole-value write of the global DLP analysis model (Phase 280, DLP-01,
 * D-04/D-10) through `PUT /api/system/settings/dlp-model`. The 200 body is the
 * resolved echo — untrusted input validated with `normalizeDlpModelEcho`: an
 * invalid echo is a failure, so the panel shows `saveError` and the cache is
 * never seeded. The validated echo is stored into the cached `DLP_MODEL` entry
 * as `""` for the automatic sentinel or JSON for an explicit selection
 * (preserving `readOnly`/`envOverridden` and every other row, upserting when
 * absent) before both the settings read and the DLP model state are
 * invalidated. The invalidation promise is returned so `isPending` lasts until
 * both refetches land.
 */
export function useUpdateDlpModel() {
  const client = useQueryClient();
  return useMutation<DlpModelEcho, ApiError, DlpModelSetting>({
    mutationFn: async (setting) => {
      const raw = await apiPut<unknown>("/system/settings/dlp-model", setting);
      const echo = normalizeDlpModelEcho(raw);
      if (echo === null) throw new Error("Invalid DLP model echo");
      return echo;
    },
    onSuccess: (echo) => {
      const value = dlpModelSettingValue(echo.setting);
      client.setQueryData<SettingsEntry[]>(queryKeys.systemSettings.all, (current) => {
        const entries = current ?? [];
        let found = false;
        const next = entries.map((entry) => {
          if (entry.key !== DLP_MODEL_KEY) return entry;
          found = true;
          return { ...entry, value };
        });
        if (!found) {
          next.push({
            key: DLP_MODEL_KEY,
            value,
            readOnly: false,
            envOverridden: false,
          });
        }
        return next;
      });
      return Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.systemSettings.all }),
        client.invalidateQueries({ queryKey: queryKeys.dlp.model }),
      ]);
    },
  });
}

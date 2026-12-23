// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Auth query hooks — adapted from
 * `simmetric-chat/packages/frontend/src/queries/useAuth.ts`.
 *
 * Differences from the legacy client: enabled-gates use the SSR-safe
 * `hasToken()` (never `localStorage` directly), and the login mutation writes
 * the token through the reactive store so the auth gate re-renders.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { apiGet, apiPost, ApiError } from "@/lib/api";
import { clearToken, hasToken, setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  avatar: string | null;
  customInstructions: string | null;
  textSize: string | null;
  mustChangePassword: boolean;
  hasOnboarded: boolean;
  roles: { id: string; name: string; isDefault: boolean }[];
  permissions: string[];
}

export interface LoginInput {
  username: string;
  password: string;
}

/**
 * What `POST /auth/login` can resolve to once the login guard is registered.
 * There is deliberately NO `kind: "error"` member: a non-outcome failure stays
 * a thrown `ApiError` and the form's existing error string renders it.
 *
 * `uiUrl` is SERVER-SUPPLIED on every plugin arm that carries it: the plugin
 * owns its namespace and hands the host the host-static chunk URL. The
 * community bundle never embeds a plugin asset prefix (Phase 241 PLG-06), so a
 * plugin arm without a usable `uiUrl` fails closed instead of guessing one.
 *
 * Phase 279 (D-07/D-18): the core TOTP factor adds `totp` / `enroll` arms and
 * the core `lockedCore` / `unavailableCore` arms, all WITHOUT `uiUrl` — a native
 * core challenge never loads a plugin chunk.
 */
export type LoginOutcome =
  | { kind: "success"; payload: { user: AuthUser; token: string } }
  | { kind: "mfa"; challengeId: string; expiresAt: string; uiUrl: string }
  | { kind: "locked"; retryAfterSeconds: number; uiUrl: string }
  | { kind: "unavailable"; uiUrl: string }
  | { kind: "totp"; challengeId: string; expiresAt: string }
  | { kind: "enroll"; enrollmentToken: string; expiresAt: string }
  | { kind: "lockedCore"; retryAfterSeconds: number }
  | { kind: "unavailableCore" };

/** The 2xx bodies the core login route can answer. */
type LoginResponse =
  | { user: AuthUser; token: string }
  | { mfaRequired: true; challengeId: string; expiresAt: string; uiUrl: string }
  | { mfaRequired: true; factor: "totp"; challengeId: string; expiresAt: string }
  | { mfaRequired: true; factor: "enroll"; enrollmentToken: string; expiresAt: string };

const UNRECOGNIZED_LOGIN_RESPONSE = "Unrecognized login response";

/** The documented lockout window when the server sends no usable value. */
const DEFAULT_LOCKOUT_SECONDS = 900;

/**
 * Accept the server's chunk URL or refuse the outcome. There is no client-side
 * fallback: inventing a plugin namespace would both break the community
 * bundle contract and guess at a path the plugin never advertised.
 */
function readGateUrl(value: unknown): string {
  if (typeof value === "string" && value.length > 0) return value;
  throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
}

function readRetryAfterSeconds(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_LOCKOUT_SECONDS;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** `uiUrl` absent/null on a refusal is a CORE arm; a malformed string is not. */
function hasUiUrlKey(details: Record<string, unknown>): boolean {
  return details["uiUrl"] !== undefined && details["uiUrl"] !== null;
}

export interface MenuSectionsResponse {
  menuSections: string[];
  settingsSections: string[];
  settingsModify?: string[];
  settingsSubSections?: string[];
  settingsSubSectionModify?: string[];
}

/** Shared `/auth/me` query definition, reused when a deferred caller needs the user id. */
export const meQueryOptions = {
  queryKey: queryKeys.auth.me,
  queryFn: () => apiGet<AuthUser>("/auth/me"),
  staleTime: 5 * 60 * 1000,
} as const;

export function useMe(enabled = true) {
  return useQuery<AuthUser, ApiError>({
    ...meQueryOptions,
    enabled: enabled && hasToken(),
  });
}

export function useMenuSections(enabled = true) {
  return useQuery<MenuSectionsResponse, ApiError>({
    queryKey: queryKeys.auth.menuSections,
    queryFn: () => apiGet<MenuSectionsResponse>("/roles/me/menu-sections"),
    enabled: enabled && hasToken(),
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Forced first-login rotation: clears `mustChangePassword` server-side and
 * stamps the credential epoch, which REVOKES the caller's current token. The
 * caller must therefore log in again with the new password (the rotation
 * screen does that immediately).
 */
export function useSetInitialPassword() {
  return useMutation<{ message?: string; token?: string }, ApiError, { newPassword: string }>({
    mutationFn: (input) => apiPost("/auth/set-initial-password", input),
  });
}

export function useLogin() {
  const queryClient = useQueryClient();

  /**
   * The ONE host-side completion path (Phase 12, D-10). The success arm of
   * `mutationFn` and the plugin gate's `onCompleted` both call it, so the token
   * is written exactly once, through the same reactive store and the same
   * cache keys.
   */
  const completeLogin = useCallback(
    (payload: { user: unknown; token: string }): void => {
      setToken(payload.token);
      queryClient.setQueryData(queryKeys.auth.me, payload.user);
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.menuSections });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all });
    },
    [queryClient],
  );

  const mutation = useMutation<LoginOutcome, ApiError, LoginInput>({
    /**
     * The union is resolved HERE, not in `onSuccess`: react-query discards the
     * return value of `onSuccess`, so a challenge/lockout built there could
     * never reach the form. Storage and cache work runs only on the success
     * arm (Pitfall 2): a 2xx without a token is never a login.
     */
    mutationFn: async (input: LoginInput): Promise<LoginOutcome> => {
      try {
        const data = await apiPost<LoginResponse>("/auth/login", input);
        if (data === null || typeof data !== "object") {
          throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
        }
        if ("mfaRequired" in data) {
          if (data.mfaRequired !== true) throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
          const body = data as unknown as Record<string, unknown>;
          const factor = body["factor"];
          if (factor === "totp") {
            const challengeId = readNonEmptyString(body["challengeId"]);
            const expiresAt = readString(body["expiresAt"]);
            if (challengeId === null || expiresAt === null) {
              throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
            }
            return { kind: "totp", challengeId, expiresAt };
          }
          if (factor === "enroll") {
            const enrollmentToken = readNonEmptyString(body["enrollmentToken"]);
            const expiresAt = readString(body["expiresAt"]);
            if (enrollmentToken === null || expiresAt === null) {
              throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
            }
            return { kind: "enroll", enrollmentToken, expiresAt };
          }
          // Any other factor value is never guessed into a plugin or core arm.
          if (factor !== undefined) throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
          const plugin = data as { challengeId: string; expiresAt: string; uiUrl: unknown };
          return {
            kind: "mfa",
            challengeId: plugin.challengeId,
            expiresAt: plugin.expiresAt,
            uiUrl: readGateUrl(plugin.uiUrl),
          };
        }
        if (typeof data.token === "string" && data.token.length > 0) {
          completeLogin({ user: data.user, token: data.token });
          return { kind: "success", payload: { user: data.user, token: data.token } };
        }
        throw new Error(UNRECOGNIZED_LOGIN_RESPONSE);
      } catch (err) {
        if (err instanceof ApiError) {
          // The MFA wire codes arrive FLAT in the body, so `throwApiError`
          // leaves `code` undefined and puts the body in `details` (Pitfall 3).
          const details = (err.details ?? {}) as Record<string, unknown>;
          const code = typeof details["code"] === "string" ? details["code"] : err.code;
          if (code === "mfa_locked") {
            const retryAfterSeconds = readRetryAfterSeconds(details["retryAfterSeconds"]);
            if (!hasUiUrlKey(details)) {
              return { kind: "lockedCore", retryAfterSeconds };
            }
            return { kind: "locked", retryAfterSeconds, uiUrl: readGateUrl(details["uiUrl"]) };
          }
          if (code === "mfa_unavailable") {
            if (!hasUiUrlKey(details)) {
              return { kind: "unavailableCore" };
            }
            return { kind: "unavailable", uiUrl: readGateUrl(details["uiUrl"]) };
          }
        }
        // Plain 401, `mfa_sso_deferred` (A-04, not completable here) and
        // network failures reject so the form's existing error rendering runs.
        throw err;
      }
    },
  });

  return { ...mutation, completeLogin };
}

/**
 * Bounded wait for the best-effort server-side revocation. Logout must never
 * be blocked by the network: after this window the local session is cleared
 * regardless of whether the server ever answers.
 */
export const LOGOUT_REQUEST_TIMEOUT_MS = 3000;

/** Server answer of `POST /auth/logout` — honest about whether the write landed. */
export interface LogoutResult {
  revoked: boolean;
  reason?: string;
}

export function useLogout() {
  const queryClient = useQueryClient();

  return useMutation<LogoutResult | undefined, ApiError, void>({
    mutationFn: async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), LOGOUT_REQUEST_TIMEOUT_MS);
      });

      try {
        // Best-effort revocation BEFORE the local token goes away: apiPost
        // reads the token store for the Authorization header, so the request
        // carries the very token it is revoking.
        return await Promise.race([
          apiPost<LogoutResult>("/auth/logout", {}),
          timeoutPromise,
        ]);
      } catch {
        // Swallow every failure — network error, 401, 5xx, abort. Logout is
        // best-effort by contract; the local clear below always happens.
        return undefined;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        // Unconditional: the mutationFn never throws, so onSuccess always runs.
        clearToken();
      }
    },
    onSuccess: () => {
      queryClient.clear();
    },
  });
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPost, ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  normalizeMfaEnrollStart,
  normalizeMfaStatus,
  normalizeRecoveryCodes,
  type MfaEnrollStart,
  type MfaStatus,
} from "@/lib/mfa-normalize";
import { queryKeys } from "@/lib/query-keys";
import { shouldRetry } from "@/lib/query-client";
import type { AuthUser } from "@/queries/use-auth";

const INVALID_RESPONSE = "invalid_response";
const DEFAULT_LOCKOUT_SECONDS = 900;

function invalidResponse(): ApiError {
  return new ApiError(200, INVALID_RESPONSE, undefined, INVALID_RESPONSE);
}

function retryUnlessUnreadable(failureCount: number, error: ApiError): boolean {
  if (error.code === INVALID_RESPONSE) return false;
  return shouldRetry(failureCount, error);
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRetryAfterSeconds(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_LOCKOUT_SECONDS;
}

/** @public — refusal code union pinned by use-mfa tests. */
export type MfaVerifyRefusalCode =
  | "invalid_challenge"
  | "challenge_used"
  | "challenge_expired"
  | "invalid_code"
  | "invalid_recovery"
  | "mfa_locked"
  | "mfa_unavailable"
  | "rate_limited"
  | "unknown";

export type MfaVerifyOutcome =
  | { kind: "success"; payload: { user: AuthUser; token: string } }
  | { kind: "mfa"; challengeId: string; expiresAt: string; uiUrl: string }
  | { kind: "refused"; code: MfaVerifyRefusalCode; retryAfterSeconds?: number };

export type MfaConfirmOutcome =
  | { kind: "settings"; recoveryCodes: string[] }
  | { kind: "session"; recoveryCodes: string[]; user: AuthUser; token: string }
  | {
      kind: "pluginChallenge";
      recoveryCodes: string[];
      challengeId: string;
      expiresAt: string;
      uiUrl: string;
    }
  | {
      kind: "gated";
      recoveryCodes: string[];
      code: "mfa_locked" | "mfa_unavailable";
      retryAfterSeconds?: number;
    };

export interface MfaVerifyInput {
  challengeId: string;
  code: string;
}

export interface StartMfaEnrollmentInput {
  password: string;
  /** Current TOTP/recovery code for D-21 re-enrollment; omitted on first setup. */
  code?: string;
  /** Login-enroll token issued by a policy-covered login; omitted in settings. */
  enrollmentToken?: string;
}

export interface ConfirmMfaEnrollmentInput {
  code: string;
  enrollmentToken?: string;
}

export interface MfaReauthInput {
  password: string;
  code: string;
}

const VERIFY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "invalid_challenge",
  "challenge_used",
  "challenge_expired",
  "invalid_code",
  "invalid_recovery",
  "mfa_locked",
  "mfa_unavailable",
]);

function toRefused(code: string, retryAfterSeconds?: number): MfaVerifyOutcome {
  if (!VERIFY_REFUSAL_CODES.has(code)) {
    return { kind: "refused", code: "unknown" };
  }
  const refusal = code as MfaVerifyRefusalCode;
  return retryAfterSeconds === undefined
    ? { kind: "refused", code: refusal }
    : { kind: "refused", code: refusal, retryAfterSeconds };
}

/**
 * `POST /auth/mfa/verify` — public core TOTP challenge verification (D-09).
 * Resolves an outcome for every HTTP answer; never throws an unlocalized string
 * into the UI and never calls `completeLogin` (the caller owns the session).
 */
export function useMfaVerify() {
  return useMutation<MfaVerifyOutcome, ApiError, MfaVerifyInput>({
    mutationFn: async (input): Promise<MfaVerifyOutcome> => {
      try {
        const raw = await apiPost<unknown>("/auth/mfa/verify", {
          challengeId: input.challengeId,
          code: input.code,
        });
        const record = asRecord(raw);
        if (record !== null) {
          if (record["mfaRequired"] === true) {
            const challengeId = readNonEmptyString(record["challengeId"]);
            const expiresAt = readString(record["expiresAt"]);
            const uiUrl = readNonEmptyString(record["uiUrl"]);
            if (challengeId === null || expiresAt === null || uiUrl === null) {
              return { kind: "refused", code: "unknown" };
            }
            return { kind: "mfa", challengeId, expiresAt, uiUrl };
          }
          const token = readNonEmptyString(record["token"]);
          const user = asRecord(record["user"]);
          if (token !== null && user !== null) {
            return {
              kind: "success",
              payload: { user: user as unknown as AuthUser, token },
            };
          }
        }
        return { kind: "refused", code: "unknown" };
      } catch (err: unknown) {
        if (err instanceof ApiError) {
          if (err.status === 429) return { kind: "refused", code: "rate_limited" };
          const details = asRecord(err.details) ?? {};
          const rawCode = typeof details["code"] === "string" ? details["code"] : err.code;
          if (typeof rawCode === "string") {
            const retryAfterSeconds =
              rawCode === "mfa_locked"
                ? readRetryAfterSeconds(details["retryAfterSeconds"])
                : undefined;
            return toRefused(rawCode, retryAfterSeconds);
          }
        }
        return { kind: "refused", code: "unknown" };
      }
    },
  });
}

/**
 * `GET /auth/mfa/status` — the caller's normalized TOTP state. Never retries an
 * unreadable 2xx, and never guesses "active" on a malformed payload.
 */
export function useMfaStatus() {
  return useQuery<MfaStatus, ApiError>({
    queryKey: queryKeys.mfa.status,
    queryFn: async () => {
      const status = normalizeMfaStatus(await apiGet<unknown>("/auth/mfa/status"));
      if (status === null) throw invalidResponse();
      return status;
    },
    enabled: hasToken(),
    staleTime: 0,
    retry: retryUnlessUnreadable,
  });
}

/**
 * `POST /auth/mfa/enroll/start` — returns the one-time enrollment secret and
 * URI straight to the caller. Nothing is written to the query cache.
 */
export function useStartMfaEnrollment() {
  return useMutation<MfaEnrollStart, ApiError, StartMfaEnrollmentInput>({
    mutationFn: async (input) => {
      const body: Record<string, unknown> = { password: input.password };
      if (input.code !== undefined) body["code"] = input.code;
      if (input.enrollmentToken !== undefined) body["enrollmentToken"] = input.enrollmentToken;
      const start = normalizeMfaEnrollStart(await apiPost<unknown>("/auth/mfa/enroll/start", body));
      if (start === null) throw invalidResponse();
      return start;
    },
  });
}

/**
 * `POST /auth/mfa/enroll/confirm` — promotes the pending secret and returns the
 * 10 one-time recovery codes in every guard outcome (D-05/D-10/D-18). The
 * login-enroll flow never calls `completeLogin` or touches the session cache;
 * only the settings flow invalidates the status query.
 */
export function useConfirmMfaEnrollment() {
  const client = useQueryClient();
  return useMutation<MfaConfirmOutcome, ApiError, ConfirmMfaEnrollmentInput>({
    mutationFn: async (input): Promise<MfaConfirmOutcome> => {
      const body: Record<string, unknown> = { code: input.code };
      if (input.enrollmentToken !== undefined) body["enrollmentToken"] = input.enrollmentToken;
      try {
        const raw = await apiPost<unknown>("/auth/mfa/enroll/confirm", body);
        const record = asRecord(raw);
        if (record === null) throw invalidResponse();

        const recoveryCodes = normalizeRecoveryCodes(record["recoveryCodes"]);
        if (recoveryCodes === null) throw invalidResponse();

        if (record["mfaRequired"] === true) {
          const challengeId = readNonEmptyString(record["challengeId"]);
          const expiresAt = readString(record["expiresAt"]);
          const uiUrl = readNonEmptyString(record["uiUrl"]);
          if (challengeId === null || expiresAt === null || uiUrl === null) {
            throw invalidResponse();
          }
          return { kind: "pluginChallenge", recoveryCodes, challengeId, expiresAt, uiUrl };
        }

        const token = readNonEmptyString(record["token"]);
        if (token !== null) {
          const user = asRecord(record["user"]);
          if (user === null) throw invalidResponse();
          return {
            kind: "session",
            recoveryCodes,
            user: user as unknown as AuthUser,
            token,
          };
        }

        // A token-based (login-enroll) confirm must end in a session, a plugin
        // challenge or a gated guard outcome; bare codes are not a login.
        if (input.enrollmentToken !== undefined) throw invalidResponse();
        return { kind: "settings", recoveryCodes };
      } catch (err: unknown) {
        if (err instanceof ApiError) {
          const details = asRecord(err.details) ?? {};
          const code = typeof details["code"] === "string" ? details["code"] : err.code;
          if (code === "mfa_locked" || code === "mfa_unavailable") {
            const recoveryCodes = normalizeRecoveryCodes(details["recoveryCodes"]);
            if (recoveryCodes !== null) {
              if (code === "mfa_locked") {
                return {
                  kind: "gated",
                  recoveryCodes,
                  code,
                  retryAfterSeconds: readRetryAfterSeconds(details["retryAfterSeconds"]),
                };
              }
              return { kind: "gated", recoveryCodes, code };
            }
          }
        }
        throw err;
      }
    },
    onSuccess: (outcome) => {
      if (outcome.kind !== "settings") return undefined;
      return client.invalidateQueries({ queryKey: queryKeys.mfa.status });
    },
  });
}

/**
 * `POST /auth/mfa/disable` — password + current TOTP/recovery code. The status
 * invalidation promise is returned so `isPending` lasts until the refetch lands.
 */
export function useDisableMfa() {
  const client = useQueryClient();
  return useMutation<void, ApiError, MfaReauthInput>({
    mutationFn: async (input) => {
      await apiPost<unknown>("/auth/mfa/disable", {
        password: input.password,
        code: input.code,
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.mfa.status }),
  });
}

/**
 * `POST /auth/mfa/recovery-codes/regenerate` — returns the replacement 10 codes
 * to the caller (one-time) and invalidates the status query.
 */
export function useRegenerateRecoveryCodes() {
  const client = useQueryClient();
  return useMutation<string[], ApiError, MfaReauthInput>({
    mutationFn: async (input) => {
      const raw = await apiPost<unknown>("/auth/mfa/recovery-codes/regenerate", {
        password: input.password,
        code: input.code,
      });
      const record = asRecord(raw);
      const recoveryCodes = normalizeRecoveryCodes(record?.["recoveryCodes"]);
      if (recoveryCodes === null) throw invalidResponse();
      return recoveryCodes;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.mfa.status }),
  });
}

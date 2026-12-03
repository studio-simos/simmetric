// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Auth lifecycle hooks — the public, token-less endpoints the first-run
 * wizard and the self-service pages consume. Adapted from the legacy tree's
 * `src/queries/useAuthLifecycle.ts`.
 *
 * Only `useInitialize` writes a token (the 201 answer auto-logs the new
 * admin); registration and password reset never do.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPost, type ApiError } from "@/lib/api";
import { normalizeAuthConfig, type AuthConfig } from "@/lib/auth-config-normalize";
import { setToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import type { AuthUser } from "@/queries/use-auth";

export type { AuthConfig } from "@/lib/auth-config-normalize";

type SetupWizardMode = "active" | "completed";

export interface SystemInitialized {
  initialized: boolean;
  setupWizardMode: SetupWizardMode;
}

export interface InitializeConfig {
  LLM_PROVIDER?: "ollama" | "openai" | "anthropic" | "openrouter" | undefined;
  LLM_MODEL?: string | undefined;
  LLM_API_KEY?: string | undefined;
  LLM_API_BASE_URL?: string | undefined;
  OLLAMA_BASE_URL?: string | undefined;
  VECTOR_DB_PROVIDER?: "lancedb" | "qdrant" | "pgvector" | "chroma" | "milvus" | undefined;
  VECTOR_DB_URL?: string | undefined;
}

export interface InitializeInput {
  username: string;
  email: string;
  password: string;
  config?: InitializeConfig | undefined;
}

export interface InitializeResult {
  user: AuthUser;
  token: string;
}

export interface ProbeLlmInput {
  provider: string;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
}

export interface ProbeLlmResult {
  ok: boolean;
  models?: string[];
  error?: string;
}

export interface ProbeVectorInput {
  provider: string;
  url?: string | undefined;
}

export interface ProbeVectorResult {
  ok: boolean;
  error?: string;
}

export interface SelfRegisterInput {
  username: string;
  email: string;
  password: string;
  confirmPassword: string;
}

export interface SelfRegisterResult {
  user: { id: string };
  token: string;
}

export interface ForgotPasswordInput {
  identifier: string;
}

export interface ResetPasswordInput {
  token: string;
  password: string;
  confirmPassword: string;
}

export interface MessageResult {
  message: string;
}

/** `GET /system/is-initialized` — public, decides wizard-vs-login. */
export function useSystemIsInitialized(enabled = true) {
  return useQuery<SystemInitialized, ApiError>({
    queryKey: queryKeys.authLifecycle.systemInitialized,
    queryFn: () => apiGet<SystemInitialized>("/system/is-initialized"),
    enabled,
    retry: 0,
    staleTime: 30_000,
  });
}

/** `POST /system/initialize` — creates the first admin and logs them in. */
export function useInitialize() {
  const queryClient = useQueryClient();

  return useMutation<InitializeResult, ApiError, InitializeInput>({
    mutationFn: (input) => apiPost<InitializeResult>("/system/initialize", input),
    onSuccess: (data) => {
      setToken(data.token);
      queryClient.setQueryData(queryKeys.auth.me, data.user);
      void queryClient.invalidateQueries({ queryKey: queryKeys.authLifecycle.systemInitialized });
    },
  });
}

/** `POST /system/probe-llm` — non-blocking connectivity check. */
export function useProbeLlm() {
  return useMutation<ProbeLlmResult, ApiError, ProbeLlmInput>({
    mutationFn: (input) => apiPost<ProbeLlmResult>("/system/probe-llm", input),
  });
}

/** `POST /system/probe-vector` — non-blocking connectivity check. */
export function useProbeVector() {
  return useMutation<ProbeVectorResult, ApiError, ProbeVectorInput>({
    mutationFn: (input) => apiPost<ProbeVectorResult>("/system/probe-vector", input),
  });
}

export interface UseAuthConfigOptions {
  /** Disable the query entirely (e.g. before a token is known). */
  enabled?: boolean;
  /**
   * Whether a new consumer mounting on a FAILED query restarts the fetch.
   * Default `true` — a form that mounts after a transient failure recovers.
   * The header passes `false`: it is mounted inside a parent gated on
   * `isPending`, and a refetch flips the query back to pending with no data,
   * unmounting the header, which then retries on its next mount (4608 fetches
   * in 500 ms before Phase 256). A never-fetched query still loads on mount.
   */
  retryOnMount?: boolean;
}

/** `GET /auth/auth-config` — public policy for the login/register pages. */
export function useAuthConfig(options: UseAuthConfigOptions = {}) {
  const { enabled = true, retryOnMount = true } = options;
  return useQuery<AuthConfig, ApiError>({
    queryKey: queryKeys.authLifecycle.authConfig,
    queryFn: async () => normalizeAuthConfig(await apiGet<unknown>("/auth/auth-config")),
    enabled,
    retry: 0,
    // todo 2026-11-29 (256 WR-01): the anti-loop default is scoped per consumer
    // — the header opts out, the forms keep retry-on-mount.
    retryOnMount,
    staleTime: 30_000,
  });
}

/** `POST /auth/register` — the returned token is deliberately ignored. */
export function useSelfRegister() {
  return useMutation<SelfRegisterResult, ApiError, SelfRegisterInput>({
    mutationFn: (input) => apiPost<SelfRegisterResult>("/auth/register", input),
  });
}

/** `POST /auth/forgot-password` — the answer is uniform for hit, miss and 429. */
export function useForgotPassword() {
  return useMutation<MessageResult, ApiError, ForgotPasswordInput>({
    mutationFn: (input) => apiPost<MessageResult>("/auth/forgot-password", input),
  });
}

/** `POST /auth/reset-password` — a single-use token, never stored. */
export function useConfirmPasswordReset() {
  return useMutation<MessageResult, ApiError, ResetPasswordInput>({
    mutationFn: (input) => apiPost<MessageResult>("/auth/reset-password", input),
  });
}

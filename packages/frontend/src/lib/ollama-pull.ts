// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Ollama model pull: known-model suggestions and the SSE reader for
 * `POST /providers/:providerId/models/pull`.
 *
 * The endpoint answers a stream, so `apiPost` is unusable here — it buffers
 * the whole body as JSON. This module keeps the transport in one place and
 * leaves the React wiring to the provider card.
 */

import { API_BASE } from "@/lib/api";
import { clearToken, getToken } from "@/lib/auth-token";
import { drainSseFrames, type SseFrame } from "@/lib/sse-frames";

/** The most common Ollama names, used as the download autocomplete list. */
export const KNOWN_OLLAMA_MODELS: readonly string[] = [
  "llama3.1",
  "deepseek-r1",
  "nomic-embed-text",
  "llama3.2",
  "gemma3",
  "qwen2.5",
  "qwen3",
  "mistral",
  "gemma2",
  "llama3",
  "gemma4",
  "qwen2.5-coder",
  "phi3",
  "qwen3.5",
  "llava",
  "mxbai-embed-large",
  "gpt-oss",
  "qwen3-coder",
  "phi4",
  "qwen",
  "llama2",
  "gemma",
  "glm-ocr",
  "qwen2",
  "codellama",
  "mistral-nemo",
  "bge-m3",
  "minicpm-v",
  "tinyllama",
  "qwen3.6",
  "qwen3-vl",
  "llama3.2-vision",
  "deepseek-coder",
  "llama3.3",
  "smollm2",
  "deepseek-v3",
  "qwen2.5vl",
  "qwen3-embedding",
  "phi4-mini",
  "llava-llama3",
];

/**
 * An empty input offers the first `limit` known names; anything else is a
 * case-insensitive substring filter in list order.
 */
export function filterOllamaSuggestions(
  input: string,
  known: readonly string[] = KNOWN_OLLAMA_MODELS,
  limit = 8,
): string[] {
  const trimmed = input.trim();
  if (trimmed.length === 0) return known.slice(0, limit);
  const needle = trimmed.toLowerCase();
  return known.filter((name) => name.toLowerCase().includes(needle));
}

export interface OllamaPullProgress {
  status: string;
  digest?: string;
  total?: number;
  completed?: number;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Percent only when the server sent both counters; never a made-up zero. */
export function pullPercent(progress: OllamaPullProgress): number | null {
  const total = asFiniteNumber(progress.total);
  const completed = asFiniteNumber(progress.completed);
  if (total === null || total <= 0 || completed === null) return null;
  const percent = Math.round((completed / total) * 100);
  return Math.min(100, Math.max(0, percent));
}

export interface PullOllamaModelArgs {
  providerId: string;
  modelName: string;
  signal: AbortSignal;
  onProgress: (progress: OllamaPullProgress) => void;
  onDone: (modelName: string) => void;
  onError: (message: string) => void;
}

const GENERIC_ERROR = "Download failed";

function isAbort(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

function errorMessageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

/** `{ error: { message } }` (canonical envelope), `{ error: "…" }` (legacy). */
async function readErrorMessage(response: Response): Promise<string> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const error = asRecord(body)?.["error"];
  if (typeof error === "string" && error.trim().length > 0) return error;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0) return message;
  }
  return response.statusText || GENERIC_ERROR;
}

function normalizeProgress(record: Record<string, unknown>): OllamaPullProgress {
  const progress: OllamaPullProgress = {
    status: typeof record["status"] === "string" ? record["status"] : "",
  };
  if (typeof record["digest"] === "string") progress.digest = record["digest"];
  const total = asFiniteNumber(record["total"]);
  if (total !== null) progress.total = total;
  const completed = asFiniteNumber(record["completed"]);
  if (completed !== null) progress.completed = completed;
  return progress;
}

/**
 * Reads the pull stream to its end. Resolves when the stream closes; the
 * outcome always arrives through one of the callbacks. An abort — the card's
 * unmount — resolves silently and touches no handler.
 */
export async function pullOllamaModel({
  providerId,
  modelName,
  signal,
  onProgress,
  onDone,
  onError,
}: PullOllamaModelArgs): Promise<void> {
  if (typeof window === "undefined") return;

  const token = getToken();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/providers/${providerId}/models/pull`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ modelName }),
      signal,
    });
  } catch (error: unknown) {
    if (isAbort(error, signal)) return;
    onError(errorMessageOf(error, GENERIC_ERROR));
    return;
  }

  if (!response.ok) {
    // Same session rule as apiFetch: a 401 invalidates the token globally.
    if (response.status === 401) clearToken();
    onError(await readErrorMessage(response));
    return;
  }

  if (!response.body) {
    onError(GENERIC_ERROR);
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatch = (frame: SseFrame): boolean => {
    const data = (() => {
      try {
        return asRecord(JSON.parse(frame.data));
      } catch {
        return null;
      }
    })();

    if (frame.event === "progress") {
      if (data) onProgress(normalizeProgress(data));
      return false;
    }
    if (frame.event === "done") {
      const resolved =
        data && typeof data["modelName"] === "string" ? data["modelName"] : modelName;
      onDone(resolved);
      return true;
    }
    if (frame.event === "error") {
      const message = data?.["error"];
      onError(
        typeof message === "string" && message.trim().length > 0 ? message : GENERIC_ERROR,
      );
      return true;
    }
    return false;
  };

  const cancel = async () => {
    try {
      await reader.cancel();
    } catch {
      // Already closed or cancelled: nothing left to release.
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const drained = drainSseFrames(buffer);
      buffer = drained.rest;
      let stopped = false;
      for (const frame of drained.frames) {
        if (dispatch(frame)) {
          stopped = true;
          break;
        }
      }
      if (stopped) {
        await cancel();
        return;
      }
    }

    // A final frame may lack its trailing blank line.
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const tail = drainSseFrames(`${buffer}\n\n`);
      for (const frame of tail.frames) {
        if (dispatch(frame)) {
          await cancel();
          return;
        }
      }
    }
  } catch (error: unknown) {
    if (isAbort(error, signal)) return;
    onError(errorMessageOf(error, GENERIC_ERROR));
  }
}

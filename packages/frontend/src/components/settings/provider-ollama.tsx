// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import {
  filterOllamaSuggestions,
  pullOllamaModel,
  pullPercent,
  type OllamaPullProgress,
} from "@/lib/ollama-pull";
import type { ProviderView } from "@/lib/provider-types";
import { queryKeys } from "@/lib/query-keys";

/** One poll per 3 seconds, bounded so a forgotten tab stops asking. */
export const OLLAMA_LOGIN_POLL_INTERVAL_MS = 3000;
export const OLLAMA_LOGIN_MAX_POLLS = 100;

/**
 * The Ollama-only block of a provider card: model download (write) and Cloud
 * login (admin). Both actions mirror a server gate, so the client never offers
 * one the server would refuse.
 */
export function OllamaProviderSettings({
  provider,
  canWrite,
  isAdmin,
}: {
  provider: ProviderView;
  canWrite: boolean;
  isAdmin: boolean;
}) {
  if (!canWrite && !isAdmin) return null;
  return (
    <div className="space-y-3 border-t pt-3">
      {canWrite ? <OllamaDownloadSection provider={provider} /> : null}
      {isAdmin ? <OllamaCloudLogin providerId={provider.id} /> : null}
    </div>
  );
}

export function OllamaDownloadSection({ provider }: { provider: ProviderView }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [modelName, setModelName] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [pulling, setPulling] = useState<{
    modelName: string;
    progress: OllamaPullProgress | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // The pull must die with the card: an orphaned reader would keep the stream
  // open and, on a long download, hold the connection for minutes.
  useEffect(
    () => () => {
      controllerRef.current?.abort();
    },
    [],
  );

  // Outside click closes the list. Registered only while it is open.
  useEffect(() => {
    if (!showSuggestions) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [showSuggestions]);

  const filtered = filterOllamaSuggestions(modelName);
  const progress = pulling?.progress ?? null;
  const percent = progress ? pullPercent(progress) : null;
  const statusText = progress?.status || t("settings.providers.download.title");
  const canStart = pulling === null && modelName.trim().length > 0;

  const choose = (name: string) => {
    setModelName(name);
    setActiveIndex(0);
    setShowSuggestions(false);
  };

  const startPull = async () => {
    const trimmed = modelName.trim();
    // A second pull would open a second stream against the same daemon.
    if (trimmed.length === 0 || pulling !== null) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setPulling({ modelName: trimmed, progress: null });
    setError(null);
    setShowSuggestions(false);

    await pullOllamaModel({
      providerId: provider.id,
      modelName: trimmed,
      signal: controller.signal,
      onProgress: (next) => {
        setPulling((current) => (current ? { ...current, progress: next } : current));
      },
      onDone: (resolvedName) => {
        toast.success(t("settings.providers.download.success", { model: resolvedName }));
        // The server already refreshed its model rows; the client caches are
        // still stale until both keys are invalidated.
        void client.invalidateQueries({ queryKey: queryKeys.providers.all });
        void client.invalidateQueries({ queryKey: queryKeys.providers.available });
        setModelName("");
        setShowSuggestions(false);
        setPulling(null);
        controllerRef.current = null;
      },
      onError: (message) => {
        setError(message);
        toast.error(`${t("settings.providers.download.failed")}: ${message}`);
        setPulling(null);
        controllerRef.current = null;
      },
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!showSuggestions) {
      if (event.key === "Enter") {
        event.preventDefault();
        void startPull();
      }
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((current) =>
          filtered.length === 0 ? 0 : (current + 1) % filtered.length,
        );
        break;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((current) =>
          filtered.length === 0 ? 0 : (current - 1 + filtered.length) % filtered.length,
        );
        break;
      case "Enter": {
        event.preventDefault();
        const selected = filtered[activeIndex] ?? filtered[0];
        if (selected) {
          choose(selected);
        } else {
          void startPull();
        }
        break;
      }
      case "Escape":
        event.preventDefault();
        setShowSuggestions(false);
        break;
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t("settings.providers.download.title")}</p>

      <div className="flex items-start gap-2">
        <div ref={containerRef} className="relative flex-1">
          <Input
            aria-label={t("settings.providers.download.inputLabel")}
            placeholder={t("settings.providers.download.placeholder")}
            autoComplete="off"
            value={modelName}
            disabled={pulling !== null}
            onChange={(event) => {
              setModelName(event.target.value);
              setActiveIndex(0);
              setShowSuggestions(true);
            }}
            onFocus={() => setShowSuggestions(true)}
            onKeyDown={onKeyDown}
          />
          {showSuggestions && filtered.length > 0 ? (
            <ul
              role="listbox"
              aria-label={t("settings.providers.download.suggestionsLabel")}
              className="absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-lg"
            >
              {filtered.map((name, index) => (
                <li
                  key={name}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={`cursor-pointer px-3 py-1.5 text-sm ${
                    index === activeIndex ? "bg-accent text-accent-foreground" : ""
                  }`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(name);
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  {name}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          disabled={!canStart}
          onClick={() => void startPull()}
        >
          {t("settings.providers.download.action")}
        </Button>
      </div>

      {pulling ? (
        <div className="space-y-1.5">
          <p role="status" className="text-xs text-muted-foreground">
            {t("settings.providers.download.progress", {
              model: pulling.modelName,
              status: statusText,
            })}
            {percent !== null
              ? ` ${t("settings.providers.download.percent", { percent })}`
              : null}
          </p>
          {percent !== null ? (
            <Progress
              value={percent}
              aria-label={t("settings.providers.download.progress", {
                model: pulling.modelName,
                status: statusText,
              })}
            />
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface OllamaLoginAnswer {
  status: "pending" | "authenticated";
  connectUrl?: string;
}

/** Only an http(s) URL is ever placed in an `href`. */
function validConnectUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function OllamaCloudLogin({ providerId }: { providerId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [state, setState] = useState<"idle" | "pending" | "authenticated">("idle");
  const [connectUrl, setConnectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptsRef = useRef(0);

  useEffect(
    () => () => {
      if (intervalRef.current !== null) clearInterval(intervalRef.current);
    },
    [],
  );

  const stopPolling = () => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  const invalidateProviderQueries = () => {
    // The server already refreshed its model rows after authenticated login;
    // the client caches are still stale until both keys are invalidated (D-05).
    void client.invalidateQueries({ queryKey: queryKeys.providers.all });
    void client.invalidateQueries({ queryKey: queryKeys.providers.available });
  };

  const describeError = (err: unknown): string => {
    if (err instanceof ApiError && err.status === 501) {
      return t("settings.providers.ollamaCloud.notDocker");
    }
    if (err instanceof ApiError && err.message) return err.message;
    return t("settings.providers.ollamaCloud.failed");
  };

  const pollOnce = async () => {
    attemptsRef.current += 1;
    try {
      const answer = await apiGet<OllamaLoginAnswer>(
        `/providers/${providerId}/ollama-login/status`,
      );
      if (answer.status === "authenticated") {
        stopPolling();
        attemptsRef.current = 0;
        setState("authenticated");
        invalidateProviderQueries();
        toast.success(t("settings.providers.ollamaCloud.success"));
        return;
      }
      const url = validConnectUrl(answer.connectUrl);
      if (url) setConnectUrl(url);
      if (attemptsRef.current >= OLLAMA_LOGIN_MAX_POLLS) {
        stopPolling();
        attemptsRef.current = 0;
        setState("idle");
        toast.error(t("settings.providers.ollamaCloud.timedOut"));
      }
    } catch (err: unknown) {
      stopPolling();
      attemptsRef.current = 0;
      const message = describeError(err);
      setError(message);
      setState("idle");
      toast.error(message);
    }
  };

  const startLogin = async () => {
    setError(null);
    setConnectUrl(null);
    setState("pending");
    try {
      const answer = await apiPost<OllamaLoginAnswer>(`/providers/${providerId}/ollama-login`, {});
      if (answer.status === "authenticated") {
        setState("authenticated");
        invalidateProviderQueries();
        toast.success(t("settings.providers.ollamaCloud.success"));
        return;
      }
      const url = validConnectUrl(answer.connectUrl);
      if (url) setConnectUrl(url);
      attemptsRef.current = 0;
      stopPolling();
      intervalRef.current = setInterval(() => {
        void pollOnce();
      }, OLLAMA_LOGIN_POLL_INTERVAL_MS);
    } catch (err: unknown) {
      const message = describeError(err);
      setError(message);
      setState("idle");
      toast.error(message);
    }
  };

  return (
    <div className="min-w-0 space-y-2">
      {state === "authenticated" ? (
        <Button type="button" size="sm" variant="outline" disabled>
          {t("settings.providers.ollamaCloud.success")}
        </Button>
      ) : state === "pending" ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled>
            {t("settings.providers.ollamaCloud.pending")}
          </Button>
          {connectUrl ? (
            <a
              href={connectUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 break-all text-xs text-primary underline underline-offset-2"
            >
              {t("settings.providers.ollamaCloud.openLink")}
            </a>
          ) : null}
        </div>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => void startLogin()}>
          {t("settings.providers.ollamaCloud.login")}
        </Button>
      )}

      {error ? (
        <p role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { CheckCircle2, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { isHttpUrl, messageFor, probeErrorCopyKey } from "@/lib/provider-form";
import {
  ENDPOINT_TYPES,
  type EndpointType,
  type ProbeProviderResult,
  type ProviderInput,
} from "@/lib/provider-types";
import { useCreateProvider, useProbeProvider } from "@/queries/use-providers";

/**
 * Default address per endpoint protocol (UI-SPEC §3). It is a prefill, not a
 * normalization: the value saved is whatever the admin typed, trimmed and
 * without the trailing slash (D-03).
 */
const ENDPOINT_DEFAULT_BASE_URL: Record<EndpointType, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

type FieldErrors = { name?: string | undefined; baseUrl?: string | undefined; apiKey?: string | undefined };

/** At most this many model names stay visible; the rest collapse into a count. */
const VISIBLE_MODELS = 8;

/**
 * The dedicated generic-provider dialog (D-01). It owns the whole form — the
 * key and the probe outcome are component state and die with the dialog: no
 * storage, no query entry, no toast carrying the outcome (T-258-16). The probe
 * mutation is keyed and `gcTime: 0` (see `useProbeProvider`), so its variables
 * are collected when the dialog unmounts rather than lingering in the cache.
 */
export function CustomProviderDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const createProvider = useCreateProvider();
  const probeProvider = useProbeProvider();

  const [endpointType, setEndpointType] = useState<EndpointType>("openai");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState(ENDPOINT_DEFAULT_BASE_URL.openai);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [probeResult, setProbeResult] = useState<ProbeProviderResult | null>(null);

  const busy = createProvider.isPending;
  const probing = probeProvider.isPending;
  const canProbe = isHttpUrl(baseUrl.trim()) && apiKey.trim().length > 0;

  // A monotonic token, not just the reset below: a probe answer that lands after
  // the values changed must be DROPPED, otherwise the resolved callback writes an
  // outcome that describes values no longer on screen (security review, 2026-11-28).
  const probeSeq = useRef(0);

  // Any change to the values the probe ran against invalidates its outcome: an
  // old green must not look valid for new values (T-258-11).
  const invalidateProbe = () => {
    probeSeq.current += 1;
    setProbeResult(null);
  };

  const changeEndpointType = (next: EndpointType) => {
    setBaseUrl((current) =>
      current === "" || current === ENDPOINT_DEFAULT_BASE_URL[endpointType]
        ? ENDPOINT_DEFAULT_BASE_URL[next]
        : current,
    );
    setEndpointType(next);
    invalidateProbe();
  };

  const changeBaseUrl = (value: string) => {
    setBaseUrl(value);
    setFieldErrors((current) => ({ ...current, baseUrl: undefined }));
    invalidateProbe();
  };

  const changeApiKey = (value: string) => {
    setApiKey(value);
    setFieldErrors((current) => ({ ...current, apiKey: undefined }));
    invalidateProbe();
  };

  const changeName = (value: string) => {
    setName(value);
    setFieldErrors((current) => ({ ...current, name: undefined }));
  };

  const submit = () => {
    const nextName = name.trim();
    const nextUrl = baseUrl.trim().replace(/\/+$/, "");
    const nextKey = apiKey.trim();

    // The message belongs to its field, not to a form-wide banner (UI-SPEC §2):
    // every message is attached to the input it describes through aria-describedby.
    const nextErrors: FieldErrors = {};
    if (!nextName) nextErrors.name = t("settings.providers.custom.nameRequired");
    if (!isHttpUrl(nextUrl)) nextErrors.baseUrl = t("settings.providers.dialog.baseUrlInvalid");
    if (!nextKey) nextErrors.apiKey = t("settings.providers.custom.apiKeyRequired");
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setError(null);

    const input: ProviderInput = {
      name: nextName,
      type: "generic",
      endpointType,
      baseUrl: nextUrl,
      apiKey: nextKey,
    };
    createProvider.mutate(input, {
      onSuccess: () => {
        toast.success(t("settings.providers.custom.created"));
        onClose();
      },
      onError: (err) =>
        setError(
          messageFor(
            err,
            t("settings.providers.custom.createError"),
            t("settings.providers.sectionLocked"),
          ),
        ),
    });
  };

  const probe = () => {
    const seq = probeSeq.current + 1;
    probeSeq.current = seq;
    const settle = (result: ProbeProviderResult) => {
      // The answer belongs to the values captured at dispatch: if any of them
      // changed while the request was in flight, the outcome is stale and stays out.
      if (probeSeq.current === seq) setProbeResult(result);
    };
    setError(null);
    probeProvider.mutate(
      { endpointType, baseUrl: baseUrl.trim(), apiKey: apiKey.trim() },
      {
        onSuccess: (result) => settle(result),
        onError: (err) =>
          settle({
            ok: false,
            error: messageFor(err, t("common.error"), t("settings.providers.sectionLocked")),
          }),
      },
    );
  };

  // Remote names are untrusted list keys: an endpoint may repeat one, so the
  // display list is de-duplicated (order preserved) before it renders.
  const models = Array.from(new Set(probeResult?.models ?? []));
  const visibleModels = models.slice(0, VISIBLE_MODELS);
  const hiddenModels = models.length - visibleModels.length;
  const endpointTypeLabel = t(`settings.providers.endpointType.${endpointType}`);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("settings.providers.custom.title")}</DialogTitle>
          <DialogDescription>{t("settings.providers.custom.description")}</DialogDescription>
        </DialogHeader>

        {/* noValidate: the field checks below own the messages (the native
            bubble from type="url" would pre-empt the localized error line). */}
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="custom-provider-endpoint-type">
                {t("settings.providers.custom.endpointType")}
              </Label>
              <NativeSelect
                id="custom-provider-endpoint-type"
                className="h-9 w-full"
                value={endpointType}
                onChange={(event) => changeEndpointType(event.target.value as EndpointType)}
              >
                {ENDPOINT_TYPES.map((option) => (
                  <option key={option} value={option}>
                    {t(`settings.providers.endpointType.${option}`)}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">
                {t("settings.providers.custom.endpointTypeHint")}
              </p>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="custom-provider-name">{t("settings.providers.custom.name")}</Label>
              <Input
                id="custom-provider-name"
                autoFocus
                value={name}
                maxLength={100}
                aria-invalid={fieldErrors.name ? true : undefined}
                aria-describedby={fieldErrors.name ? "custom-provider-name-error" : undefined}
                onChange={(event) => changeName(event.target.value)}
              />
              {fieldErrors.name ? (
                <p
                  id="custom-provider-name-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {fieldErrors.name}
                </p>
              ) : null}
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="custom-provider-url">{t("settings.providers.custom.baseUrl")}</Label>
              <Input
                id="custom-provider-url"
                type="url"
                value={baseUrl}
                aria-invalid={fieldErrors.baseUrl ? true : undefined}
                aria-describedby={fieldErrors.baseUrl ? "custom-provider-url-error" : undefined}
                onChange={(event) => changeBaseUrl(event.target.value)}
              />
              {fieldErrors.baseUrl ? (
                <p
                  id="custom-provider-url-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {fieldErrors.baseUrl}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {t("settings.providers.custom.baseUrlHint", { type: endpointTypeLabel })}
              </p>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="custom-provider-key">{t("settings.providers.custom.apiKey")}</Label>
              <Input
                id="custom-provider-key"
                type="password"
                name="provider-custom-secret"
                autoComplete="new-password"
                value={apiKey}
                aria-invalid={fieldErrors.apiKey ? true : undefined}
                aria-describedby={fieldErrors.apiKey ? "custom-provider-key-error" : undefined}
                onChange={(event) => changeApiKey(event.target.value)}
                data-1p-ignore="true"
                data-bwignore="true"
                data-lpignore="true"
                data-form-type="other"
                data-protonpass-ignore="true"
              />
              {fieldErrors.apiKey ? (
                <p
                  id="custom-provider-key-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {fieldErrors.apiKey}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {t("settings.providers.custom.apiKeyHint")}
              </p>
            </div>
          </div>

          {probeResult ? (
            probeResult.ok ? (
              <div
                role="status"
                aria-live="polite"
                className="mt-4 rounded-lg border border-input bg-muted/40 px-3 py-2"
              >
                <div className="flex items-start gap-2">
                  <CheckCircle2
                    className="mt-0.5 size-4 shrink-0 text-primary"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-2">
                    {models.length === 0 ? (
                      <p className="text-sm text-foreground">
                        {t("settings.providers.custom.probeNoModels")}
                      </p>
                    ) : (
                      <>
                        <p className="text-sm text-foreground">
                          {t("settings.providers.custom.probeSuccess", { count: models.length })}
                        </p>
                        <div className="max-h-32 overflow-y-auto">
                          <p className="text-xs text-muted-foreground">
                            {t("settings.providers.custom.modelsFound")}
                          </p>
                          <ul className="break-all font-mono text-xs">
                            {visibleModels.map((model) => (
                              <li key={model}>{model}</li>
                            ))}
                          </ul>
                          {hiddenModels > 0 ? (
                            <p className="text-xs text-muted-foreground">
                              {t("settings.providers.custom.moreModels", { count: hiddenModels })}
                            </p>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2"
              >
                <p className="text-sm text-destructive">
                  {t("settings.providers.custom.probeError", {
                    message: t(probeErrorCopyKey(probeResult.error)),
                  })}
                </p>
              </div>
            )
          ) : null}

          {error ? (
            <p role="alert" className="mt-4 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <p className="mt-2 text-xs text-muted-foreground">
            {t("settings.providers.custom.probeHint")}
          </p>

          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={probe}
              disabled={!canProbe || busy || probing}
            >
              {probing ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  {t("settings.providers.custom.probing")}
                </>
              ) : (
                t("settings.providers.custom.probe")
              )}
            </Button>
            <Button type="submit" disabled={busy || probing}>
              {busy ? t("settings.providers.custom.submitting") : t("settings.providers.custom.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

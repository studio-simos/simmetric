// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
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
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/lib/api";
import { isHttpUrl, messageFor } from "@/lib/provider-form";
import {
  ADVANCED_PROVIDER_TYPES,
  ENDPOINT_TYPES,
  IMAGE_ENGINES,
  PROVIDER_TYPES,
  type EndpointType,
  type ImageEngine,
  type ProviderInput,
  type ProviderKind,
  type ProviderType,
  type ProviderUpdate,
  type ProviderView,
} from "@/lib/provider-types";
import { useCreateProvider, useUpdateProvider } from "@/queries/use-providers";
import { NativeSelect } from "@/components/ui/native-select";

export function ProviderDialog({
  provider,
  onClose,
}: {
  provider: ProviderView | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const createProvider = useCreateProvider();
  const updateProvider = useUpdateProvider();

  const [name, setName] = useState(provider?.name ?? "");
  // D-09: the type is editable only while the provider has no models (the
  // server refuses the change with a 409 otherwise). An unknown stored type is
  // shown as `openai` so a misclassified provider can be repaired.
  const [type, setType] = useState<ProviderType>(
    provider?.type === "UNKNOWN" ? "openai" : (provider?.type ?? "openai"),
  );
  // The displayed type of an UNKNOWN provider is a repair default, never a
  // decision: the update payload carries `type` only when the selector was
  // actually used, so a name-only save cannot rewrite the stored value.
  const [typeTouched, setTypeTouched] = useState(false);
  // A concrete provider has no protocol preselected: `generic` needs an
  // explicit choice, so a missing value can be reported as a field error.
  const [endpointType, setEndpointType] = useState<EndpointType | null>(
    provider?.endpointType ?? null,
  );
  // Phase 264 (D-20): kind is `text` unless the row is a stored image
  // provider. The engine is seeded so reopening an image provider shows its
  // persisted engine instead of an empty select.
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "text");
  const [imageEngine, setImageEngine] = useState<ImageEngine | null>(
    provider?.imageEngine ?? null,
  );
  const [engineError, setEngineError] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  // Never seeded with the masked key: it is not the key, and saving it back
  // would overwrite the real one with asterisks.
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(provider?.isEnabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const busy = createProvider.isPending || updateProvider.isPending;
  const locked = t("settings.providers.sectionLocked");

  const submit = () => {
    const nextName = name.trim();
    // D-03: the dialog trims the address and strips trailing slashes. It is not
    // a byte-for-byte promise: the server's single URL builder (`buildProviderUrl`)
    // drops any query string and fragment when it composes the endpoint URL —
    // pinned by "strips a query string and fragment before composing".
    const nextUrl = baseUrl.trim().replace(/\/+$/, "");
    const nextKey = apiKey.trim();
    const typeCanChange = !provider || provider.models.length === 0;
    const nextEngine = imageEngine;

    if (!nextName) {
      setError(t("settings.providers.dialog.nameRequired"));
      return;
    }
    if (!isHttpUrl(nextUrl)) {
      setError(t("settings.providers.dialog.baseUrlInvalid"));
      return;
    }
    // Phase 264 (D-20): an image provider is defined by its engine. The
    // engine select is hidden for text, so the error lives on that field and
    // never on the shared alert line.
    if (kind === "image" && !nextEngine) {
      setError(null);
      setEngineError(t("settings.providers.dialog.imageEngineRequired"));
      return;
    }
    if (kind === "text" && typeCanChange && type === "generic" && !endpointType) {
      // The required protocol of a generic handler is a client-side field
      // error: the server would answer 400 with a less actionable message.
      setError(t("settings.providers.dialog.endpointTypeRequired"));
      return;
    }
    setError(null);
    setEngineError(null);

    const done = () => {
      toast.success(
        provider ? t("settings.providers.dialog.updated") : t("settings.providers.dialog.created"),
      );
      onClose();
    };
    const failed = (fallback: string) => (err: unknown) => {
      // D-09: the server is the real guard. A 409 means models appeared while
      // the dialog was open: refuse inline, never "fix" it by deleting them.
      if (err instanceof ApiError && err.status === 409) {
        setError(t("settings.providers.dialog.typeChangeConflict"));
        return;
      }
      setError(messageFor(err, fallback, locked));
    };

    if (provider) {
      // Only send the address when it really changed: an untouched value must
      // not trigger the server's retargeting guard (which demands the key).
      const initialUrl = (provider.baseUrl ?? "").trim().replace(/\/+$/, "");
      const patch: ProviderUpdate = { name: nextName, isEnabled: enabled };
      if (nextUrl !== initialUrl) patch.baseUrl = nextUrl;
      if (nextKey) patch.apiKey = nextKey;
      // Phase 264 (D-20): send `kind` only when the domain actually changed.
      // A text provider keeps the byte-identical payload it sent before this
      // plan; an image→text switch sends `kind: "text"` and NO engine, which
      // is how the server clears the stale one.
      if (kind !== (provider.kind ?? "text")) patch.kind = kind;
      if (kind === "image" && nextEngine) {
        patch.imageEngine = nextEngine;
      } else if (kind === "text" && typeCanChange && typeTouched) {
        // The selector was used: the server owns the 409 when models appeared.
        patch.type = type;
        patch.endpointType = type === "generic" ? endpointType : null;
      } else if (kind === "text" && typeCanChange && provider.type === "generic") {
        // Protocol-only edit of a generic provider: its type is unchanged, so
        // the new `endpointType` travels without re-sending `type`.
        patch.endpointType = endpointType;
      }
      // Otherwise neither field is sent: an untouched selector (including the
      // `openai` display default of an UNKNOWN provider) never rewrites the
      // stored type.
      updateProvider.mutate(
        { id: provider.id, patch },
        { onSuccess: done, onError: failed(t("settings.providers.dialog.updateError")) },
      );
      return;
    }

    // Phase 264 (D-20): an image provider is generic in the "no chat protocol"
    // sense — the server exempts it from the generic-endpointType rule. A text
    // provider omits `kind` entirely, keeping its payload byte-identical.
    const input: ProviderInput = {
      name: nextName,
      type: kind === "image" ? "generic" : type,
      baseUrl: nextUrl,
    };
    if (nextKey) input.apiKey = nextKey;
    if (kind === "image" && nextEngine) {
      input.kind = "image";
      input.imageEngine = nextEngine;
    }
    createProvider.mutate(input, {
      onSuccess: done,
      onError: failed(t("settings.providers.dialog.createError")),
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {provider
              ? t("settings.providers.dialog.editTitle", { name: provider.name })
              : t("settings.providers.dialog.createTitle")}
          </DialogTitle>
          <DialogDescription>
            {provider
              ? t("settings.providers.dialog.editDescription")
              : t("settings.providers.dialog.createDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="provider-name">{t("settings.providers.dialog.name")}</Label>
            <Input
              id="provider-name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          {/* D-20: the domain discriminator sits above the type row. `kind`
              alone decides whether the text type/protocol rows or the image
              engine row render — an unsupported pair never reaches the API. */}
          <div className="grid gap-1.5">
            <Label htmlFor="provider-kind">{t("settings.providers.dialog.kind")}</Label>
            <NativeSelect
              id="provider-kind"
              className="h-9 w-full rounded-md border border-input px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={kind}
              onChange={(event) => {
                const next = event.target.value as ProviderKind;
                setKind(next);
                // A text provider carries no engine: clear the stale one so a
                // text provider is never submitted with an image engine.
                if (next === "text") {
                  setImageEngine(null);
                  setEngineError(null);
                }
              }}
            >
              <option value="text">{t("settings.providers.dialog.kind.text")}</option>
              <option value="image">{t("settings.providers.dialog.kind.image")}</option>
            </NativeSelect>
          </div>

          {kind === "text" ? (
            provider ? (
            provider.models.length === 0 ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="provider-type">{t("settings.providers.dialog.type")}</Label>
                  <NativeSelect
                    id="provider-type"
                    className="h-9 w-full rounded-md border border-input px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={type}
                    onChange={(event) => {
                      const next = event.target.value as ProviderType;
                      setType(next);
                      setTypeTouched(true);
                      // Leaving `generic` drops the protocol: the patch sends null.
                      if (next !== "generic") setEndpointType(null);
                    }}
                  >
                    {PROVIDER_TYPES.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                {type === "generic" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="provider-endpoint-type">
                      {t("settings.providers.dialog.endpointType")}
                    </Label>
                    <NativeSelect
                      id="provider-endpoint-type"
                      className="h-9 w-full rounded-md border border-input px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={endpointType ?? ""}
                      onChange={(event) => setEndpointType(event.target.value as EndpointType)}
                    >
                      <option value="" disabled>
                        —
                      </option>
                      {ENDPOINT_TYPES.map((option) => (
                        <option key={option} value={option}>
                          {t(`settings.providers.endpointType.${option}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                ) : null}
              </>
            ) : (
              <div className="grid gap-1.5">
                <p className="text-sm font-medium">{t("settings.providers.dialog.type")}</p>
                <p className="font-mono text-sm text-muted-foreground">
                  {provider.type === "UNKNOWN"
                    ? t("settings.providers.unknownType")
                    : provider.type}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("settings.providers.dialog.typeLockedByModels", {
                    count: provider.models.length,
                  })}
                </p>
              </div>
            )
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="provider-type">{t("settings.providers.dialog.type")}</Label>
              <NativeSelect
                id="provider-type"
                className="h-9 w-full rounded-md border border-input px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={type}
                onChange={(event) => setType(event.target.value as ProviderType)}
              >
                {ADVANCED_PROVIDER_TYPES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </NativeSelect>
            </div>
            )
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="provider-image-engine">
                {t("settings.providers.dialog.imageEngine")}
              </Label>
              <NativeSelect
                id="provider-image-engine"
                className="h-9 w-full rounded-md border border-input px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={imageEngine ?? ""}
                onChange={(event) => {
                  setImageEngine(event.target.value as ImageEngine);
                  setEngineError(null);
                }}
              >
                {/* Closed three-engine vocabulary: no free text, one value. */}
                <option value="" disabled>
                  —
                </option>
                {IMAGE_ENGINES.map((engine) => (
                  <option key={engine} value={engine}>
                    {t(`settings.providers.dialog.imageEngine.${engine}`)}
                  </option>
                ))}
              </NativeSelect>
              {engineError ? (
                <p role="alert" className="text-sm text-destructive">
                  {engineError}
                </p>
              ) : null}
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="provider-url">{t("settings.providers.dialog.baseUrl")}</Label>
            <Input
              id="provider-url"
              type="url"
              value={baseUrl}
              placeholder={t("settings.providers.dialog.baseUrlPlaceholder")}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="provider-key">{t("settings.providers.dialog.apiKey")}</Label>
            <Input
              id="provider-key"
              type="password"
              name="provider-secret"
              autoComplete="new-password"
              value={apiKey}
              placeholder={t("settings.providers.dialog.apiKeyPlaceholder")}
              onChange={(event) => setApiKey(event.target.value)}
              data-1p-ignore="true"
              data-bwignore="true"
              data-lpignore="true"
              data-form-type="other"
              data-protonpass-ignore="true"
            />
            {/* The masked key is one unbroken token (4 chars + a run of `*`):
                without break-all it widens the dialog's grid track at 375px. */}
            <p className="break-all text-xs text-muted-foreground">
              {provider?.apiKey
                ? t("settings.providers.dialog.apiKeyConfigured", { key: provider.apiKey })
                : t("settings.providers.dialog.apiKeyHint")}
            </p>
          </div>

          {provider ? (
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="provider-enabled">{t("settings.providers.dialog.enabled")}</Label>
              <Switch
                id="provider-enabled"
                aria-label={t("settings.providers.dialog.enabled")}
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={submit} disabled={busy}>
            {busy
              ? t("settings.providers.dialog.submitting")
              : provider
                ? t("settings.providers.dialog.submitEdit")
                : t("settings.providers.dialog.submitCreate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

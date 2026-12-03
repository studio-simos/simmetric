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
  PROVIDER_TYPES,
  type EndpointType,
  type ProviderInput,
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

    if (!nextName) {
      setError(t("settings.providers.dialog.nameRequired"));
      return;
    }
    if (!isHttpUrl(nextUrl)) {
      setError(t("settings.providers.dialog.baseUrlInvalid"));
      return;
    }
    if (typeCanChange && type === "generic" && !endpointType) {
      // The required protocol of a generic handler is a client-side field
      // error: the server would answer 400 with a less actionable message.
      setError(t("settings.providers.dialog.endpointTypeRequired"));
      return;
    }
    setError(null);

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
      if (typeCanChange && typeTouched) {
        // The selector was used: the server owns the 409 when models appeared.
        patch.type = type;
        patch.endpointType = type === "generic" ? endpointType : null;
      } else if (typeCanChange && provider.type === "generic") {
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

    const input: ProviderInput = { name: nextName, type, baseUrl: nextUrl };
    if (nextKey) input.apiKey = nextKey;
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

          {provider ? (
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

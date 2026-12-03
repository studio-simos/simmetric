// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import type { AvailableModel } from "@/lib/available-models";
import { validateApiKey } from "@/lib/provider-key-normalize";
import type { ApiKeyProblem, ProviderKey } from "@/lib/provider-key-types";
import { useAvailableModels } from "@/queries/use-available-models";
import {
  forgetProviderKeySave,
  useDeleteProviderKey,
  useProviderKeys,
  useSetProviderKey,
  useVerifyProviderKey,
} from "@/queries/use-provider-keys";

interface ProviderGroup {
  providerId: string;
  name: string;
  models: string[];
}

const PROBLEM_KEY: Record<ApiKeyProblem, string> = {
  empty: "settings.providerKeys.emptyKey",
  tooShort: "settings.providerKeys.tooShort",
  tooLong: "settings.providerKeys.tooLong",
};

/** The server's own tokens for a failed probe; anything else gets the generic line. */
const REASON_KEY: Record<string, string> = {
  auth: "settings.providerKeys.reasonAuth",
  network: "settings.providerKeys.reasonNetwork",
  timeout: "settings.providerKeys.reasonNetwork",
};

/**
 * Every provider that can hold a key: the non-local ones offering models, plus
 * any provider the caller already has a key for. The second group matters — a
 * key saved for a provider that is no longer offered would otherwise sit on the
 * server with no way to see or revoke it.
 */
function groupProviders(models: AvailableModel[], keys: ProviderKey[]): ProviderGroup[] {
  const groups = new Map<string, ProviderGroup>();

  for (const model of models) {
    if (model.isLocal) continue;
    const group = groups.get(model.providerId) ?? {
      providerId: model.providerId,
      name: model.providerName,
      models: [],
    };
    if (!group.models.includes(model.name)) group.models.push(model.name);
    groups.set(model.providerId, group);
  }

  for (const key of keys) {
    if (!groups.has(key.providerId)) {
      groups.set(key.providerId, { providerId: key.providerId, name: key.providerId, models: [] });
    }
  }

  return [...groups.values()];
}

export function ProviderKeysPanel() {
  const { t } = useTranslation();
  const modelsQuery = useAvailableModels();
  const keysQuery = useProviderKeys();

  const models = useMemo(() => modelsQuery.data ?? [], [modelsQuery.data]);
  const keys = useMemo(() => keysQuery.data ?? [], [keysQuery.data]);
  const groups = useMemo(() => groupProviders(models, keys), [models, keys]);

  if (modelsQuery.isLoading || keysQuery.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-3">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  // Only when neither read produced anything is there nothing to show. A single
  // failed read must not take the panel down: the stored keys are the one thing
  // that cannot be discovered any other way, and unmounting a row would discard
  // the key the user was typing.
  if (modelsQuery.data === undefined && keysQuery.data === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.providerKeys.loadError")}</p>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            void modelsQuery.refetch();
            void keysQuery.refetch();
          }}
        >
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("settings.providerKeys.scopeNote")}</p>
      {modelsQuery.isError ? (
        <Banner
          message={t("settings.providerKeys.modelsLoadError")}
          onRetry={() => void modelsQuery.refetch()}
        />
      ) : null}
      {keysQuery.isError ? (
        <Banner
          message={t("settings.providerKeys.keysLoadError")}
          onRetry={() => void keysQuery.refetch()}
        />
      ) : null}

      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("settings.providerKeys.empty")}</p>
      ) : (
        groups.map((group) => (
          <ProviderKeyRow
            key={group.providerId}
            group={group}
            existing={keys.find((key) => key.providerId === group.providerId)}
          />
        ))
      )}
    </div>
  );
}

function Banner({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed px-4 py-3"
    >
      <p className="text-sm text-muted-foreground">{message}</p>
      <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}

function ProviderKeyRow({
  group,
  existing,
}: {
  group: ProviderGroup;
  existing: ProviderKey | undefined;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<ApiKeyProblem | null>(null);
  const [verdict, setVerdict] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const setKey = useSetProviderKey();
  const deleteKey = useDeleteProviderKey();
  const verifyKey = useVerifyProviderKey();

  const inputId = `provider-key-${group.providerId}`;
  const headingId = `provider-name-${group.providerId}`;

  const save = async () => {
    const found = validateApiKey(value);
    if (found) {
      setProblem(found);
      return;
    }
    const submitted = value;
    setProblem(null);
    setVerdict(null);
    try {
      await setKey.mutateAsync({ providerId: group.providerId, apiKey: submitted });
      // Only clear what was sent: text typed while the request was in flight is
      // the user's, not ours to discard.
      setValue((current) => (current === submitted ? "" : current));
      toast.success(t("settings.providerKeys.saved"));
    } catch {
      toast.error(t("settings.providerKeys.saveError"));
    } finally {
      // The key travelled in the mutation's variables: both halves of the
      // ritual are required, or it stays reachable in memory.
      forgetProviderKeySave(setKey, client);
    }
  };

  const verify = async () => {
    setVerdict(null);
    try {
      const outcome = await verifyKey.mutateAsync({ providerId: group.providerId });
      setVerdict({ ok: outcome.verified, reason: outcome.reason });
    } catch {
      setVerdict({ ok: false, reason: null });
    }
  };

  const remove = async () => {
    try {
      await deleteKey.mutateAsync({ providerId: group.providerId });
      setValue("");
      setVerdict(null);
      toast.success(t("settings.providerKeys.deleted"));
    } catch {
      toast.error(t("settings.providerKeys.deleteError"));
    }
  };

  const verdictKey =
    verdict === null
      ? null
      : verdict.ok
        ? "settings.providerKeys.verified"
        : ((verdict.reason && REASON_KEY[verdict.reason]) ?? "settings.providerKeys.verifyFailed");

  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-medium">
            {group.name}
          </h3>
          {group.models.length > 0 ? (
            <p className="truncate text-sm text-muted-foreground">{group.models.join(" · ")}</p>
          ) : null}
        </div>
        {existing?.maskedKey ? (
          <Badge
            variant="secondary"
            className="max-w-full shrink-0 break-all font-mono text-sm text-muted-foreground"
          >
            {existing.maskedKey}
          </Badge>
        ) : null}
      </div>

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex-1 space-y-1.5">
          <Label htmlFor={inputId}>{t("settings.providerKeys.keyLabel")}</Label>
          <Input
            id={inputId}
            aria-label={t("settings.providerKeys.keyLabel")}
            type="password"
            autoComplete="off"
            placeholder={t("settings.providerKeys.keyPlaceholder")}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setProblem(null);
              setVerdict(null);
            }}
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={setKey.isPending}>
            {existing ? t("settings.providerKeys.update") : t("settings.providerKeys.save")}
          </Button>
          {existing ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void verify()}
                disabled={verifyKey.isPending}
              >
                {verifyKey.isPending
                  ? t("settings.providerKeys.verifying")
                  : t("settings.providerKeys.verify")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => setConfirmOpen(true)}
                disabled={deleteKey.isPending || verifyKey.isPending}
              >
                {t("settings.providerKeys.delete")}
              </Button>
            </>
          ) : null}
        </div>
      </form>

      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {t(PROBLEM_KEY[problem])}
        </p>
      ) : null}

      {verdictKey ? (
        <p
          role="status"
          className={
            verdict?.ok
              ? "text-xs text-emerald-600 dark:text-emerald-400"
              : "text-xs text-destructive"
          }
        >
          {t(verdictKey)}
        </p>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.providerKeys.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.providerKeys.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>
              {t("settings.providerKeys.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

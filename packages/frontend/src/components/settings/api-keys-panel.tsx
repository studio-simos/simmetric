// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError } from "@/lib/api";
import type { ApiKeyInfo, CreatedApiKey } from "@/lib/api-key-types";
import {
  forgetApiKeyCreations,
  useApiKeys,
  useCreateApiKey,
  useRevokeApiKey,
} from "@/queries/use-api-keys";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

/** The four expiries the server can express through `expiresInDays`. */
const EXPIRY_CHOICES = ["0", "30", "90", "365"] as const;

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * The caller's own API keys. The route is self-scoped, so there is no gate.
 *
 * The plain key exists only in the `201`: it is shown once, in a banner, and
 * the mutation that carried it is dropped from the cache as soon as the banner
 * closes — otherwise the secret would outlive the moment it was shown.
 */
export function ApiKeysPanel() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const keysQuery = useApiKeys();
  const create = useCreateApiKey();
  const revoke = useRevokeApiKey();
  const keys = keysQuery.data ?? [];

  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState<string>("0");
  const [nameError, setNameError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<CreatedApiKey | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyInfo | null>(null);

  // Leaving the section is a way to close the banner too. The mutation's
  // `data` holds the plain key, so it must not outlive the component.
  const resetCreation = useRef(create.reset);
  useEffect(() => {
    // Written in an effect, not during render: the unmount below must call the
    // reset of the mutation instance that was last in use.
    resetCreation.current = create.reset;
  }, [create.reset]);
  useEffect(
    () => () => {
      resetCreation.current();
      forgetApiKeyCreations(client);
    },
    [client],
  );

  const formatDate = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(iso));

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t("settings.apiKeys.nameRequired"));
      return;
    }
    setNameError(null);
    const days = Number(expiry);
    try {
      const created = await create.mutateAsync(
        days > 0 ? { name: trimmed, expiresInDays: days } : { name: trimmed },
      );
      setRevealed(created);
      setName("");
      setExpiry("0");
      toast.success(t("settings.apiKeys.created"));
    } catch (err) {
      setNameError(messageFor(err, t("settings.apiKeys.createFailed")));
    }
  };

  const closeReveal = () => {
    setRevealed(null);
    // Detach the observer and drop the cache entry that holds the plain key.
    create.reset();
    forgetApiKeyCreations(client);
  };

  const copy = () => {
    if (!revealed) return;
    // Not every context has a clipboard (plain http, older browsers): a click
    // that cannot copy must not throw.
    const clipboard = navigator.clipboard;
    if (!clipboard) return;
    void clipboard.writeText(revealed.key).then(
      () => toast.info(t("settings.apiKeys.copied")),
      () => undefined,
    );
  };

  const confirmRevoke = () => {
    const target = revokeTarget;
    setRevokeTarget(null);
    if (!target) return;
    revoke.mutate(target.id, {
      onSuccess: () => toast.success(t("settings.apiKeys.revoked")),
      onError: (error) => toast.error(messageFor(error, t("settings.apiKeys.revokeFailed"))),
    });
  };

  const body = (() => {
    if (keysQuery.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }

    if (keysQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.apiKeys.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void keysQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (keys.length === 0) {
      return <p className="text-sm text-muted-foreground">{t("settings.apiKeys.empty")}</p>;
    }

    return (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("settings.apiKeys.colName")}</TableHead>
            <TableHead>{t("settings.apiKeys.colCreated")}</TableHead>
            <TableHead>{t("settings.apiKeys.colLastUsed")}</TableHead>
            <TableHead>{t("settings.apiKeys.colExpires")}</TableHead>
            <TableHead>{t("settings.apiKeys.colActions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.map((key) => (
            <TableRow key={key.id}>
              <TableCell>
                <div className="flex flex-col">
                  <span className="font-medium">{key.name}</span>
                  {key.prefix ? (
                    <span className="font-mono text-xs text-muted-foreground">{key.prefix}</span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {key.createdAt ? formatDate(key.createdAt) : t("settings.apiKeys.unknownDate")}
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {key.lastUsed ? formatDate(key.lastUsed) : t("settings.apiKeys.lastUsedNever")}
              </TableCell>
              <TableCell>
                {key.expiresAt ? (
                  <Badge variant="outline">{formatDate(key.expiresAt)}</Badge>
                ) : (
                  <Badge variant="secondary">{t("settings.apiKeys.expiresNeverBadge")}</Badge>
                )}
              </TableCell>
              <TableCell>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() => setRevokeTarget(key)}
                >
                  {t("settings.apiKeys.revoke")}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  })();

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("settings.apiKeys.description")}</p>

      {revealed ? (
        <section
          data-testid="api-key-reveal"
          className="space-y-2 rounded-lg border bg-secondary p-4"
        >
          <p className="text-sm font-medium">{t("settings.apiKeys.revealTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("settings.apiKeys.revealHint")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="select-all break-all rounded border bg-card px-3 py-1.5 font-mono text-sm">
              {revealed.key}
            </code>
            <Button type="button" size="sm" onClick={copy}>
              {t("settings.apiKeys.copy")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={closeReveal}>
              {t("common.close")}
            </Button>
          </div>
        </section>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="api-key-name">{t("settings.apiKeys.nameLabel")}</Label>
          <Input
            id="api-key-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="w-64"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="api-key-expiry">{t("settings.apiKeys.expiryLabel")}</Label>
          <Select value={expiry} onValueChange={setExpiry}>
            <SelectTrigger
              id="api-key-expiry"
              aria-label={t("settings.apiKeys.expiryLabel")}
              className="w-40"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXPIRY_CHOICES.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {choice === "0"
                    ? t("settings.apiKeys.expiryNever")
                    : t("settings.apiKeys.expiryDays", { days: choice })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="button" size="sm" disabled={create.isPending} onClick={() => void submit()}>
          {create.isPending ? t("settings.apiKeys.creating") : t("settings.apiKeys.create")}
        </Button>
      </div>

      {nameError ? (
        <p role="alert" className="text-sm text-destructive">
          {nameError}
        </p>
      ) : null}

      {body}

      <AlertDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.apiKeys.revokeTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.apiKeys.revokeDescription", { name: revokeTarget?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmRevoke}>
              {t("settings.apiKeys.revokeConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

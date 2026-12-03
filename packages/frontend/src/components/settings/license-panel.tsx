// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { licenseReasonMessageKey, licenseRejectReasonFrom } from "@/lib/license-normalize";
import type {
  InstanceLicenseSource,
  NormalizedInstanceLicenseStatus,
} from "@simmetric-chat/shared";
import { useMe } from "@/queries/use-auth";
import {
  forgetLicenseSaves,
  useClearInstanceLicense,
  useInstanceLicense,
  useSetInstanceLicense,
} from "@/queries/use-license";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

function messageFor(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

const SOURCE_LABEL_KEY: Record<InstanceLicenseSource, string> = {
  slot: "settings.license.sourceSlot",
  plugin: "settings.license.sourcePlugin",
  env: "settings.license.sourceEnv",
  community: "settings.license.sourceCommunity",
};

/**
 * The instance license. Every route behind this panel is admin-gated, so it
 * gates on `admin:settings` and reads nothing otherwise.
 *
 * The pasted key is a secret: the field always opens empty, is never
 * pre-filled from the server (which never sends it back), and is cleared as
 * soon as the key has been verified. `/license/info` is not read here — it is
 * public and serves the runtime cache, and showing two readings of the same
 * state is a way to contradict yourself on screen.
 */
export function LicensePanel() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes("admin:settings");
  const statusQuery = useInstanceLicense(isAdmin);
  const setLicense = useSetInstanceLicense();
  const clearLicense = useClearInstanceLicense();
  const status = statusQuery.data ?? null;

  const [draft, setDraft] = useState("");
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An armed removal must not survive a change of source: if the state moves
  // away and back, a single click would delete a key nobody re-confirmed.
  const source = status?.source;
  useKeyedReset(source ?? "none", () => setArmed(false));

  if (me.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    // A failed read is not a missing permission.
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.license.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.license.reserved")}</p>;
  }

  const formatDate = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(iso));

  const submit = async () => {
    const licenseKey = draft.trim();
    if (!licenseKey) return;
    setError(null);
    try {
      await setLicense.mutateAsync({ licenseKey });
      // The key has been verified and stored: it does not stay on screen.
      setDraft("");
      // The key rides the mutation's `variables`: detaching the observer is
      // not enough, the cache entry itself has to go. It happens before the
      // toast so no success signal can outrun the key's removal.
      setLicense.reset();
      forgetLicenseSaves(client);
      toast.success(t("settings.license.saveSuccess"));
    } catch (err) {
      const reason = licenseRejectReasonFrom(err);
      setError(
        reason
          ? t(licenseReasonMessageKey(reason))
          : messageFor(err, t("settings.license.saveFailed")),
      );
      setLicense.reset();
      forgetLicenseSaves(client);
    }
  };

  const clear = async () => {
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    try {
      await clearLicense.mutateAsync();
      toast.success(t("settings.license.clearSuccess"));
    } catch (err) {
      toast.error(messageFor(err, t("settings.license.clearFailed")));
    }
  };

  const body = (() => {
    if (statusQuery.isLoading) {
      return (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }

    if (statusQuery.isError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.license.loadError")}</p>
          <Button type="button" size="sm" onClick={() => void statusQuery.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (!status) {
      return <p className="text-sm text-muted-foreground">{t("settings.license.unavailable")}</p>;
    }

    return <LicenseState status={status} formatDate={formatDate} />;
  })();

  return (
    <div className="space-y-5">
      {body}

      <div className="space-y-2 border-t pt-4">
        <p className="text-sm font-medium">{t("settings.license.pasteLabel")}</p>
        <p className="text-xs text-muted-foreground">{t("settings.license.pasteDescription")}</p>
        <Textarea
          aria-label={t("settings.license.pasteLabel")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={4}
          spellCheck={false}
          autoComplete="off"
          placeholder="eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9…"
          className="font-mono text-xs"
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={!draft.trim() || setLicense.isPending || clearLicense.isPending}
          onClick={() => void submit()}
        >
          {setLicense.isPending ? t("settings.license.saving") : t("settings.license.save")}
        </Button>
      </div>

      {status?.source === "slot" ? (
        <div className="space-y-2 border-t pt-4">
          <p className="text-sm font-medium">{t("settings.license.clearTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("settings.license.clearDescription")}</p>
          <Button
            type="button"
            size="sm"
            variant={armed ? "destructive" : "outline"}
            disabled={clearLicense.isPending || setLicense.isPending}
            onClick={() => void clear()}
          >
            {armed ? t("settings.license.clearConfirm") : t("settings.license.clear")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function LicenseState({
  status,
  formatDate,
}: {
  status: NormalizedInstanceLicenseStatus;
  formatDate: (iso: string) => string;
}) {
  const { t } = useTranslation();
  // `reason === "missing"` means nothing was ever pasted — not a fault.
  const slotRejected = status.reason !== "ok" && status.reason !== "missing";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={status.tier === "enterprise" ? "default" : "secondary"}>
          {status.tier === "enterprise"
            ? t("settings.license.tierEnterprise")
            : t("settings.license.tierCommunity")}
        </Badge>
        <Badge variant="outline">{t(SOURCE_LABEL_KEY[status.source])}</Badge>
      </div>

      <dl className="space-y-1.5 text-sm">
        <div className="flex gap-2">
          <dt className="min-w-40 text-muted-foreground">{t("settings.license.licenseeLabel")}</dt>
          <dd className="break-all font-mono text-xs">
            {status.licensee ?? t("settings.license.none")}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="min-w-40 text-muted-foreground">{t("settings.license.expiresLabel")}</dt>
          <dd className="font-mono text-xs">
            {status.expiresAt
              ? formatDate(status.expiresAt)
              : status.expiresAtUnreadable
                ? t("settings.license.expiresUnreadable")
                : status.source === "community"
                  ? // No license at all: "never expires" would describe a
                    // perpetual grant that does not exist.
                    t("settings.license.none")
                  : t("settings.license.neverExpires")}
          </dd>
        </div>
      </dl>

      {slotRejected ? (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          {t("settings.license.slotWarning", {
            reason: t(licenseReasonMessageKey(status.reason)),
          })}
        </p>
      ) : null}

      {status.source === "env" ? (
        <p className="text-xs text-muted-foreground">{t("settings.license.envHint")}</p>
      ) : null}
    </div>
  );
}

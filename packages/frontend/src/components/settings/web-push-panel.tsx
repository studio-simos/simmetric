// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useVapidKey } from "@/queries/use-push";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

/**
 * Web Push is configured on the server: the key pair is read from the
 * environment (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), and
 * when they are absent the server generates a pair at boot — which the client
 * cannot observe. There is no write route, so this panel offers no field to
 * fill: it shows the one value a browser needs and says the rest.
 */
export function WebPushPanel() {
  const { t } = useTranslation();
  const query = useVapidKey();
  const [copyState, setCopyState] = useState<"idle" | "ok" | "failed">("idle");

  const publicKey = query.data ?? null;

  // A new key makes the previous outcome a statement about something else.
  useKeyedReset(publicKey ?? "none", () => setCopyState("idle"));

  const copy = async () => {
    if (!publicKey) return;
    setCopyState("idle");
    try {
      await navigator.clipboard.writeText(publicKey);
      setCopyState("ok");
    } catch {
      // A browser can refuse the clipboard (insecure context, permissions):
      // say so instead of leaving the button looking as if nothing happened.
      setCopyState("failed");
    }
  };

  const retry = (
    <Button
      type="button"
      size="sm"
      onClick={() => void query.refetch()}
      disabled={query.isFetching}
    >
      {query.isFetching ? t("common.loading") : t("common.retry")}
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("settings.webPush.publicKey")}</h2>
        <p className="text-sm text-muted-foreground">{t("settings.webPush.publicKeyHint")}</p>
      </div>

      {query.isLoading ? (
        <div role="status" aria-label={t("common.loading")} className="space-y-2">
          <Skeleton className="h-16 w-full" />
        </div>
      ) : query.isError ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.webPush.loadError")}</p>
          {retry}
        </div>
      ) : publicKey ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className="flex-1 overflow-x-auto rounded-lg bg-secondary px-3 py-2 font-mono text-xs">
            {publicKey}
          </code>
          <Button type="button" size="sm" variant="secondary" onClick={() => void copy()}>
            {t("settings.webPush.copy")}
          </Button>
          {copyState !== "idle" ? (
            <span role="status" className="text-xs text-muted-foreground">
              {copyState === "ok" ? t("settings.webPush.copied") : t("settings.webPush.copyFailed")}
            </span>
          ) : null}
        </div>
      ) : (
        // A 200 without a usable key is not an error, but it must not be a dead
        // end either: `staleTime` would otherwise keep the empty answer for
        // minutes with no way to ask again.
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("settings.webPush.unavailable")}</p>
          {retry}
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t("settings.webPush.serverSide")}</p>
    </div>
  );
}

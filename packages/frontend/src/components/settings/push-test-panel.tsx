// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { TestPushResult } from "@/lib/push-normalize";
import { useMe } from "@/queries/use-auth";
import { useSendTestPush } from "@/queries/use-push";
import { PushSubscriptionCard } from "./push-subscription-card";

const ADMIN_PERMISSION = "admin:settings";

/**
 * The admin test broadcast: it goes to every device subscribed on this
 * instance, not to the caller's. That has to be read before the button, not
 * discovered after.
 */
function AdminTestCard() {
  const { t } = useTranslation();
  const send = useSendTestPush();
  const [result, setResult] = useState<TestPushResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const run = async () => {
    setResult(null);
    setFailure(null);
    try {
      const outcome = await send.mutateAsync();
      // A reply the client cannot read is not "nothing was subscribed".
      setResult(outcome);
      if (outcome === null) setFailure(t("settings.pushTest.unreadable"));
    } catch (error) {
      setFailure(
        error instanceof ApiError && (error.status === 401 || error.status === 403)
          ? t("settings.pushTest.forbidden")
          : t("settings.pushTest.error"),
      );
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t("settings.pushTest.title")}</h3>
        <p className="text-sm text-muted-foreground">{t("settings.pushTest.reach")}</p>
        <p className="text-sm text-muted-foreground">{t("settings.pushTest.content")}</p>
      </div>

      <Button type="button" size="sm" onClick={() => void run()} disabled={send.isPending}>
        {send.isPending ? t("settings.pushTest.sending") : t("settings.pushTest.send")}
      </Button>

      {result ? (
        result.succeeded + result.failed === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.pushTest.noDevices")}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.pushTest.result", {
              succeeded: result.succeeded,
              failed: result.failed,
            })}
          </p>
        )
      ) : null}

      {result && result.succeeded + result.failed > 0 ? (
        <p className="text-xs text-muted-foreground">{t("settings.pushTest.resultNote")}</p>
      ) : null}

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      ) : null}

      <p className="text-xs text-muted-foreground">{t("settings.pushTest.where")}</p>
    </div>
  );
}

/**
 * Web Push settings section body. Every authenticated user gets the
 * self-service card (subscribe/unsubscribe THIS browser); the test broadcast
 * is an admin surface and is not rendered for anyone else — the server's
 * `requireAdmin` stays the authority (T-261116-KMY-02), the render is a hint.
 */
export function PushTestPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.isSuccess && (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);

  return (
    <div className="space-y-4">
      <PushSubscriptionCard />

      {isAdmin ? (
        <>
          <Separator />
          <AdminTestCard />
        </>
      ) : me.isLoading ? (
        <>
          <Separator />
          <div role="status" aria-label={t("common.loading")} className="space-y-2">
            <Skeleton className="h-16 w-full" />
          </div>
        </>
      ) : me.isError ? (
        <>
          <Separator />
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-muted-foreground">{t("settings.pushTest.sessionError")}</p>
            <Button type="button" size="sm" onClick={() => void me.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

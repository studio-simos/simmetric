// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePushSubscription } from "@/queries/use-push-subscription";

/**
 * Self-service push for every authenticated user: subscribe or unsubscribe
 * THIS browser. The admin test broadcast lives beside it and is a different
 * thing — it reaches every subscribed device, not the caller's.
 */
export function PushSubscriptionCard() {
  const { t } = useTranslation();
  const { supported, permission, subscribed, loading, error, subscribe, unsubscribe } =
    usePushSubscription();

  if (!supported) {
    return (
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t("settings.push.title")}</h3>
        <p className="text-sm text-muted-foreground">{t("settings.push.notSupported")}</p>
      </div>
    );
  }

  const blocked = permission === "denied";
  // The blocked copy is a state notice, not a transient error: when the click
  // was refused it already says what happened, so the alert arm would only
  // repeat the same sentence.
  const showAlert = error !== null && !(blocked && error === "settings.push.blocked");

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">{t("settings.push.title")}</h3>
          {subscribed ? (
            <Badge variant="default" className="ml-1">
              {t("settings.push.active")}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">{t("settings.push.description")}</p>
      </div>

      {subscribed ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-[44px]"
          onClick={() => void unsubscribe()}
          disabled={loading}
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {t("settings.push.disable")}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          className="min-h-[44px]"
          onClick={() => void subscribe()}
          disabled={loading || blocked}
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {t("settings.push.enable")}
        </Button>
      )}

      {blocked ? (
        <p className="text-xs text-destructive">{t("settings.push.blocked")}</p>
      ) : null}

      {permission === "default" && !subscribed ? (
        <p className="text-xs text-muted-foreground">{t("settings.push.permissionHint")}</p>
      ) : null}

      {showAlert && error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}

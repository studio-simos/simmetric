// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useState } from "react";

import { apiDelete, apiPost } from "@/lib/api";
import {
  getExistingPushRegistration,
  isPushSupported,
  subscribePush,
  unsubscribePush,
} from "@/lib/push-client";
import { useVapidKey } from "@/queries/use-push";

/**
 * Translation keys, not translated strings: the hook stays free of i18n, the
 * card owns the copy.
 */
type PushErrorKey =
  | "settings.push.blocked"
  | "settings.push.vapidUnavailable"
  | "settings.push.subscribeError"
  | "settings.push.unsubscribeError";

export interface PushSubscriptionState {
  supported: boolean;
  permission: NotificationPermission;
  subscribed: boolean;
  loading: boolean;
  error: PushErrorKey | null;
  subscribe: () => Promise<void>;
  unsubscribe: () => Promise<void>;
}

/**
 * Self-service push for THIS browser.
 *
 * Support and permission are resolved in a mount effect, never at render: the
 * server render and the first client render must agree (SSR constraint), and
 * the permission prompt is only ever raised by an explicit click. The VAPID
 * key comes from the existing `useVapidKey()` query so the public key is
 * fetched exactly once.
 */
export function usePushSubscription(): PushSubscriptionState {
  const [supported, setSupported] = useState(false);
  // The honest SSR default: a browser that has not been asked cannot be
  // described as granting anything.
  const [permission, setPermission] = useState<NotificationPermission>("denied");
  const [subscribed, setSubscribed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<PushErrorKey | null>(null);

  const { data: publicKey, refetch: refetchPublicKey } = useVapidKey(supported);

  useEffect(() => {
    const available = isPushSupported();
    setSupported(available);
    if (!available) return;
    setPermission(Notification.permission);

    let cancelled = false;
    void (async () => {
      const registration = await getExistingPushRegistration(import.meta.env.BASE_URL);
      if (cancelled || !registration) return;
      try {
        const subscription = await registration.pushManager.getSubscription();
        if (!cancelled) setSubscribed(subscription !== null);
      } catch {
        if (!cancelled) setSubscribed(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const subscribe = useCallback(async () => {
    if (!isPushSupported()) {
      setSupported(false);
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const granted = await Notification.requestPermission();
      setPermission(granted);
      if (granted !== "granted") {
        setError("settings.push.blocked");
        return;
      }

      let key: string | null = publicKey ?? null;
      if (key === null) {
        const refreshed = await refetchPublicKey();
        key = refreshed.data ?? null;
      }
      if (key === null) {
        setError("settings.push.vapidUnavailable");
        return;
      }

      const payload = await subscribePush(import.meta.env.BASE_URL, key);
      await apiPost("/system/push/subscribe", payload);
      setSubscribed(true);
    } catch {
      setError("settings.push.subscribeError");
    } finally {
      setLoading(false);
    }
  }, [publicKey, refetchPublicKey]);

  const unsubscribe = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const endpoint = await unsubscribePush(import.meta.env.BASE_URL);
      if (endpoint !== null) {
        await apiDelete("/system/push/subscribe", { endpoint });
      }
      setSubscribed(false);
    } catch {
      setError("settings.push.unsubscribeError");
    } finally {
      setLoading(false);
    }
  }, []);

  return { supported, permission, subscribed, loading, error, subscribe, unsubscribe };
}

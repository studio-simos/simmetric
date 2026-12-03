// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Browser-side web-push plumbing, framework-free.
 *
 * Two facts shape this module:
 * - the VAPID *public* key is the only key the browser ever sees (the private
 *   half stays in the server's environment), and
 * - the subscription is a per-browser secret. It lives in React state and in
 *   the request body only: nothing here writes storage or logs a value
 *   (T-261116-KMY-01).
 */

import { withBase } from "@/lib/base-path";

const PUSH_WORKER_PATH = "/push-sw.js";
const PUSH_WORKER_SCOPE = "/push-sw/";

/** The worker script, joined onto the app's base path. */
function pushWorkerUrl(base: string): string {
  return withBase(base, PUSH_WORKER_PATH);
}

/**
 * A scope that can never claim root: registering the push worker at `/` would
 * replace the `public/sw.js` tombstone and lose the old-worker cleanup
 * (T-261116-KMY-03).
 */
function pushWorkerScope(base: string): string {
  return withBase(base, PUSH_WORKER_SCOPE);
}

/** True only where the browser actually offers Service Worker + Push. */
export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof Notification !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

/**
 * The VAPID public key is base64url; `PushManager.subscribe` wants the raw
 * uncompressed point. Throws on an empty key instead of subscribing to
 * something meaningless.
 */
function urlBase64ToUint8Array(base64: string): Uint8Array {
  if (base64.length === 0) throw new Error("empty VAPID public key");
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * The registration already installed at this scope, if any. Never registers:
 * the mount path must not claim a worker the caller did not ask for.
 */
export async function getExistingPushRegistration(
  base: string,
): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    return (await navigator.serviceWorker.getRegistration(pushWorkerScope(base))) ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolves once the registration has an active worker. A registration returned
 * by `register()` is not necessarily active yet, and `pushManager.subscribe`
 * on an inactive worker fails.
 */
function waitForActive(
  registration: ServiceWorkerRegistration,
): Promise<ServiceWorkerRegistration> {
  if (registration.active) return Promise.resolve(registration);

  const worker = registration.installing ?? registration.waiting;
  if (!worker) return Promise.reject(new Error("no worker to wait for"));

  return new Promise((resolve, reject) => {
    const onStateChange = () => {
      if (worker.state === "activated") {
        worker.removeEventListener("statechange", onStateChange);
        resolve(registration);
        return;
      }
      if (worker.state === "redundant") {
        worker.removeEventListener("statechange", onStateChange);
        reject(new Error("the push worker became redundant"));
      }
    };
    worker.addEventListener("statechange", onStateChange);
    // The worker may already be activated by the time the listener is armed.
    onStateChange();
  });
}

/** Registers `/push-sw.js` at the `/push-sw/` scope and waits for activation. */
async function ensurePushRegistration(base: string): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register(pushWorkerUrl(base), {
    scope: pushWorkerScope(base),
  });
  return waitForActive(registration);
}

/** The JSON body the server stores: the browser's own subscription payload. */
export type PushSubscriptionPayload = PushSubscriptionJSON;

/**
 * Subscribes this browser, reusing an existing subscription when there is one:
 * a second `subscribe()` on the same `PushManager` rejects.
 */
export async function subscribePush(
  base: string,
  publicKey: string,
): Promise<PushSubscriptionPayload> {
  const registration = await ensurePushRegistration(base);
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    }));
  return subscription.toJSON();
}

/**
 * Unsubscribes this browser and answers the endpoint that was in use, so the
 * caller can delete the matching server row. `null` when there was nothing to
 * unsubscribe.
 */
export async function unsubscribePush(base: string): Promise<string | null> {
  const registration = await getExistingPushRegistration(base);
  if (!registration) return null;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return null;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();
  return endpoint;
}

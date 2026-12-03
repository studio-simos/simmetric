// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// A push-only service worker. It registers under `/push-sw/` and carries NO
// fetch or cache handler: the root `public/sw.js` tombstone stays the only
// worker that could have claimed the app shell, and this one exists solely to
// display notifications and route a click back into the app.

const DEFAULT_TITLE = "Simmetric Chat";

/**
 * The app root this worker belongs to. `registration.scope` is absolute and
 * ends with `/push-sw/`; its parent is the app (or the base path it lives
 * under), never an absolute site root — a non-root base would otherwise send
 * every click to a 404.
 */
function appRoot() {
  const scope = self.registration.scope;
  const trimmed = scope.endsWith("/") ? scope.slice(0, -1) : scope;
  const cut = trimmed.lastIndexOf("/");
  return cut === -1 ? `${self.location.origin}/` : trimmed.slice(0, cut + 1);
}

/**
 * A push payload may name any URL; only a same-origin one is honoured
 * (T-261116-KMY-04). Everything else — including a malformed value — lands on
 * the app root instead of opening a foreign page.
 */
function resolveTarget(raw) {
  const fallback = appRoot();
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try {
    const resolved = new URL(raw, self.location.origin);
    return resolved.origin === self.location.origin ? resolved.href : fallback;
  } catch {
    return fallback;
  }
}

function readPayload(event) {
  try {
    return event.data ? event.data.json() : {};
  } catch {
    return {};
  }
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  const title =
    typeof payload.title === "string" && payload.title.length > 0
      ? payload.title
      : DEFAULT_TITLE;
  const body = typeof payload.body === "string" ? payload.body : "";
  const target = resolveTarget(payload.url);

  event.waitUntil(
    self.registration.showNotification(title, { body, data: { url: target } }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const stored = event.notification.data ? event.notification.data.url : undefined;
  const target = resolveTarget(stored);

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (client.url === target) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});

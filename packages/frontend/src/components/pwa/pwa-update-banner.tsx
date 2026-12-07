// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, useSyncExternalStore } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  applyShellUpdate,
  dismissShellUpdate,
  getServerShellWorkerSnapshot,
  getShellWorkerSnapshot,
  subscribeShellWorker,
} from "@/lib/shell-worker";
import {
  getStreamActivitySnapshot,
  subscribeStreamActivity,
} from "@/lib/stream-activity";

/**
 * A controlled page is one the worker already serves: the update prompt must
 * never appear on a first install, where there is no previous version to
 * replace and no controller to activate over.
 */
function isControlled(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    navigator.serviceWorker.controller !== null
  );
}

/**
 * PWA-03 / UI-SPEC §2: the update prompt is an explicit, non-urgent
 * `role="status"` banner, never a modal. It appears only when the store says a
 * worker is actually waiting on a controlled page, and Apply is refused while a
 * chat stream is active so the deferred `controllerchange` reload cannot
 * destroy an in-flight response (T-262-15).
 *
 * Dismissal is owned by the store: `dismissShellUpdate()` hides this worker's
 * prompt and a newer waiting worker re-publishes `updateReady`, re-showing it.
 */
export function PwaUpdateBanner() {
  const { t } = useTranslation();
  const snapshot = useSyncExternalStore(
    subscribeShellWorker,
    getShellWorkerSnapshot,
    getServerShellWorkerSnapshot,
  );
  const streamActive = useSyncExternalStore(
    subscribeStreamActivity,
    getStreamActivitySnapshot,
    () => false,
  );
  const [applying, setApplying] = useState(false);

  if (!snapshot.updateReady || !isControlled()) return null;

  const apply = (): void => {
    // The waiting worker can disappear between the render and the click: a
    // `false` return means there is no target, so the card must stay
    // interactive rather than strand the UI in "updating".
    if (!applyShellUpdate()) return;
    setApplying(true);
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-3">
      <div
        role="status"
        aria-live="polite"
        className="flex flex-wrap items-center gap-3 rounded-xl border bg-surface px-4 py-3"
      >
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{t("pwa.update.title")}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("pwa.update.body")}
          </p>
          {streamActive ? (
            <p className="text-xs text-muted-foreground">{t("pwa.update.waitForStream")}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={apply} disabled={streamActive || applying}>
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" />
            ) : null}
            {applying ? t("pwa.update.applying") : t("pwa.update.apply")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => dismissShellUpdate()}
            disabled={applying}
          >
            {t("pwa.update.later")}
          </Button>
        </div>
      </div>
    </div>
  );
}

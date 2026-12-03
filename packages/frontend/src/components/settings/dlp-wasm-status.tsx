// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { getWasmNormalizers } from "@/lib/wasm-normalizers";

/**
 * Probes the shared WASM normalizer cache once on mount: the status probe and
 * the query hooks share one load attempt for the page session, so a failure
 * costs a single fetch rather than one per consumer. On success it renders
 * nothing (client-side scanning is available silently); on failure it shows
 * the localized error state — there is no JS fallback by design, the
 * server-side DLP gate stays authoritative.
 */
export function DlpWasmStatus() {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getWasmNormalizers().then((result) => {
      if (!cancelled && !result.ok) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!failed) return null;

  return (
    <div
      role="alert"
      className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300"
    >
      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
      <span>{t("wasm.loadError")}</span>
    </div>
  );
}

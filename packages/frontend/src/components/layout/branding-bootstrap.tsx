// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect } from "react";

import { useToken } from "@/hooks/use-token";
import { accentFromSettings, applyAccentColor, storeAccentColor } from "@/lib/appearance";
import { useSystemSettings } from "@/queries/use-system-settings";

/**
 * D-09 — apply the server's accent colour once the settings resolve, and on
 * every refetch (a colour saved by the plugin after invalidation appears
 * without a reload). The value is authoritative; when the server reports none
 * both the inline `--brand` and the localStorage cache are cleared so the
 * stylesheet default shows through. There is no community fallback colour.
 */
export function BrandingBootstrap(): null {
  const token = useToken();
  const settings = useSystemSettings(token !== null);

  useEffect(() => {
    const data = settings.data;
    if (data === undefined) return;
    const accent = accentFromSettings(data);
    applyAccentColor(accent);
    storeAccentColor(accent);
  }, [settings.data]);

  return null;
}

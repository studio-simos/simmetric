// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useToken } from "@/hooks/use-token";
import { accentFromSettings } from "@/lib/appearance";
import type { SettingsEntry } from "@/lib/system-settings-types";
import { useSystemSettings } from "@/queries/use-system-settings";

/**
 * The four white-label values the enterprise plugin writes: application name,
 * subtitle, icon URL and accent colour. The community side only renders them —
 * the branding form and the icon upload live in the plugin.
 */
export interface Branding {
  name: string | null;
  subtitle: string | null;
  iconUrl: string | null;
  accent: string | null;
}

/** A missing row and an empty value are the same fact here: not configured. */
function readText(entries: readonly SettingsEntry[], key: string): string | null {
  const value = entries.find((entry) => entry.key === key)?.value.trim() ?? "";
  return value === "" ? null : value;
}

const HTTP_URL_RE = /^https?:\/\//i;

/**
 * Only a root-relative path with a single leading slash or an absolute
 * `http(s)` URL may reach an `<img src>`. A protocol-relative `//host` would
 * let an operator point the logo at another origin, and a bare relative path
 * has no meaning in this app; both become `null`.
 */
function readIconUrl(entries: readonly SettingsEntry[]): string | null {
  const value = readText(entries, "BRANDING_APP_ICON_URL");
  if (value === null) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  return HTTP_URL_RE.test(value) ? value : null;
}

export function brandingFromSettings(entries: readonly SettingsEntry[]): Branding {
  return {
    name: readText(entries, "BRANDING_APP_NAME"),
    subtitle: readText(entries, "BRANDING_APP_SUBTITLE"),
    iconUrl: readIconUrl(entries),
    accent: accentFromSettings(entries),
  };
}

/**
 * One selector over `GET /api/system/settings`. The query is gated on the JWT
 * (D-09, like the manifest bootstrap), so the login/register/setup pages issue
 * no request; the shared query key means every caller uses one cache entry.
 * The value is derived per render and must never become an effect dependency.
 */
export function useBranding(): Branding {
  const token = useToken();
  const settings = useSystemSettings(token !== null);
  return brandingFromSettings(settings.data ?? []);
}

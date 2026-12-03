// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Form helpers shared by the provider dialogs (Phase 258, D-01): the custom
 * provider dialog and the existing advanced/edit dialog use the same URL guard
 * and the same server-message mapping, so neither copy can drift.
 */

import { ApiError, isSectionModifyDenied } from "@/lib/api";

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function messageFor(error: unknown, fallback: string, locked: string): string {
  if (isSectionModifyDenied(error)) return locked;
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/**
 * Copy key for a probe failure token (todo 2026-11-29 — 258 WR-03).
 *
 * The server answers a machine token (`auth` | `timeout` | `network` |
 * `unsupported`); the dialog translates it. An unknown or legacy value falls
 * back to a generic localized copy, so no raw English prose is ever rendered
 * inside a localized dialog.
 */
const PROBE_ERROR_KEYS: Record<string, string> = {
  auth: "settings.providers.custom.probeErrorAuth",
  timeout: "settings.providers.custom.probeErrorTimeout",
  network: "settings.providers.custom.probeErrorNetwork",
  unsupported: "settings.providers.custom.probeErrorUnsupported",
};

export function probeErrorCopyKey(error: string | undefined): string {
  if (error) {
    const key = PROBE_ERROR_KEYS[error];
    if (key) return key;
  }
  return "settings.providers.custom.probeErrorUnknown";
}

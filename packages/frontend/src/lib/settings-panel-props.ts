// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * What the provider callback can say on its way back. The parameter is a
 * notification, never an authorization decision: the panels still read the
 * server's state for truth.
 */
export type OauthReturn = "authorized" | "error";

/**
 * Anything the callback says that is not an explicit success is an error: an
 * unknown or future status must not be silently dropped and leave the user
 * without an outcome. A missing or empty value is no return at all.
 */
export function parseOauthReturn(value: unknown): OauthReturn | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  return value === "authorized" ? "authorized" : "error";
}

/** Props every settings panel may receive; most ignore them. */
export interface SettingsPanelProps {
  oauth?: OauthReturn | undefined;
  onOauthConsumed?: (() => void) | undefined;
}

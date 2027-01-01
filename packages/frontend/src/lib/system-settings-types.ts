// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * One row of `GET /system/settings`. `value` is ALWAYS a string, and an empty
 * string is a value ("not configured"), never an absence — the difference
 * matters because a blank preset means "fall through to the next tier", while
 * a missing row would mean "we did not read it".
 */
export interface SettingsEntry {
  key: string;
  value: string;
  /** Set for infrastructure keys the server refuses to write; read from ENV or defaults. */
  readOnly: boolean;
  /**
   * A non-empty variable exists in the environment for this key. Presence
   * only — the environment value is never sent to the client. The DB value
   * still wins when a non-empty row exists.
   *
   * ALLOW_REGISTRATION is the exception (Phase 288, D-01/D-03): ENV presence
   * wins, including the empty string; `value` is the resolved "true"/"false"
   * and `envShadowedByDb` is never emitted for that key.
   */
  envOverridden: boolean;
  /**
   * A non-empty environment variable exists but is currently shadowed by a
   * non-empty DB row (the stored value takes precedence). Absent when ENV is
   * in effect (e.g. seeded empty sentinel) or when no env var exists.
   */
  envShadowedByDb?: boolean;
}

export interface SettingsConfig {
  key: string;
  value: string;
}

/** The `PUT` answer: partial by construction, so both lists have to be read. */
export interface SettingsUpdateResult {
  updated: string[];
  rejected: string[];
}

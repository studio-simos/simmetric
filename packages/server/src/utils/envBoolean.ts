// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 288 (D-01): the single env-boolean parser, extracted from
 * config/env.ts so the shared ALLOW_REGISTRATION resolver can use the exact
 * same fail-safe semantics without importing the mocked Zod env module.
 *
 * A boolean passes through unchanged; a string is false only when its
 * trimmed, lowercased form is one of "false", "0", "no", "off", "" — anything
 * else (including "anything-else") is true.
 */
export function parseEnvBoolean(value: string | boolean): boolean {
  return typeof value === "boolean"
    ? value
    : !["false", "0", "no", "off", ""].includes(value.trim().toLowerCase());
}

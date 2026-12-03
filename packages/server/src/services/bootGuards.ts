// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 plan 04 (S-251-08, D-03, T-252-11) — boot-time advisor for the
 * workspace role-grading flag.
 *
 * `WORKSPACE_ROLE_ENFORCEMENT=false` silently degrades viewer/editor grading
 * to the pre-189 binary access model. Nothing at runtime surfaces the flip, so
 * the boot must name it. The decision is a PURE function: it takes the already
 * resolved value, reads no environment, logs nothing and therefore can be
 * tested without a boot. `index.ts` calls it after `seedConfigDefaults()` and
 * emits the message with `logger.warn`.
 *
 * It is deliberately advisory, never a hard fail: the documented rollback
 * (`scripts/set-workspace-role-enforcement.cjs --value false`) must remain
 * usable, unlike the ENCRYPTION_KEY production hard fail.
 */

export const WORKSPACE_ROLE_ENFORCEMENT_KEY = "WORKSPACE_ROLE_ENFORCEMENT";

/**
 * Returns the boot warning when the resolved flag value is the literal
 * `"false"`, and null for every other input — including `undefined` (row
 * absent), `"true"` and the empty string (which resolves to the default).
 * The message names the key and its state; it never carries a configuration
 * value.
 */
export function workspaceRoleEnforcementWarning(
  value: string | undefined,
): string | null {
  if (value !== "false") return null;
  return (
    `[server] ${WORKSPACE_ROLE_ENFORCEMENT_KEY} resolves to "false" — ` +
    `role-graded workspace access is in SHADOW mode. Viewer/editor writes are ` +
    `graded but not blocked (binary workspace access applies). Set the key to ` +
    `"true" (settings UI, or scripts/set-workspace-role-enforcement.cjs --value true) ` +
    `to enforce. This warning is advisory; boot continues.`
  );
}

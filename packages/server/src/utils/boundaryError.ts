// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 18 (HARDEN-02, D-04/D-05) — the boundary-error leaf.
 *
 * A contained boundary failure (Prisma/driver, provider HTTP, SMTP, network)
 * may carry a message that names a table, a host, a constraint or a
 * principal. D-04 says a log line carries a STABLE CODE + the error CLASS
 * NAME only — never the provider/driver message and never a `cause` chain.
 *
 * This is the community half of a deliberate PAIR. The plugin carries a
 * byte-identical twin at `src/errors/boundaryError.ts`; the plugin cannot
 * import community code and D-09 forbids a shared-contract addition this
 * phase, so the logic is duplicated on purpose ("twin, not shared"). Each
 * twin has its own behaviour pin.
 *
 * Leaf purity: no imports, no I/O, no clock, no logger. Callers choose the
 * stable code; this module only renders the safe fragment.
 */

/**
 * Fixed vocabulary only. A standard error `name` (e.g.
 * `PrismaClientKnownRequestError`) is safe: it reveals the technology, never
 * a host, table, principal or value. The regex plus the 64-char cap stops an
 * arbitrary `name` from becoming a free-text channel.
 */
const SAFE_CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** The safe class name for any thrown value; `UnknownError` otherwise. */
export function boundaryErrorClass(err: unknown): string {
  if (err instanceof Error && SAFE_CLASS.test(err.name)) return err.name;
  return "UnknownError";
}

/** One log-ready fragment: a caller-chosen stable code + the class name. */
export function describeBoundaryError(code: string, err: unknown): string {
  return `code=${code} class=${boundaryErrorClass(err)}`;
}

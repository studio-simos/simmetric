// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The per-document privacy log behind the draft chip. The verdict is an
 * aggregate of the rows the server returned: `counted` is how many rows were
 * readable, `online` whether at least one of them left the host.
 */
export interface RequestPrivacyVerdict {
  online: boolean;
  counted: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * `null` means the body itself is unreadable — a different fact from an empty
 * log, which is `{ online: false, counted: 0 }`. Invalid rows are dropped, so
 * a garbled row never casts a vote.
 */
export function normalizeRequestPrivacy(raw: unknown): RequestPrivacyVerdict | null {
  const record = asRecord(raw);
  if (!record) return null;
  const rows = record["logs"];
  if (!Array.isArray(rows)) return null;

  let online = false;
  let counted = 0;
  for (const row of rows) {
    const entry = asRecord(row);
    if (!entry) continue;
    const kind = entry["kind"];
    if (kind !== "online" && kind !== "local") continue;
    counted += 1;
    if (kind === "online") online = true;
  }
  return { online, counted };
}

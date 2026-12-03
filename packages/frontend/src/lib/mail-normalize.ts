// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * `POST /system/settings/mail-test` answers `{ delivered, carrier }`.
 *
 * The server never throws on a failed send: it reports the outcome instead.
 * `carrier:"smtp"` with `delivered:false` means the transport was configured
 * and the send failed; `carrier:"log"` with `delivered:false` means SMTP was
 * not configured and nothing left the server. Collapsing those two into "not
 * delivered" would tell the operator two different stories with one word.
 */
export interface MailTestResult {
  delivered: boolean;
  carrier: "smtp" | "log";
}

export function normalizeMailTestResult(raw: unknown): MailTestResult | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const delivered = record["delivered"];
  const carrier = record["carrier"];
  if (typeof delivered !== "boolean") return null;
  if (carrier !== "smtp" && carrier !== "log") return null;
  return { delivered, carrier };
}

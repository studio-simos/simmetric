// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * A VAPID public key is an uncompressed P-256 point in base64url: 65 bytes,
 * 87 characters, the first byte `0x04` rendering as a leading `B`. Checking the
 * shape keeps a bug that answers the string `"undefined"` from being copied as
 * if it were a key.
 */
const VAPID_PUBLIC_KEY_SHAPE = /^B[0-9A-Za-z_-]{86}$/;

/**
 * `GET /system/push/vapid-key` answers `{ publicKey }`. The private half never
 * leaves the server, so there is nothing else to read here.
 */
export function normalizeVapidKey(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const value = (raw as Record<string, unknown>)["publicKey"];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return VAPID_PUBLIC_KEY_SHAPE.test(trimmed) ? trimmed : null;
}

export interface TestPushResult {
  succeeded: number;
  failed: number;
}

/**
 * `POST /system/push/test` answers `{message, succeeded, failed}`. Anything
 * that is not two non-negative integers is not that answer: returning zeros
 * would turn "I could not read the reply" into "nothing was subscribed", which
 * is a different and false statement.
 */
export function normalizeTestPushResult(raw: unknown): TestPushResult | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const succeeded = record["succeeded"];
  const failed = record["failed"];
  if (!Number.isInteger(succeeded) || !Number.isInteger(failed)) return null;
  const ok = succeeded as number;
  const ko = failed as number;
  if (ok < 0 || ko < 0) return null;
  return { succeeded: ok, failed: ko };
}

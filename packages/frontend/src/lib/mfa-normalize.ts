// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  mfaPolicyRequirementSchema,
  type MfaPolicy,
} from "@simmetric-chat/shared/schemas/mfa.schema";

export interface MfaStatus {
  enabled: boolean;
  enabledAt: string | null;
  pendingEnrollment: boolean;
  recoveryCodesRemaining: number;
  lockedUntil: string | null;
}

export interface MfaEnrollStart {
  otpauthUri: string;
  manualKey: string;
  expiresAt: string;
}

const RECOVERY_CODE_COUNT = 10;
const BASE32_PATTERN = /^[A-Z2-7]+=*$/i;
const MFA_POLICY_KEYS = new Set(["requirement", "roleIds"]);

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Absent/null timestamps normalize to `null`; a present value that is not a
 * non-empty string is invalid (`undefined`) so the caller can reject the whole
 * payload instead of guessing an "active" state.
 */
function readNullableTimestamp(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && value.length > 0) return value;
  return undefined;
}

/**
 * `GET /auth/mfa/status` — never guesses an active state: any malformed field
 * returns `null` so the hook rejects the 2xx as unreadable.
 */
export function normalizeMfaStatus(raw: unknown): MfaStatus | null {
  const record = asRecord(raw);
  if (record === null) return null;

  const enabled = record["enabled"];
  const pendingEnrollment = record["pendingEnrollment"];
  const recoveryCodesRemaining = record["recoveryCodesRemaining"];
  if (typeof enabled !== "boolean" || typeof pendingEnrollment !== "boolean") return null;
  if (
    typeof recoveryCodesRemaining !== "number" ||
    !Number.isFinite(recoveryCodesRemaining) ||
    !Number.isInteger(recoveryCodesRemaining) ||
    recoveryCodesRemaining < 0
  ) {
    return null;
  }

  const enabledAt = readNullableTimestamp(record["enabledAt"]);
  const lockedUntil = readNullableTimestamp(record["lockedUntil"]);
  if (enabledAt === undefined || lockedUntil === undefined) return null;

  return {
    enabled,
    enabledAt,
    pendingEnrollment,
    recoveryCodesRemaining,
    lockedUntil,
  };
}

/**
 * `POST /auth/mfa/enroll/start` — one-time enrollment payload. A missing or
 * malformed `otpauth://` URI or base32 key returns `null` so no QR is rendered.
 */
export function normalizeMfaEnrollStart(raw: unknown): MfaEnrollStart | null {
  const record = asRecord(raw);
  if (record === null) return null;

  const otpauthUri = readNonEmptyString(record["otpauthUri"]);
  const manualKey = readNonEmptyString(record["manualKey"]);
  const expiresAt = readNonEmptyString(record["expiresAt"]);
  if (otpauthUri === null || !otpauthUri.startsWith("otpauth://")) return null;
  if (manualKey === null || !BASE32_PATTERN.test(manualKey)) return null;
  if (expiresAt === null) return null;

  return { otpauthUri, manualKey, expiresAt };
}

/**
 * Recovery codes must arrive as exactly 10 non-empty strings; a partial set is
 * never shown as complete.
 */
export function normalizeRecoveryCodes(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length !== RECOVERY_CODE_COUNT) return null;
  const codes: string[] = [];
  for (const code of raw) {
    if (typeof code !== "string" || code.length === 0) return null;
    codes.push(code);
  }
  return codes;
}

/**
 * Exact `{ requirement, roleIds }` policy shape (no unknown keys), matching the
 * shared policy contract. `roleIds` is validated as a string array.
 */
export function normalizeMfaPolicy(raw: unknown): MfaPolicy | null {
  const record = asRecord(raw);
  if (record === null) return null;
  const keys = Object.keys(record);
  if (keys.some((key) => !MFA_POLICY_KEYS.has(key))) return null;
  if (!("requirement" in record) || !("roleIds" in record)) return null;

  const requirement = mfaPolicyRequirementSchema.safeParse(record["requirement"]);
  if (!requirement.success) return null;

  const rawRoleIds = record["roleIds"];
  if (!Array.isArray(rawRoleIds)) return null;
  const roleIds: string[] = [];
  for (const roleId of rawRoleIds) {
    if (typeof roleId !== "string") return null;
    roleIds.push(roleId);
  }

  return { requirement: requirement.data, roleIds };
}

/**
 * Stored `MFA_POLICY` SystemConfig value → policy view. Any missing, empty,
 * malformed or unknown value resolves to the server-parity default `optional`
 * without throwing, so the admin panel never locks itself out.
 */
export function parseStoredMfaPolicy(value: string | undefined | null): MfaPolicy {
  const fallback = (): MfaPolicy => ({ requirement: "optional", roleIds: [] });
  if (typeof value !== "string" || value.length === 0) return fallback();
  try {
    const parsed: unknown = JSON.parse(value);
    return normalizeMfaPolicy(parsed) ?? fallback();
  } catch {
    return fallback();
  }
}

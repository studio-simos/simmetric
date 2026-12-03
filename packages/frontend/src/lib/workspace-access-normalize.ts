// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  WORKSPACE_ACCESS_ROLES,
  type BulkGrantResult,
  type WorkspaceAccessGrant,
  type WorkspaceAccessRole,
  type WorkspaceUserOption,
} from "./workspace-access-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRequired(value: unknown): string | null {
  const text = readString(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Only the three values the server accepts; anything else is "unknown". */
function readRole(value: unknown): WorkspaceAccessRole | null {
  return WORKSPACE_ACCESS_ROLES.find((role) => role === value) ?? null;
}

function normalizeAccessGrant(raw: unknown): WorkspaceAccessGrant | null {
  const record = asRecord(raw);
  if (!record) return null;
  const userId = readRequired(record["userId"]);
  if (userId === null) return null;
  return {
    userId,
    username: readRequired(record["username"]),
    role: readRole(record["role"]),
    grantedAt: readString(record["grantedAt"]) ?? "",
    grantedBy: readString(record["grantedBy"]),
  };
}

export function normalizeAccessGrants(raw: unknown): WorkspaceAccessGrant[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const grant = normalizeAccessGrant(item);
    return grant ? [grant] : [];
  });
}

function normalizeWorkspaceUser(raw: unknown): WorkspaceUserOption | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = readRequired(record["id"]);
  const username = readRequired(record["username"]);
  if (id === null || username === null) return null;

  const fullName = [readRequired(record["firstName"]), readRequired(record["lastName"])]
    .filter((part): part is string => part !== null)
    .join(" ");

  return { id, username, displayName: fullName.length > 0 ? fullName : username };
}

export function normalizeWorkspaceUsers(raw: unknown): WorkspaceUserOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const user = normalizeWorkspaceUser(item);
    return user ? [user] : [];
  });
}

/**
 * `POST /access/bulk` answers `{ granted, failed[] }`. A partial result is a
 * partial result: the caller must be able to name who was left out. A payload
 * whose shape is unrecognisable returns `null` — the caller must not report a
 * success the server never confirmed.
 */
export function normalizeBulkGrantResult(raw: unknown): BulkGrantResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const granted = record["granted"];
  const failed = record["failed"];
  if (typeof granted !== "number" || !Number.isFinite(granted) || granted < 0) return null;
  if (!Array.isArray(failed)) return null;

  const failures: BulkGrantResult["failed"] = [];
  for (const item of failed) {
    const entry = asRecord(item);
    const userId = entry ? readRequired(entry["userId"]) : null;
    if (!entry || userId === null) return null;
    failures.push({ userId, error: readString(entry["error"]) ?? "" });
  }
  return { granted, failed: failures };
}

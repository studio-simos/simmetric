// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Tolerant readers for the user profile payloads. `PATCH /users/:id` returns
 * the whole user, whose `roles` shape differs from `GET /auth/me` — so the
 * client keeps only the fields it can safely merge into the auth cache.
 */

export interface ProfileFields {
  firstName: string | null;
  lastName: string | null;
  email: string;
  customInstructions: string | null;
  avatar: string | null;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

/** Trimmed text, or `null` for anything that is not a non-empty string. */
function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeProfileFields(raw: unknown): ProfileFields | null {
  const record = asRecord(raw);
  if (!record) return null;
  const email = textOrNull(record["email"]);
  if (!email) return null;
  return {
    firstName: textOrNull(record["firstName"]),
    lastName: textOrNull(record["lastName"]),
    email,
    customInstructions: textOrNull(record["customInstructions"]),
    avatar: textOrNull(record["avatar"]),
  };
}

export function normalizeAvatarPath(raw: unknown): string | null {
  const record = asRecord(raw);
  if (!record) return null;
  return textOrNull(record["avatar"]);
}

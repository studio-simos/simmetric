// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { i18n } from "@/i18n";

/** Returns up to two uppercase initials from a display name. */
export const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
};

interface DisplayNameUser {
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
}

/** "Nome Cognome", then username, then a generic label. */
export function getDisplayName(user: DisplayNameUser): string {
  const full = [user.firstName, user.lastName]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" ")
    .trim();
  if (full) return full;
  return user.username?.trim() || i18n.t("common.user");
}

/** Base delay range in ms per streamed token, by reply speed. */
const tokenDelay = { slow: [45, 80], normal: [18, 53], fast: [4, 12] } as const;

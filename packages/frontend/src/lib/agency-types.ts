// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * One sub-user as `GET /agency/users` reports it. `permissions` are the
 * OVERRIDES the sponsor granted — not the effective set — because the
 * permission write is a full replace: the picker must reopen on exactly these
 * or the next save would wipe grants nobody asked to remove.
 */
export interface AgencySubUser {
  id: string;
  username: string;
  email: string;
  disabledAt: string | null;
  mustChangePassword: boolean;
  createdAt: string | null;
  permissions: string[];
}

/** The sponsor's allowance, from `GET /agency/ceiling`. */
export interface AgencyCeiling {
  maxSponsoredUsers: number;
  active: number;
  remaining: number;
}

/**
 * `password` is optional on purpose: when it is absent the server generates
 * one and returns it once. `exactOptionalPropertyTypes` forbids assigning
 * `undefined`, so the field is only ever set when there is a value.
 */
export interface CreateSubUserInput {
  username: string;
  email: string;
  password?: string;
}

/** The `201` of `POST /agency/users`, normalised. */
export interface CreatedSubUser {
  id: string;
  username: string;
  email: string;
  mustChangePassword: boolean;
  /** Present only when the caller left the password empty. */
  generatedPassword: string | null;
}

export interface UpdateSubUserPermissionsInput {
  userId: string;
  permissions: string[];
}

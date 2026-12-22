// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** One role as it rides on a user row: enough to label it, nothing more. */
export interface UserRoleRef {
  id: string;
  name: string;
  isDefault: boolean;
}

/**
 * A person as `GET /auth/users` reports them. `permissions` is the flattened
 * union of the user's roles — the same set the server uses to answer
 * `requireAdmin` — which is why the admin badge reads from it instead of from
 * a role name.
 */
export interface AdminUser {
  id: string;
  username: string;
  email: string;
  createdAt: string | null;
  roles: UserRoleRef[];
  permissions: string[];
  /** Maximum active sub-users this person can sponsor; null = fail-closed 0. */
  maxSponsoredUsers: number | null;
}

export interface CreateUserInput {
  username: string;
  email: string;
  password: string;
  /** The server resolves the role by NAME, not by id. */
  roleName: string;
}

export interface UpdateUserInput {
  id: string;
  username: string;
  email: string;
  maxSponsoredUsers: number | null;
}

export interface UpdateUserRolesInput {
  userId: string;
  /** Role ids the user does not have yet. */
  assign: string[];
  /** Role ids the user must lose. */
  revoke: string[];
}

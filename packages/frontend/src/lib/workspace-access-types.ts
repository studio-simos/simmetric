// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Wire model of workspace access grants
 * (`/workspaces/:workspaceId/access`).
 *
 * `role` is nullable because legacy rows predate the role column; the UI shows
 * those rows without a badge instead of guessing a role.
 */

export const WORKSPACE_ACCESS_ROLES = ["owner", "editor", "viewer"] as const;

export type WorkspaceAccessRole = (typeof WORKSPACE_ACCESS_ROLES)[number];

export interface WorkspaceAccessGrant {
  userId: string;
  /** `null` when the server could not resolve the user (deleted account). */
  username: string | null;
  role: WorkspaceAccessRole | null;
  grantedAt: string;
  /** `null` on rows granted before the column existed. */
  grantedBy: string | null;
}

/** A user the caller may grant access to (`GET /api/users`). */
export interface WorkspaceUserOption {
  id: string;
  username: string;
  displayName: string;
}

/** One entry of the `failed[]` list returned by the bulk grant. */
interface BulkGrantFailure {
  userId: string;
  error: string;
}

/** Result of `POST /workspaces/:id/access/bulk`. */
export interface BulkGrantResult {
  granted: number;
  failed: BulkGrantFailure[];
}

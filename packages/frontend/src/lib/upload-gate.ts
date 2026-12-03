// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export interface UploadGateInput {
  isAdmin: boolean;
  /** `undefined` means the settings could not be read. */
  allowNonAdminUpload: string | undefined;
  /** `undefined` means the workspace itself is unknown. */
  workspaceAllowMemberUploads: boolean | undefined;
  canWrite: boolean;
}

export type UploadGate = "allowed" | "denied" | "unknown";

/**
 * The server accepts an upload when the caller can write documents and is
 * either an admin, covered by `ALLOW_NON_ADMIN_UPLOAD`, or covered by the
 * workspace's member-upload flag. An unreadable setting is not a "no": it
 * leaves the verdict `unknown` so the caller can stay out of the way instead
 * of showing a refusal it cannot back up.
 */
export function resolveUploadGate(input: UploadGateInput): UploadGate {
  if (!input.canWrite) return "denied";
  if (input.isAdmin) return "allowed";
  if (input.workspaceAllowMemberUploads === true) return "allowed";
  if (input.allowNonAdminUpload === "true") return "allowed";
  if (input.allowNonAdminUpload === undefined) return "unknown";
  return "denied";
}

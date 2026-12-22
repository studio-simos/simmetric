// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export type DocumentStatus = "pending" | "processing" | "completed" | "failed" | "cancelled";

/** Phase 278 (D-12): per-document ACL mode. */
export type DocumentAclMode = "workspace" | "roles";
/** Workspace roles that can be granted document access; `admin` is never one. */
export type DocumentAclRole = "viewer" | "editor" | "owner";
export const DOCUMENT_ACL_ROLES: readonly DocumentAclRole[] = ["viewer", "editor", "owner"];

/** Effective ACL of one document (`GET/PUT /documents/:id/acl`). */
export interface DocumentAcl {
  mode: DocumentAclMode;
  roles: DocumentAclRole[];
}

/** One document row as returned by `GET /documents` (fields normalized). */
export interface DocumentSummary {
  id: string;
  workspaceId: string;
  name: string;
  type: string;
  chunkCount: number;
  embeddingModel: string;
  status: DocumentStatus;
  statusMessage: string | null;
  progress: number;
  fileSize: number;
  createdAt: string;
  /** Additive DLP scan fields; `null` means the server did not serve them. */
  dlpScanState: string | null;
  dlpScannedAt: string | null;
  dlpEntityCount: number | null;
  /** Additive ACL mode; anything unknown normalizes to `"workspace"`. */
  aclMode: DocumentAclMode;
}

/** Response of `GET /documents/:id/attachment-status`. */
export interface DocumentStatusResponse {
  name: string;
  status: DocumentStatus;
  progress: number;
}

/** Response of `GET /documents/:id/text` (masked unless `?unmask=true`). */
export interface DocumentText {
  text: string;
  length: number;
  name: string;
  type: string;
  status: DocumentStatus;
}

/** Response of `POST /documents/bulk-delete`: partial success is normal. */
export interface BulkDeleteResult {
  deleted: string[];
  failed: { id: string; error: string }[];
}

/**
 * Placeholder-token probe: the masker writes `[PERSON_1]`-shaped tokens, so
 * their presence is server truth that a document carries DLP entities.
 */
const DLP_PLACEHOLDER_REGEX = /\[\s*[A-Z][A-Z_]*\s*_\s*\d+\s*\]/;

export function hasDlpPlaceholders(text: string | undefined): boolean {
  return typeof text === "string" && DLP_PLACEHOLDER_REGEX.test(text);
}

const DOCUMENT_STATUSES: readonly DocumentStatus[] = [
  "pending",
  "processing",
  "completed",
  "failed",
  "cancelled",
];

export function isDocumentStatus(value: unknown): value is DocumentStatus {
  return typeof value === "string" && (DOCUMENT_STATUSES as readonly string[]).includes(value);
}

export function isTerminalStatus(status: DocumentStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

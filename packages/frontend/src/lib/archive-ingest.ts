// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Ingesting content into an archive: the server wants the file staged in a
 * workspace first, then attached to the archive's Knowledge Base; a URL skips
 * the assignment because it has nowhere to be staged.
 */
import { apiPost, apiUpload } from "@/lib/api";

/** The server answered with something the client cannot use. */
export class IngestResponseError extends Error {
  constructor() {
    super("invalid_response");
    this.name = "IngestResponseError";
  }
}

/**
 * The file was staged but the archive never picked it up (assign failed, or the
 * Knowledge Base leg was rejected). The draft exists: the caller must say so.
 */
export class ArchiveAttachError extends Error {
  constructor(detail?: string) {
    super(detail ?? "attach_failed");
    this.name = "ArchiveAttachError";
  }
}

export interface StageArchiveFileInput {
  file: File;
  workspaceId: string;
}

function readDraftId(raw: unknown): string {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const id = (raw as Record<string, unknown>)["id"];
    if (typeof id === "string" && id.trim().length > 0) return id;
  }
  throw new IngestResponseError();
}

/** Returns the id of the staged draft; nothing is processed yet. */
export async function stageArchiveFile({
  file,
  workspaceId,
}: StageArchiveFileInput): Promise<string> {
  const body = new FormData();
  body.append("file", file);
  body.append("workspaceId", workspaceId);
  return readDraftId(await apiUpload<unknown>("/uploads", body));
}

/** Attaches a staged draft to the archive: Knowledge Base only, no RAG. */
export async function assignDraftToArchive({
  draftId,
  archiveId,
}: {
  draftId: string;
  archiveId: string;
}): Promise<void> {
  let body: unknown;
  try {
    body = await apiPost<unknown>(`/uploads/${draftId}/assign`, {
      kb: true,
      rag: false,
      archiveId,
    });
  } catch (err) {
    throw new ArchiveAttachError(err instanceof Error ? err.message : undefined);
  }

  // The route answers 200 even when a leg rejected its work: only the leg
  // status tells whether a job was actually created.
  const kbResult =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)["kbResult"]
      : undefined;
  if (kbResult !== undefined && kbResult !== null && kbResult !== "fulfilled") {
    throw new ArchiveAttachError();
  }
}

export interface IngestUrlInput {
  url: string;
  workspaceId: string;
  archiveId: string;
}

export async function ingestUrlIntoArchive({
  url,
  workspaceId,
  archiveId,
}: IngestUrlInput): Promise<void> {
  await apiPost<unknown>("/uploads", { sourceType: "url", url, workspaceId, archiveId });
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { AssignDraftBody, DraftDestination, UploadDraft } from "./upload-draft-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * An empty string is the server's "not started" status, not a status a leg can
 * be in: keeping it would make the polling predicate treat the leg as forever
 * in flight.
 */
function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Terminal statuses — anything else means the leg is still in flight. */
const TERMINAL_LEG_STATUSES = new Set(["completed", "failed", "cancelled", "canceled"]);

/**
 * A leg is terminal once it succeeded, failed or was cancelled. The RAG leg
 * reports lowercase statuses and the KB leg uppercase ones, so the comparison
 * is case-insensitive; `null` and `""` mean the leg never started, which is
 * neither a terminal outcome nor an in-flight one.
 */
export function isLegTerminal(status: string | null): boolean {
  if (status === null || status === "") return false;
  return TERMINAL_LEG_STATUSES.has(status.toLowerCase());
}

/**
 * A leg is in flight until it reaches a terminal status. The RAG leg reports
 * lowercase statuses and the KB leg uppercase ones, so the comparison is
 * case-insensitive; `null` and `""` both mean the leg never started.
 */
export function isLegInFlight(status: string | null): boolean {
  if (status === null || status === "") return false;
  return !TERMINAL_LEG_STATUSES.has(status.toLowerCase());
}

/**
 * The legs a draft is actually running. The server sets `ragEnabled`/`kbEnabled`
 * when a draft is assigned; legacy rows carry neither flag, so for those the
 * statuses the server did report are the only evidence of a leg.
 */
function consideredLegStatuses(draft: UploadDraft): Array<string | null> {
  if (draft.ragEnabled || draft.kbEnabled) {
    const statuses: Array<string | null> = [];
    if (draft.ragEnabled) statuses.push(draft.ragStatus);
    if (draft.kbEnabled) statuses.push(draft.kbStatus);
    return statuses;
  }
  const statuses: Array<string | null> = [];
  if (draft.ragStatus !== null) statuses.push(draft.ragStatus);
  if (draft.kbStatus !== null) statuses.push(draft.kbStatus);
  return statuses;
}

/**
 * The server leaves `parseStatus` at `"assigned"` even when a leg fails or is
 * cancelled; only both enabled legs succeeding derives `"done"`. A draft is in
 * flight while it is assigned and at least one enabled leg is non-terminal
 * (including a leg that has not started yet, `null`).
 */
export function isDraftInFlight(draft: UploadDraft): boolean {
  if (draft.parseStatus !== "assigned") return false;
  return consideredLegStatuses(draft).some((status) => !isLegTerminal(status));
}

/** A settled draft is `done`, or assigned with every enabled leg terminal. */
export function isDraftSettled(draft: UploadDraft): boolean {
  if (draft.parseStatus === "done") return true;
  if (draft.parseStatus !== "assigned") return false;
  return consideredLegStatuses(draft).every((status) => isLegTerminal(status));
}

/**
 * One server row → the UI shape. A row without an id or a name is dropped: the
 * panel cannot render or act on it and must not invent one.
 */
export function normalizeUploadDraft(raw: unknown): UploadDraft | null {
  const row = asRecord(raw);
  if (!row) return null;

  const id = asString(row["id"]);
  const originalName = asString(row["originalName"]);
  if (!id || !originalName) return null;

  return {
    id,
    parseStatus: asString(row["parseStatus"]),
    originalName,
    fileSize: asNumber(row["fileSize"]),
    mimeType: asString(row["mimeType"]),
    expiresAt: asString(row["expiresAt"]),
    ragStatus: asStringOrNull(row["ragStatus"]),
    kbStatus: asStringOrNull(row["kbStatus"]),
    ragProgress: asNumberOrNull(row["ragProgress"]),
    kbProgress: asNumberOrNull(row["kbProgress"]),
    ragEnabled: row["ragEnabled"] === true,
    kbEnabled: row["kbEnabled"] === true,
    assignedArchiveId: asStringOrNull(row["assignedArchiveId"]),
    ragJobId: asStringOrNull(row["ragJobId"]),
  };
}

/**
 * `GET /uploads/pending` answers an array. Anything else is unreadable —
 * `null`, never an empty list: the panel must not mistake a broken response
 * for "there are no drafts".
 */
export function normalizeUploadDrafts(raw: unknown): UploadDraft[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((item) => {
    const draft = normalizeUploadDraft(item);
    return draft ? [draft] : [];
  });
}

/**
 * The conditional-polling predicate. Once every enabled leg settles, polling
 * stops — `parseStatus` alone stays `"assigned"` after a failure.
 */
export function hasInFlightDraft(data: UploadDraft[] | undefined): boolean {
  if (!data || data.length === 0) return false;
  return data.some(isDraftInFlight);
}

/**
 * `POST /uploads/:id/assign` body for a chooser destination. The KB leg has
 * nowhere to land without an archive, so asking for it without one is a
 * caller bug, not a request to send.
 */
export function destinationToAssignBody(
  destination: DraftDestination,
  archiveId?: string,
): AssignDraftBody {
  switch (destination) {
    case "unassigned":
      return { rag: false, kb: false };
    case "rag":
      return { rag: true, kb: false };
    case "kb":
    case "both": {
      if (!archiveId) throw new Error("archive_required");
      return { rag: destination === "both", kb: true, archiveId };
    }
  }
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  IMAGE_ENGINES,
  IMAGE_JOB_STATUSES,
  type ImageEngine,
  type ImageGalleryPage,
  type ImageGalleryRowView,
  type ImageJobStatus,
  type ImageModelOption,
  type ImageQuotaView,
  type ImageStatusRowView,
} from "./image-types";

/**
 * Phase 264 (IMG-04) — the normalisers for the image surfaces.
 *
 * Every normaliser THROWS when the 2xx body is unreadable (the envelope or a
 * required array is missing), so TanStack surfaces an error instead of a card
 * silently rendering nothing (same contract as `use-documents.ts`). An
 * individual malformed row is skipped: one bad row must not blank a card whose
 * siblings are fine.
 */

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

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readNonNegativeInt(value: unknown): number {
  const number = readNumber(value);
  return number !== null && number >= 0 ? Math.trunc(number) : 0;
}

function readNullableInt(value: unknown): number | null {
  const number = readNumber(value);
  return number !== null ? Math.trunc(number) : null;
}

function readProgress(value: unknown): number {
  const number = readNumber(value);
  if (number === null) return 0;
  return Math.min(100, Math.max(0, Math.round(number)));
}

function readStatus(value: unknown): ImageJobStatus {
  return IMAGE_JOB_STATUSES.find((status) => status === value) ?? "failed";
}

function readEngine(value: unknown): ImageEngine | null {
  return IMAGE_ENGINES.find((engine) => engine === value) ?? null;
}

function invalidResponse(): never {
  throw new Error("invalid_response");
}

export function isTerminalImageStatus(status: ImageJobStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

function normalizeStatusRow(raw: unknown): ImageStatusRowView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const imageId = readRequired(record["imageId"]);
  if (imageId === null) return null;
  return {
    imageId,
    status: readStatus(record["status"]),
    progress: readProgress(record["progress"]),
    errorCode: readString(record["errorCode"]),
    mimeType: readString(record["mimeType"]),
    sizeBytes: readNullableInt(record["sizeBytes"]),
    width: readNullableInt(record["width"]),
    height: readNullableInt(record["height"]),
    costCents: readNonNegativeInt(record["costCents"]),
    currency: readString(record["currency"]),
  };
}

export interface NormalizedStatusResponse {
  requestId: string;
  images: ImageStatusRowView[];
}

/** `GET /workspaces/:wid/image-requests/:requestId`. */
export function normalizeImageStatusResponse(raw: unknown): NormalizedStatusResponse {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record["images"])) invalidResponse();
  const requestId = readRequired(record["requestId"]);
  if (requestId === null) invalidResponse();
  return {
    requestId,
    images: record["images"].flatMap((item) => {
      const row = normalizeStatusRow(item);
      return row ? [row] : [];
    }),
  };
}

function normalizeGalleryRow(raw: unknown): ImageGalleryRowView | null {
  const status = normalizeStatusRow(raw);
  const record = asRecord(raw);
  if (!status || !record) return null;
  const requestId = readRequired(record["requestId"]);
  const engine = readEngine(record["engine"]);
  const prompt = readString(record["prompt"]);
  if (requestId === null || engine === null || prompt === null) return null;
  return {
    ...status,
    requestId,
    chatId: readString(record["chatId"]),
    engine,
    prompt,
    createdAt: readString(record["createdAt"]) ?? "",
  };
}

/**
 * `GET /workspaces/:wid/images?limit=&cursor=` — one gallery page.
 *
 * `nextCursor` is opaque and replayed verbatim; an absent or empty value means
 * the last page. A malformed envelope throws (TanStack surfaces an error), and
 * an individual malformed row is skipped so one bad row cannot blank the grid.
 */
function readQuota(raw: unknown): ImageQuotaView {
  const record = asRecord(raw);
  const usedBytes = record ? readNonNegativeInt(record["usedBytes"]) : 0;
  const capValue = record ? record["capBytes"] : null;
  const capBytes =
    typeof capValue === "number" && Number.isFinite(capValue) && capValue >= 0
      ? Math.trunc(capValue)
      : null;
  return { usedBytes, capBytes };
}

export function normalizeImageGalleryPage(raw: unknown): ImageGalleryPage {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record["items"])) invalidResponse();
  const nextCursor = readString(record["nextCursor"]);
  return {
    items: record["items"].flatMap((item) => {
      const row = normalizeGalleryRow(item);
      return row ? [row] : [];
    }),
    nextCursor: nextCursor && nextCursor.length > 0 ? nextCursor : null,
    quota: readQuota(record["quota"]),
  };
}

/** `GET /workspaces/:wid/images?chatId=` — the card's rows (cursor ignored). */
export function normalizeImageGalleryList(raw: unknown): ImageGalleryRowView[] {
  return normalizeImageGalleryPage(raw).items;
}

/** `GET /providers/models/image`. */
export function normalizeImageModels(raw: unknown): ImageModelOption[] {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record["models"])) invalidResponse();
  return record["models"].flatMap((item) => {
    const entry = asRecord(item);
    if (!entry) return [];
    const id = readRequired(entry["id"]);
    const providerId = readRequired(entry["providerId"]);
    const model = readRequired(entry["model"]);
    const engine = readEngine(entry["engine"]);
    if (id === null || providerId === null || model === null || engine === null) return [];
    const price = readNumber(entry["pricePerImage"]);
    return [
      {
        id,
        providerId,
        providerName: readString(entry["providerName"]) ?? "",
        name: readString(entry["name"]) ?? model,
        model,
        engine,
        pricePerImage: price !== null && price >= 0 ? price : null,
        isLocal: entry["isLocal"] === true,
      },
    ];
  });
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04) — the wire model the composer's image surfaces read.
 *
 * `UNKNOWN`-free on purpose: the server's status vocabulary is closed, so an
 * unrecognised row is normalised to `failed` (terminal, typed copy) rather
 * than leaving the card polling forever.
 */

export const IMAGE_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export type ImageJobStatus = (typeof IMAGE_JOB_STATUSES)[number];

export const TERMINAL_IMAGE_STATUSES = [
  "succeeded",
  "failed",
  "cancelled",
] as const;

export const IMAGE_ENGINES = ["openai", "gemini", "a1111"] as const;
export type ImageEngine = (typeof IMAGE_ENGINES)[number];

/**
 * Phase 264 (IMG-03/D-25) — the closed typed error family, mirrored locally so
 * the card's copy map is EXHAUSTIVE (a new server code makes this file fail to
 * compile until it earns a localized sentence). Append-only, matching
 * `packages/shared/src/constants/image.ts`.
 */
export const IMAGE_ERROR_CODES = [
  "image.engine_unreachable",
  "image.egress_blocked",
  "image.moderation_blocked",
  "image.invalid_parameters",
  "image.provider_unavailable",
  "image.storage_failed",
  "image.cancelled",
  "image.request_not_found",
  "image.not_found",
  "image.quota_exceeded",
] as const;
export type ImageErrorCode = (typeof IMAGE_ERROR_CODES)[number];

/** One pickable image model from `GET /providers/models/image`. */
export interface ImageModelOption {
  id: string;
  providerId: string;
  providerName: string;
  name: string;
  model: string;
  engine: ImageEngine;
  pricePerImage: number | null;
  isLocal: boolean;
}

/** One per-image status row from `GET /image-requests/:requestId`. */
export interface ImageStatusRowView {
  imageId: string;
  status: ImageJobStatus;
  /** 0-100. */
  progress: number;
  errorCode: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  costCents: number;
  currency: string | null;
}

/**
 * One chat-scoped gallery row (`GET /images?chatId=`). The 263 status fields
 * PLUS the request anchor, the stored DLP-masked prompt, the engine and the
 * creation time — enough to re-render the card after a reload without a
 * ChatMessage.
 */
export interface ImageGalleryRowView extends ImageStatusRowView {
  requestId: string;
  chatId: string | null;
  engine: ImageEngine;
  prompt: string;
  createdAt: string;
}

/**
 * One workspace's image-byte usage (D-12). Server truth: the client formats
 * these bytes for the quota line, it never recomputes them.
 */
export interface ImageQuotaView {
  usedBytes: number;
  /** `null` only when the admin explicitly chose unlimited. */
  capBytes: number | null;
}

/**
 * One workspace-gallery page (`GET /images?limit=&cursor=`). The cursor is
 * opaque: the client only stores and replays it, never builds one.
 */
export interface ImageGalleryPage {
  items: ImageGalleryRowView[];
  nextCursor: string | null;
  quota: ImageQuotaView;
}

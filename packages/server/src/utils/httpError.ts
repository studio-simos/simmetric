// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * httpError — canonical HTTP error contract (api-design sweep, 2026-09-24).
 *
 * The API previously spoke only prose: 653× `{ error: "<human message>" }`
 * with no machine-readable code and no way to correlate a 500 with the
 * server logs. This module is the migration seam:
 *
 *   - `requestIdMiddleware` — assigns/propagates an opaque request id on
 *     EVERY request (honors an inbound `X-Request-Id` from proxies, caps
 *     its length at 128 chars) and echoes it as a response header, so
 *     clients can report bugs against it.
 *   - `sendError` — ONE canonical envelope:
 *       `{ "error": { "code", "message", "details"?, "requestId" } }`
 *     `code` is machine-readable and stable; `message` is human-readable
 *     and may change; `details` carries structured context; `requestId`
 *     lets callers report bugs. Applied to new code and touched files;
 *     legacy `{ error: "<string>" }` sites migrate opportunistically
 *     (the FE reader accepts both shapes — utils/api.ts).
 *   - `checkIfMatch` — optional optimistic-concurrency validation for
 *     state-changing PUTs (`If-Match: "<updatedAt>"`, "*" wildcard).
 *
 * Migration policy (documented in docs/API.md §"Evolution & versioning"):
 * new endpoints and touched handlers MUST use `sendError`; the remaining
 * legacy sites flip as they are touched. `code` values are lowercase
 * snake_case, stable, and documented in docs/API.md §"Error codes".
 */

import type { NextFunction, Request, RequestHandler, Response } from "express";
import { randomUUID } from "node:crypto";
import { logger } from "./logger";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express type augmentation idiom
  namespace Express {
    interface Request {
      /** Correlation id for this request (echoed as `X-Request-Id`). */
      requestId: string;
    }
  }
}

/** Header carrying the correlation id (inbound honored, always echoed). */
const REQUEST_ID_HEADER = "X-Request-Id";

/**
 * Assign a per-request correlation id. Honors an inbound `X-Request-Id`
 * (reverse-proxy correlation) when present and ≤128 chars; otherwise mints
 * a UUID. Always echoes the id back as a response header.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const inbound = req.header("x-request-id");
  const requestId = inbound && inbound.length > 0 && inbound.length <= 128 ? inbound : randomUUID();
  req.requestId = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  next();
}

/**
 * The canonical error envelope. ONE shape everywhere:
 * `{ "error": { "code", "message", "details"?, "requestId" } }`
 *
 * `code` is stable and machine-readable (snake_case, documented in
 * docs/API.md §"Error codes"); `message` is human-readable and may change;
 * `details` is structured context (zod field errors, ids); `requestId` is
 * the correlation id (also echoed as the `X-Request-Id` response header).
 * Never leak stack traces, file paths, or internal queries.
 */
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
  extraFields?: Record<string, unknown>,
): void {
  const requestId = res.req?.requestId ?? null;
  res.status(status).json({
    error: {
      code,
      message,
      ...(details !== undefined && { details }),
      ...(requestId !== null && { requestId }),
    },
    ...(extraFields ?? {}),
  });
}

/**
 * The catch-all 500: logs the real error server-side (with requestId) and
 * returns the generic machine-readable envelope — never the raw internal
 * `err.message` (Prisma/Node internals stay out of client bodies).
 */
export function sendInternalServerError(res: Response, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  const requestId = res.req?.requestId ?? null;
  logger.error("[http] Unhandled error", {
    requestId,
    error: message,
    stack: err instanceof Error ? err.stack : undefined,
  });
  res.status(500).json({
    error: {
      code: "internal_error",
      message: "Internal server error",
      ...(requestId !== null && { requestId }),
    },
  });
}

/** Result of `checkIfMatch`. */
export type IfMatchResult = "absent" | "match" | "stale";

/**
 * Optional optimistic-concurrency check (RFC 9110 §13.1.1 semantics,
 * preconditions on current state). Compares the caller's `If-Match` header
 * against the row's current validator (the `updatedAt` ISO string).
 *
 * - absent header  → "absent" (the check is OPT-IN — non-breaking)
 * - `*`            → "match" (resource exists)
 * - quoted value   → quotes stripped ("\""…\"") before comparison
 * - anything else  → "stale" (the route answers 409 with the current state)
 *
 * The value to send is the row's `updatedAt` ISO string, which every
 * serialized row already carries to clients.
 */
export function checkIfMatch(
  headerValue: string | undefined,
  currentUpdatedAt: Date | string,
): IfMatchResult {
  if (headerValue === undefined || headerValue.trim() === "") return "absent";
  const provided = headerValue
    .trim()
    .replace(/^W\//, "")
    .replace(/^"/, "")
    .replace(/"$/, "");
  if (provided === "*") return "match";
  const current =
    currentUpdatedAt instanceof Date ? currentUpdatedAt.toISOString() : currentUpdatedAt;
  return provided === current ? "match" : "stale";
}

/**
 * Encode/decode the opaque keyset cursor: `v1|<ISO timestamp>|<id>`,
 * base64url-encoded. The `v1` prefix lets the cursor format evolve without
 * silently reinterpreting old cursors (unknown prefix → 400, never a guess).
 */
export function encodeCursor(timestamp: Date | string, id: string): string {
  const iso = timestamp instanceof Date ? timestamp.toISOString() : timestamp;
  return Buffer.from(`v1|${iso}|${id}`, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): { timestamp: string; id: string } | null {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const sep1 = raw.indexOf("|");
    const sep2 = raw.indexOf("|", sep1 + 1);
    if (sep1 < 0 || sep2 < 0) return null;
    const version = raw.slice(0, sep1);
    const timestamp = raw.slice(sep1 + 1, sep2);
    const id = raw.slice(sep2 + 1);
    if (version !== "v1" || !timestamp || !id) return null;
    if (Number.isNaN(Date.parse(timestamp))) return null;
    return { timestamp, id };
  } catch {
    return null;
  }
}

/**
 * Build the keyset predicate for (timestamp DESC, id DESC) ordering: rows
 * strictly AFTER the cursor in sort order. Merge under `AND` with the
 * route's base where (which may itself carry `OR` arms).
 */
export function keysetWhere(
  column: "createdAt" | "updatedAt",
  decoded: { timestamp: string; id: string },
): Record<string, unknown> {
  const ts = new Date(decoded.timestamp);
  return {
    OR: [{ [column]: { lt: ts } }, { AND: [{ [column]: ts }, { id: { lt: decoded.id } }] }],
  };
}

/** Re-export the RequestHandler type so routes can type the middleware. */
export type {  Request, Response };
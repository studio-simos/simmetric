// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-15) — explicit request validation for service
 * boundaries.
 *
 * A service that validates with `.parse` throws a bare ZodError, which the
 * global error handler serves as a 500 with a stack in the logs. `parseBody`
 * throws `RequestValidationError` instead, whose `details` the route maps to a
 * 400 `{ error, details }`. The global handler is deliberately unchanged.
 */
import type { z } from "zod";

export type RequestValidationDetails = Record<string, string[] | undefined>;

export class RequestValidationError extends Error {
  readonly details: RequestValidationDetails;

  constructor(details: RequestValidationDetails) {
    super("Invalid request body");
    this.name = "RequestValidationError";
    this.details = details;
  }
}

/**
 * Validate `input` against `schema`; throw `RequestValidationError` with the
 * flattened field errors when it fails. The caller owns the HTTP mapping.
 */
export function parseBody<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new RequestValidationError(parsed.error.flatten().fieldErrors);
  }
  return parsed.data;
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * HTML snippet contracts (Phase 252 — S-251-14).
 *
 * Moved verbatim from `routes/htmlSnippets.ts`: a local copy can validate a
 * different set from the shared contract. Constraints are unchanged (name
 * 1-100, html up to 20000; update accepts partial fields).
 */
import { z } from "zod";

export const htmlSnippetCreateSchema = z.object({
  name: z.string().min(1).max(100),
  html: z.string().max(20000),
});

export const htmlSnippetUpdateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  html: z.string().max(20000).optional(),
});

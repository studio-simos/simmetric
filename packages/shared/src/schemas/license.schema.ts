// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

/** Shape of the JWT payload inside a license token */
export const licensePayloadSchema = z.object({
  tier: z.enum(["community", "enterprise"]),
  iss: z.string().min(1), // issuer (e.g. "simmetric-chat")
  sub: z.string().min(1), // licensee (org name or domain)
  iat: z.number(), // issued at
  exp: z.number(), // expiry (unix epoch)
  features: z.record(z.string(), z.union([z.boolean(), z.number()])).optional(),
  // Phase 202 (PLGM-03, D-07): additive optional plugin claim — the package
  // name a per-plugin license is bound to. Old instance JWTs (no plugin
  // claim) parse unchanged.
  plugin: z.string().min(1).optional(),
});

export type LicensePayload = z.infer<typeof licensePayloadSchema>;

/**
 * Phase 221 (INSTLIC-01) — paste-instance-license request body.
 *
 * The dedicate admin route PUT /api/license/instance consumes this body: the
 * raw vendor-issued RS256 license JWT. Bearer-secret discipline (the
 * plugin-license paste idiom, PluginPage A-5/A-6): the value is verified
 * BEFORE persisting, stored only as AES-256-GCM ciphertext (write-seam
 * encryption), and NEVER echoed back in any response — the only persisted
 * license state surfacing is metadata (tier/licensee/expiresAt).
 *
 * 16 KiB ceiling: RS256 license JWTs are ~0.6-1.8 KiB — the bound is a
 * defensive input-size cap, not a real size class.
 */
export const setInstanceLicenseSchema = z.object({
  licenseKey: z.string().trim().min(1).max(16384),
});

type SetInstanceLicenseInput = z.infer<typeof setInstanceLicenseSchema>;
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** A provider key as the server discloses it: masked, never in plaintext. */
export interface ProviderKey {
  providerId: string;
  maskedKey: string | null;
  updatedAt: string | null;
}

export interface ProviderKeySave {
  providerId: string;
  maskedKey: string | null;
}

/**
 * The outcome of the verification probe. `reason` is the server's own token
 * (`"auth"` when no key is stored); it is echoed, never translated here.
 */
export interface ProviderKeyVerification {
  verified: boolean;
  reason: string | null;
}

/** Mirrors `userProviderKeySchema` in the reference server: `min(8).max(512)`. */
export const API_KEY_MIN = 8;
export const API_KEY_MAX = 512;

export type ApiKeyProblem = "empty" | "tooShort" | "tooLong";

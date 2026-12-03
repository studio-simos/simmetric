// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * One key as `GET /api-keys` reports it. `prefix` is the only part of the key
 * that survives creation — without it two keys with the same name would be
 * indistinguishable and the wrong one would be revoked.
 */
export interface ApiKeyInfo {
  id: string;
  name: string;
  prefix: string;
  createdAt: string | null;
  lastUsed: string | null;
  expiresAt: string | null;
}

export interface CreateApiKeyInput {
  name: string;
  /** Absent means the key never expires. */
  expiresInDays?: number;
}

/**
 * The `201` answer. `key` is the plain key and exists only here: the database
 * holds its hash, so it cannot be read back.
 */
export interface CreatedApiKey {
  id: string;
  name: string;
  key: string;
  expiresAt: string | null;
}

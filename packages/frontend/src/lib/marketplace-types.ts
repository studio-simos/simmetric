// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The MCP marketplace catalog (`/mcp-marketplace`).
 *
 * Any signed-in user may browse it; every write (install, uninstall, create,
 * delete) is admin-only on the server. `isInstalled` is per workspace: the
 * endpoint answers it only for the `workspaceId` it was asked about, so the
 * page must pass the active one and say so in the UI.
 */

import type {
  McpAvailabilityStatus,
  McpCategoryId,
} from "@simmetric-chat/shared/constants/mcpCategories";

export const MARKETPLACE_TRANSPORTS = ["sse", "streamable-http"] as const;
export type MarketplaceTransport = (typeof MARKETPLACE_TRANSPORTS)[number];

export const VERIFICATION_TIERS = ["official", "verified_community", "unverified"] as const;
export type VerificationTier = (typeof VERIFICATION_TIERS)[number];

const HEALTH_STATUSES = ["unknown", "healthy", "stale", "down"] as const;
type HealthStatus = (typeof HEALTH_STATUSES)[number];

/** Phase 293 (MCP-03/MCP-04, D-15/D-16): honest availability state of an entry. */
export type AvailabilityStatus = McpAvailabilityStatus;

export interface MarketplaceEntry {
  id: string;
  name: string;
  url: string;
  transportType: string;
  description: string | null;
  /** Canonical category id — never null; non-canonical/legacy raw values map to "other". */
  categoryId: McpCategoryId;
  /** Trimmed non-empty raw category value from the server, or null (never rewritten server-side). */
  categoryRaw: string | null;
  version: string | null;
  author: string | null;
  authType: string;
  oauthProvider: string | null;
  /** quick 261117-stu: non-secret injection shape for a static entry. */
  authHeaderName: string;
  authValuePrefix: string;
  verificationTier: string;
  healthStatus: string;
  lastHealthError: string | null;
  /** Honest availability state; an unreadable/unknown value fails closed to "unavailable". */
  availabilityStatus: AvailabilityStatus;
  /** Stored English explanation of a non-available state (data, not localized copy). */
  availabilityNote: string | null;
  isInstalled: boolean;
}

export interface CreateMarketplaceEntryInput {
  name: string;
  url: string;
  transportType: MarketplaceTransport;
  description: string;
  category: string;
  version: string;
  author: string;
  verificationTier: VerificationTier;
}

interface InstallMarketplaceInput {
  entryId: string;
  workspaceId: string;
  /** Optional rename of the connection created by the install. */
  name?: string;
  /** quick 261117-stu: required by a static entry, omitted otherwise. */
  credential?: string;
}

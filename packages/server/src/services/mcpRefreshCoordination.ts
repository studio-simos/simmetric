// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Cross-replica coordination for OAuth token refresh (scaling step 5).
 *
 * Both refreshers — the reactive 401 arm in `agent/mcpClient.ts` and the
 * pg-boss cron in `services/mcpOAuthRefreshJob.ts` — already serialize per
 * connection INSIDE one process (`withConnectionLock`, the CR-02 fix). Across
 * replicas they did not: two replicas could present the SAME refresh token, and
 * a provider that rotates refresh tokens (Microsoft) then invalidates the
 * loser's freshly stored blob, breaking the connection until someone
 * re-authorizes.
 *
 * This module supplies the three pieces the cross-replica half needs:
 *   - a lease, FAIL-CLOSED on contention: two concurrent refreshes do not
 *     merely duplicate work, they destroy the credential, so a peer holding the
 *     lock means "let it finish", not "run anyway";
 *   - a re-read of the row INSIDE the lease — credentials AND provider identity.
 *     Pairing a blob read now with an `oauthProvider` captured at connect time
 *     would send this connection's refresh token to whichever token endpoint
 *     the OLD provider has, i.e. disclose a credential to a third party;
 *   - freshness from the row's persisted `tokenExpiresAt`, never from a
 *     hardcoded lifetime. A peer's token that cannot be proven valid is
 *     refreshed rather than reused.
 *
 * Why there is no owner election here: the connection map in `mcpClient` must
 * stay per-replica (each replica needs its own live client to call tools). The
 * duplication is by design; the rotating token was the only genuinely shared
 * state.
 */

import prisma from "../utils/prisma";
import { DistributedLockBusyError, withExclusiveLock } from "./distributedLock";

/**
 * One refresh at a time per connection. The TTL only bounds recovery after a
 * crash: redlock extends the lease while the provider round trip runs.
 */
const MCP_REFRESH_LOCK_TTL_MS = 20_000;
const MCP_REFRESH_LOCK_WAIT_MS = 10_000;

/** A token closer than this to its stored expiry is not worth reusing. */
const FRESHNESS_MARGIN_MS = 120_000;

/** Everything the refreshers must read from the row under the lease. */
export interface StoredMcpCredentials {
  credentialsEncrypted: string | null;
  tokenExpiresAt: Date | null;
  oauthProvider: string | null;
  oauthScopes: string | null;
  /** Persisted OAuth status (e.g. "pending" during a re-authorization flow). */
  oauthStatus: string | null;
  /** Phase 293 (MCP-01, D-03/Pitfall 7): per-connection OAuth client
   * credentials re-read INSIDE the lease so a refresh never pairs a stored
   * grant with a client identity that changed after the cycle read the row. */
  oauthClientId: string | null;
  oauthClientSecretEncrypted: string | null;
}

/**
 * Serializes one connection's refresh across replicas, failing CLOSED when a
 * peer holds it and when Redis is configured but no lease is available: the
 * caller gets `DistributedLockBusyError` / `LockUnavailableError` and must skip
 * (D-03). Without Redis (`REDIS_URL` unset) the deployment is single-instance
 * and the lock degrades to the local run — the in-process mutex still holds.
 */
export async function withMcpRefreshLock<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
  // lock-posture: fail-closed/fail — pinned by lockPostureInventory.test.ts (D-11); do not edit without the pin
  return withExclusiveLock(
    `mcp:refresh:${connectionId}`,
    MCP_REFRESH_LOCK_TTL_MS,
    fn,
    MCP_REFRESH_LOCK_WAIT_MS,
    { posture: "fail-closed", onUnavailable: "fail" },
  );
}

/** True when the thrown error is the fail-closed contention signal. */
export function isRefreshBusy(err: unknown): boolean {
  return err instanceof DistributedLockBusyError;
}

/**
 * The row as it stands RIGHT NOW — call it INSIDE the lock, never before.
 * Returns null when the row is unreadable in this context (the tenant extension
 * scopes `findUnique`, and the cron runs outside a request); the caller then
 * falls back to what it already has, which is the pre-coordination behaviour.
 */
export async function readStoredCredentials(
  connectionId: string,
): Promise<StoredMcpCredentials | null> {
  const row = await prisma.mCPConnection.findUnique({
    where: { id: connectionId },
    select: {
      credentialsEncrypted: true,
      tokenExpiresAt: true,
      oauthProvider: true,
      oauthScopes: true,
      oauthStatus: true,
      oauthClientId: true,
      oauthClientSecretEncrypted: true,
    },
  });
  if (!row) return null;
  return {
    credentialsEncrypted: row.credentialsEncrypted ?? null,
    tokenExpiresAt: row.tokenExpiresAt ?? null,
    oauthProvider: row.oauthProvider ?? null,
    oauthScopes: row.oauthScopes ?? null,
    oauthStatus: row.oauthStatus ?? null,
    oauthClientId: row.oauthClientId ?? null,
    oauthClientSecretEncrypted: row.oauthClientSecretEncrypted ?? null,
  };
}

/**
 * Whether the stored access token can be reused. The basis is the row's
 * `tokenExpiresAt` — the value both refreshers persist — never a hardcoded
 * provider lifetime. An unknown expiry is NOT fresh: the caller then refreshes,
 * which is the safe direction.
 */
export function isAccessTokenFresh(tokenExpiresAt: Date | string | null): boolean {
  if (tokenExpiresAt === null) return false;
  const expiry =
    tokenExpiresAt instanceof Date ? tokenExpiresAt.getTime() : Date.parse(tokenExpiresAt);
  if (Number.isNaN(expiry)) return false;
  return expiry - FRESHNESS_MARGIN_MS > Date.now();
}

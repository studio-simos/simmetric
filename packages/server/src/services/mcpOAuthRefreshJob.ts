// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MCP OAuth Refresh Job (Phase 195, MCPO-01 D-12/D-13) — proactive pg-boss
 * cron that refreshes expiring OAuth tokens every 5 minutes.
 *
 * Copied from the mcpReaperJob.ts idiom (Phase 165): createQueue → schedule →
 * boss.work, getBoss() === null → warn + early return (NO fallback timer —
 * D-12, same D-02 posture as the reaper: connections still work, refresh
 * just doesn't preempt, and the reactive 401 arm covers it).
 *
 * Concurrency (D-12): every per-connection refresh is wrapped in the
 * EXISTING withConnectionLock mutex — concurrent refreshes of the same
 * connection serialize; no new lock primitive.
 *
 * Phase 185 D-09 doctrine (Pitfall 8): jobs run OUTSIDE the request ALS —
 * org is resolved FROM THE ROW (never the ambient tenant-context read);
 * ambient reads in jobs are bugs. Disposition: PLATFORM-LEVEL CROSS-ORG BY
 * DESIGN — runOAuthRefreshCycle selects rows by COLUMN PREDICATES ONLY
 * (authType="oauth", tokenExpiresAt window) across all orgs (token expiry
 * prevention is platform-wide) and writes by PK. MCPConnection rows carry
 * organizationId but no operation here is org-scoped.
 *
 * Failure semantics (D-13): a failed refresh flips oauthStatus="error" +
 * oauthError immediately — NO strike counter; the stale token keeps the tool
 * path alive until it 401s (reactive arm); the cron retries next cycle
 * (self-healing). Per-connection try/catch: one bad row never aborts the
 * cycle.
 */

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getBoss, createQueue, schedule } from "./jobQueue";
import { connectMCPServer, withConnectionLock } from "../agent/mcpClient";
import { resolveProvider, hasClientConfigured, resolveMcpClientCredentials, resolveScopes } from "./oauthProviderRegistry";
import { decryptTokenBlob, encryptTokenBlob, refreshAccessToken } from "./oauthTokenLifecycle";
import {
  isAccessTokenFresh,
  isRefreshBusy,
  readStoredCredentials,
  withMcpRefreshLock,
} from "./mcpRefreshCoordination";
import { OAUTH_EXPIRING_WINDOW_MS } from "./mcpOauthStatus";
import { logMcpEvent } from "./mcpLastErrorService";
import { sanitizeMcpFailure, sanitizeUrlForLog } from "./mcpErrorClassifier";

// Phase 195 (D-12): queue name (hyphen legal per the jobQueue charset regex
// /^[a-zA-Z0-9_.\-/]+$/ — NEVER colons, Pitfall 7); cron expression is the
// 5-minute cadence from D-12.
const QUEUE_NAME = "mcp-oauth-refresh";
const CRON_EXPRESSION = "*/5 * * * *";
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;
const MAX_TOKEN_LIFETIME_SECONDS = 365 * 24 * 60 * 60;

/**
 * WR-05: derive tokenExpiresAt from the provider-issued `expires_in` (with a
 * 1h fallback and sane bounds for missing/malformed/absurd values).
 */
function tokenExpiresAtFromBlob(blob: { obtainedAt: string; expires_in?: number }): Date {
  const obtainedAtMs = Date.parse(blob.obtainedAt);
  const baseMs = Number.isFinite(obtainedAtMs) ? obtainedAtMs : Date.now();
  const raw = blob.expires_in;
  const expiresInSeconds =
    typeof raw === "number" && Number.isFinite(raw) && raw > 0
      ? Math.max(1, Math.min(Math.floor(raw), MAX_TOKEN_LIFETIME_SECONDS))
      : DEFAULT_TOKEN_LIFETIME_SECONDS;
  return new Date(baseMs + expiresInSeconds * 1000);
}

/**
 * What one refresh attempt achieved. `already-fresh` is the cross-replica race
 * the caller cannot see: a peer replica refreshed this connection while we
 * waited, so there is nothing to do and nothing to report as a failure.
 */
type RefreshOutcome = "refreshed" | "handled-elsewhere" | "failed";

/**
 * Refresh ONE connection's token (the withConnectionLock body). Per the
 * reaper's per-connection contract, this NEVER throws — every failure path
 * either returns silently (row flipped to error) or logs.
 *
 * Scaling step 5: the in-process mutex the caller holds does not span replicas,
 * and a rotating refresh token makes a duplicate refresh destructive — one
 * replica's freshly stored blob is invalidated by the other's write. The lease
 * serializes the refresh across replicas and the blob is re-read inside it.
 */
async function refreshConnection(row: {
  id: string;
  oauthProvider: string | null;
  oauthScopes: string | null;
  credentialsEncrypted: string | null;
  oauthClientId?: string | null;
  oauthClientSecretEncrypted?: string | null;
  url?: string | null;
}): Promise<RefreshOutcome> {
  try {
    return await withMcpRefreshLock(row.id, () => refreshConnectionLocked(row));
  } catch (err: unknown) {
    if (isRefreshBusy(err)) {
      // Fail CLOSED on contention: a peer is refreshing this connection, and a
      // second refresh would burn the rotating credential rather than merely
      // duplicate work.
      logger.info("[mcp-oauth-refresh] refresh already in flight on another replica — skipping", {
        connectionId: row.id,
      });
      return "handled-elsewhere";
    }
    throw err;
  }
}

async function refreshConnectionLocked(row: {
  id: string;
  oauthProvider: string | null;
  oauthScopes: string | null;
  credentialsEncrypted: string | null;
  oauthClientId?: string | null;
  oauthClientSecretEncrypted?: string | null;
  url?: string | null;
}): Promise<RefreshOutcome> {
  // The row as it stands NOW; the one handed to this cycle was read before the
  // lease was taken.
  const stored = await readStoredCredentials(row.id);

  // A re-authorization flow owns the row while oauthStatus is "pending"
  // (oauth/start leaves the old blob/expiry in place). Refreshing or marking
  // error here would flip the row out of pending and make the callback fail
  // closed as a replay.
  if (stored?.oauthStatus === "pending") {
    logger.info("[mcp-oauth-refresh] re-authorization pending — skipping refresh", {
      connectionId: row.id,
    });
    return "handled-elsewhere";
  }

  // A provider change since the cycle read the row means it was re-authorized
  // elsewhere: refreshing the stored blob with THIS provider's client would
  // post one provider's refresh token to another provider's token endpoint.
  if (stored !== null && stored.oauthProvider !== row.oauthProvider) {
    logger.warn("[mcp-oauth-refresh] connection provider changed — skipping refresh", {
      connectionId: row.id,
    });
    return "handled-elsewhere";
  }

  // Phase 293 (MCP-01, D-03/Pitfall 7): a per-connection OAuth client
  // credential change since the cycle read the row means the stored grant no
  // longer belongs to this client identity. Refresh only with the credential
  // pair the grant was issued for — abort instead of pairing a stale/foreign
  // client with the stored refresh token.
  if (
    stored !== null &&
    (stored.oauthClientId !== (row.oauthClientId ?? null) ||
      stored.oauthClientSecretEncrypted !== (row.oauthClientSecretEncrypted ?? null))
  ) {
    logger.warn("[mcp-oauth-refresh] connection client credentials changed — skipping refresh", {
      connectionId: row.id,
    });
    return "handled-elsewhere";
  }

  const storedBlob = stored?.credentialsEncrypted ?? null;
  if (storedBlob !== null && storedBlob !== row.credentialsEncrypted) {
    const peer = decryptTokenBlob(storedBlob);
    if (peer.ok && peer.blob.accessToken && isAccessTokenFresh(stored?.tokenExpiresAt ?? null)) {
      logger.info("[mcp-oauth-refresh] token already refreshed by another replica — skipping", {
        connectionId: row.id,
      });
      return "handled-elsewhere";
    }
  }
  const credentialsEncrypted = storedBlob ?? row.credentialsEncrypted;
  const providerId = row.oauthProvider ?? "";

  // Every status write below is a compare-and-set on the blob this attempt
  // read: a peer that stored a fresher blob meanwhile must not be marked
  // errored, or overwritten, by a stale racer.
  // Phase 290 (DIAG-02, D-08/D-09): a refresh failure also writes the
  // classified, sanitized lastError fields under the SAME where CAS.
  const markError = (oauthError: string) => {
    const { lastError } = sanitizeMcpFailure(oauthError, {
      code: "oauth_refresh_failed",
      url: row.url ?? null,
    });
    return prisma.mCPConnection.updateMany({
      where: { id: row.id, credentialsEncrypted, oauthStatus: { not: "pending" } },
      data: {
        oauthStatus: "error",
        oauthError,
        lastError,
        lastErrorCode: "oauth_refresh_failed",
        lastErrorAt: new Date(),
      },
    });
  };

  // Provider def + client must exist (D-06 gate).
  const def = providerId ? resolveProvider(providerId) : null;
  // Phase 270 (D-09): non-refreshable providers (Slack) have no refresh arm —
  // skip silently instead of marking the row error (a legacy expiring row for
  // such a provider is left untouched).
  if (def && def.refreshable === false) {
    logger.info("[mcp-oauth-refresh] non-refreshable provider skipped", {
      connectionId: row.id,
      provider: providerId,
    });
    return "handled-elsewhere";
  }
  if (!def || !hasClientConfigured(providerId, stored ?? undefined)) {
    await markError("provider client not configured");
    return "failed";
  }

  // Decrypt the existing blob — refresh needs the refreshToken.
  if (!credentialsEncrypted) {
    await markError("no stored OAuth credentials — re-authorize required");
    return "failed";
  }
  const decoded = decryptTokenBlob(credentialsEncrypted);
  if (!decoded.ok || !decoded.blob.refreshToken) {
    await markError("no refresh token available — re-authorize the connection");
    return "failed";
  }

  // Phase 293 (MCP-01, D-03): the single row→env resolver — the row override
  // wins over provider env; a partial row pair yields source null (never mixes
  // identities). Pass only the stored (inside-the-lease) row.
  const resolvedCredentials = resolveMcpClientCredentials(providerId, stored ?? undefined);
  if (resolvedCredentials.source === null) {
    await markError("provider client not configured");
    return "failed";
  }
  const { clientId, clientSecret } = resolvedCredentials;

  // WR-04: prefer the inside-the-lease re-read (same source as mcpClient);
  // fall back to the cycle-read row when the lease row was unreadable.
  const storedScopes = stored !== null ? stored.oauthScopes : (row.oauthScopes ?? null);
  const result = await refreshAccessToken(def, {
    refreshToken: decoded.blob.refreshToken,
    clientId,
    clientSecret,
    // The row's stored scopes only — never an amplifiable input (T-195-02).
    scopes: resolveScopes(def, storedScopes ?? undefined),
  });

  if (!result.ok) {
    // D-13: immediate surfacing — oauthStatus=error + oauthError. NO strike
    // counter; the stale token keeps the tool path alive until it 401s.
    // Log provider + status only (T-195-05 — never token material).
    await markError(result.errorDescription);
    // Phase 290 (D-09): metadata-only failure log — never the provider message.
    logMcpEvent(
      "mcp.refresh",
      {
        connectionId: row.id,
        provider: providerId,
        phase: "refresh",
        hostPath: sanitizeUrlForLog(row.url ?? null),
        code: "oauth_refresh_failed",
        category: "oauth",
      },
      "warn",
    );
    return "failed";
  }

  // Re-encrypt the CURRENT-key blob (rotation chain rides decrypt — spec
  // §9-5); tokenExpiresAt advanced from the provider expires_in (1h fallback).
  const tokenExpiresAt = tokenExpiresAtFromBlob(result.blob);
  const written = await prisma.mCPConnection.updateMany({
    where: { id: row.id, credentialsEncrypted, oauthStatus: { not: "pending" } },
    data: {
      credentialsEncrypted: encryptTokenBlob(result.blob),
      tokenExpiresAt,
      oauthStatus: "authorized",
      oauthError: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorAt: null,
    },
  });

  if (written.count === 0) {
    // Only reachable when the lease could not be taken (Redis unreachable) and
    // a peer wrote first. Do not kick a reconnect for a token we did not store.
    logger.warn("[mcp-oauth-refresh] a peer stored a newer credential blob — not overwriting", {
      connectionId: row.id,
    });
    return "handled-elsewhere";
  }

  // Fire-and-forget reconnect kick (reaper precedent :160-178 — the fresh
  // token reaches the transport without blocking the cycle; a failing
  // external MCP server never breaks the cycle).
  connectMCPServer(row.id).catch((err: unknown) => {
    logger.warn("[mcp-oauth-refresh] reconnect kick failed", {
      connectionId: row.id,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  return "refreshed";
}

/**
 * D-12: Run one refresh cycle — testable unit. Selects oauth connections
 * whose tokenExpiresAt falls inside the 5-minute window by COLUMN PREDICATES
 * ONLY (no ambient tenant context — org-from-the-ROW, Pitfall 8), wraps each
 * refresh in withConnectionLock (the EXISTING per-connection mutex —
 * concurrent refreshes of the same connection serialize; this is the
 * concurrency-edge guarantee, no new lock primitive), and isolates failures
 * per-connection (one bad row never aborts the cycle).
 */
export async function runOAuthRefreshCycle(): Promise<{ candidates: number; refreshed: number; failed: number }> {
  // PLATFORM-LEVEL CROSS-ORG BY DESIGN (mcpReaperJob doctrine, :39-48):
  // token-expiry prevention is platform-wide; the cycle iterates ALL orgs'
  // expiring oauth connections by column predicates and writes by PK, outside
  // the request ALS.
  const expiring = await prisma.mCPConnection.findMany({
    where: {
      authType: "oauth",
      enabled: true,
      // A pending row is mid-re-authorization; the callback owns it until the
      // user completes or the flow expires.
      oauthStatus: { not: "pending" },
      tokenExpiresAt: { lt: new Date(Date.now() + OAUTH_EXPIRING_WINDOW_MS) },
    },
  });

  let refreshed = 0;
  let failed = 0;

  for (const row of expiring) {
    try {
      // D-12: withConnectionLock serializes concurrent refreshes of the same
      // connection (the reactive 401 arm and this cron contend on the same
      // mutex — no double-refresh race).
      const outcome = await withConnectionLock(row.id, () => refreshConnection(row));
      if (outcome === "refreshed") refreshed += 1;
      else if (outcome === "failed") failed += 1;
      // "handled-elsewhere": a peer replica already refreshed, is refreshing
      // right now, or changed the row under us — neither a refresh of ours nor
      // a failure.
    } catch (err: unknown) {
      // Per-connection isolation: one bad row never aborts the cycle.
      failed += 1;
      const { classification } = sanitizeMcpFailure(err, { url: row.url ?? null, phase: "refresh" });
      logger.warn("[mcp-oauth-refresh] connection refresh threw", {
        connectionId: row.id,
        code: classification.code,
        category: classification.category,
      });
    }
  }

  return { candidates: expiring.length, refreshed, failed };
}

/**
 * D-12: Register the OAuth refresh cron as a pg-boss job — copied from the
 * mcpReaperJob.ts scheduler idiom (createQueue → schedule → boss.work).
 *
 * - getBoss() === null → warn + return, NO fallback timer (D-12/D-02
 *   posture — pg-boss unavailable means the proactive refresh is offline;
   * the reactive 401 arm still covers token expiry).
 * - Pitfall 1: createQueue MUST precede schedule (FK-by-name).
 * - Pitfall 2: the boss.work handler receives a Job[] array — for...of.
 * - Pitfall 3: cycle errors are caught and logged — NEVER re-thrown
 *   (pg-boss retry-storm guard).
 */
export async function initMCPOAuthRefreshScheduler(): Promise<void> {
  const boss = getBoss();
  if (!boss) {
    // D-12: pg-boss unavailable — scheduler offline. No fallback timer.
    logger.warn("[mcp-oauth-refresh] pg-boss unavailable — scheduler offline (D-12)");
    return;
  }

  await createQueue(QUEUE_NAME);
  // Idempotent upsert (pg-boss ON CONFLICT DO UPDATE) — safe on every boot.
  await schedule(QUEUE_NAME, CRON_EXPRESSION);

  await boss.work(QUEUE_NAME, async (jobs) => {
    for (const _job of jobs) {
      try {
        const summary = await runOAuthRefreshCycle();
        if (summary.candidates > 0) {
          logger.info(
            `[mcp-oauth-refresh] Cycle complete: ${summary.candidates} candidate(s), ${summary.refreshed} refreshed, ${summary.failed} failed`,
          );
        }
      } catch (err: unknown) {
        // Log + resolve (success) — do NOT re-throw. Re-throwing would make
        // pg-boss retry the job and could cause a retry storm.
        const { classification } = sanitizeMcpFailure(err, { phase: "refresh" });
        logger.error("[mcp-oauth-refresh] cycle failed", {
          code: classification.code,
          category: classification.category,
        });
      }
    }
  });

  logger.info(`[mcp-oauth-refresh] scheduler registered (pg-boss cron: ${CRON_EXPRESSION})`);
}
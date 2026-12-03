// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Scaling steps 3 and 4 — ONE connector can only be driven by ONE replica.
// Two subsystems need that guarantee for different reasons:
//   poll  — the Telegram long-poll (connectorPoller): duplicates fight over the
//           offset cursor and the platform sees two getUpdates callers;
//   gateway — the Discord gateway client (discordGateway): a second IDENTIFY
//           doubles the bot's event stream, so every DM would be answered twice.
//
// The primitive is a renew-or-take lease per (scope, connector):
//
//   GET key == our instance ? PEXPIRE key ttl
//                            : SET key instance NX PX ttl
//
// fused in one Lua round trip, because a plain `SET NX` cannot renew while the
// key exists — not even for its owner — and a plain `SET EX` would steal a live
// lease from a healthy peer. The caller renews on its own cadence; the TTL is
// what bounds failover after a replica dies, so it must comfortably exceed that
// cadence.
//
// Without REDIS_URL there is one replica by definition: `getRedis()` is null,
// the election is a no-op, and both subsystems behave exactly as they did
// before it existed. A Redis ERROR also answers "yes, you own it" — polling or
// gateway-ing in duplicate beats going silent.

import { logger } from "../../utils/logger";
import { getInstanceId } from "../../utils/instanceId";
import { getRedis } from "../redisService";

/** The two consumers; the scope keeps their keys (and failures) separate. */
export type ConnectorLeaseScope = "poll" | "gateway";

/** Returns 1 when the caller owns the lease (freshly taken or extended). */
const LEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
if redis.call("set", KEYS[1], ARGV[1], "NX", "PX", ARGV[2]) then
  return 1
end
return 0
`;

function leaseKey(scope: ConnectorLeaseScope, connectorId: string): string {
  return `${scope}:connector:${connectorId}`;
}

/**
 * Take the lease when it is free, extend it when it is already ours. `false`
 * means another replica owns this connector and this one must stand down.
 */
export async function acquireConnectorLease(
  scope: ConnectorLeaseScope,
  connectorId: string,
  ttlMs: number,
): Promise<boolean> {
  const redis = getRedis();
  if (!redis) return true;

  try {
    const result = await redis.eval(
      LEASE_SCRIPT,
      1,
      leaseKey(scope, connectorId),
      getInstanceId(),
      String(ttlMs),
    );
    return Number(result) === 1;
  } catch (err: unknown) {
    logger.warn("[connectors] connector lease unavailable — running locally", {
      scope,
      connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

/**
 * Ownership check WITHOUT renewal, for a consumer that just finished a long
 * operation and must not act on its result if a peer took over meanwhile.
 */
export async function stillOwnsConnectorLease(
  scope: ConnectorLeaseScope,
  connectorId: string,
): Promise<boolean> {
  const redis = getRedis();
  if (!redis) return true;

  try {
    return (await redis.get(leaseKey(scope, connectorId))) === getInstanceId();
  } catch {
    // Cannot tell: assume ownership and keep the pre-election behaviour.
    return true;
  }
}

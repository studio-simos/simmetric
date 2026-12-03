// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 247 (D-04/D-05) — the explicit community connector init.
//
// NO import side effects: importing this module registers NOTHING. index.ts
// calls initConnectors() in the dev+prod scheduler cluster, right after
// initConnectorPollScheduler(); until then the registry stays empty and every
// platform route keeps failing closed on isPlatformImplemented (the 198-01b
// arms). Adapter modules are pulled with a CALL-TIME require so the index.ts
// import graph never loads them (or `ws`) — the same circular-import-safe
// lazy-require idiom as pluginLoaderCore.ts registerChatConnectorAdapter.
//
// Scope: 247-02 registered Telegram; 247-03 added Slack and WhatsApp; 247-05
// registers Discord and arms the gateway reconciler tick.
//
// D-05: the CRUD routes never call the gateway (no sync-on-mutation). The
// declarative reconciler below converges the client Map to the DB every 10s:
// it connects enabled rows, evicts disabled/tombstoned ones, and reconnects
// only when a stored token changed.

import { logger } from "../../utils/logger";
import { registerAdapter } from "./registry";

/** The EE reconciler cadence (D-05): one tick every 10 seconds. */
const GATEWAY_RECONCILE_INTERVAL_MS = 10_000;

/** The module-level reconcile ticker (armed once; stopConnectors clears it). */
let gatewayTick: ReturnType<typeof setInterval> | null = null;

/**
 * Register the in-tree platform adapters and start the Discord gateway
 * lifecycle (D-04/D-05). Idempotent by construction: registerAdapter
 * overwrites, the initial reconcile is a pure function of DB + Map state,
 * and the 10s interval is armed only on the first call (a second init logs
 * and stacks no timer — the connectorPoller idiom).
 */
export function initConnectors(): void {
  const { TelegramAdapter } = require("./telegram") as typeof import("./telegram");
  const { DiscordAdapter } = require("./discord") as typeof import("./discord");
  const { SlackAdapter } = require("./slack") as typeof import("./slack");
  const { WhatsappAdapter } = require("./whatsapp") as typeof import("./whatsapp");
  registerAdapter("telegram", new TelegramAdapter());
  registerAdapter("discord", new DiscordAdapter());
  registerAdapter("slack", new SlackAdapter());
  registerAdapter("whatsapp", new WhatsappAdapter());

  const { reconcileDiscordGateway } =
    require("./discordGateway") as typeof import("./discordGateway");
  const run = (): void => {
    void reconcileDiscordGateway().catch((err: unknown) => {
      logger.warn("[connectors] discord gateway reconcile failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  };
  // Immediate reconcile at boot, then the periodic tick.
  run();
  if (gatewayTick === null) {
    gatewayTick = setInterval(run, GATEWAY_RECONCILE_INTERVAL_MS);
  } else {
    logger.debug("[connectors] discord gateway reconciler already armed — skipping");
  }
}

/**
 * Stop the connector lifecycle (D-05 graceful shutdown): clear the 10s
 * reconcile tick and close every gateway client (operator close 1000 — never
 * reconnects). Idempotent; shutdownSequence calls it BEFORE
 * prisma.$disconnect() so the teardown still has a live DB.
 */
export function stopConnectors(): void {
  if (gatewayTick !== null) {
    clearInterval(gatewayTick);
    gatewayTick = null;
  }
  const { closeDiscordGateway } =
    require("./discordGateway") as typeof import("./discordGateway");
  closeDiscordGateway();
}

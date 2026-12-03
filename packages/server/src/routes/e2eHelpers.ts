// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * E2E helper routes — dev/test-only, mounted under /api/__tests__ ONLY
 * when NODE_ENV !== "production" (index.ts mount gate). PRODUCTION BOOTS
 * 404 HERE.
 *
 * This router owns the whole E2E surface of the community connector stack:
 * the MCP echo-server lifecycle, the agent-seam stub (the connectorChatService
 * override lives in community code) and the in-process PLATFORM FAKE KIT —
 * fake Bot API / Discord REST + Gateway / Slack Web API / WhatsApp Graph
 * servers, the adapters' module-level base-URL overrides and the Discord
 * gateway injection hook.
 *
 * THREAT POSTURE:
 *  - the fakes bind 127.0.0.1 ONLY (loopback) — no real network egress is
 *    possible from or through them;
 *  - tokens are compared ONLY to recognize the platform path shapes —
 *    never persisted/validated. The bot token is stripped from the request
 *    URL before it reaches the fake's call log; the Telegram `setWebhook`
 *    payload's `secret_token` IS served verbatim from that log — an accepted,
 *    documented risk (botApiEndpoint.ts module header, WR-06) confined to the
 *    gated dev/test mount described above;
 *  - the router is mounted ONLY when NODE_ENV !== "production" (the
 *    index.ts mount gate, pinned by __tests__/e2eHelpersGate.test.ts).
 *
 * Agent-seam doctrine: the fake-stop routes do NOT clear the
 * connectorChatService agent override — the E2E specs clear it EXPLICITLY
 * via the agnostic /<platform>-fake/agent-stub { reply: null } arm. The
 * slack/whatsapp STOP routes keep their defensive CROSS-clear of each
 * other's base-URL override (both states belong to this router).
 */

import { Router, type Request, type Response } from "express";
import { start, stop } from "../__tests__/helpers/echoMcpServer";
import { setConnectorChatTurnOverride } from "../services/connectors/connectorChatService";
import { logger } from "../utils/logger";
import {
  startFakeBotApi,
  stopFakeBotApi,
  enqueueUpdate,
  getFakeBotApiLog,
  isFakeBotApiRunning,
} from "../services/connectors/botApiEndpoint";
import { setTelegramApiBaseOverride } from "../services/connectors/telegram";
import {
  startFakeDiscordApi,
  stopFakeDiscordApi,
  setFakeDiscordApiInvalidTokenMode,
  getFakeDiscordApiLog,
  isFakeDiscordApiRunning,
} from "../services/connectors/discordApiEndpoint";
import {
  startFakeDiscordGateway,
  stopFakeDiscordGateway,
  setFakeDiscordGatewayArmed,
  isFakeDiscordGatewayRunning,
} from "../services/connectors/discordGatewayEndpoint";
import { setDiscordApiBaseOverride } from "../services/connectors/discord";
import {
  injectDiscordConnectorMessage,
  setDiscordGatewayUrlOverride,
  hasGatewayClient,
  reconcileDiscordGateway,
  closeDiscordGateway,
} from "../services/connectors/discordGateway";
import {
  startFakeSlackApi,
  stopFakeSlackApi,
  setFakeSlackApiRatelimitedMode,
  setFakeSlackApiInvalidTokenMode,
  getFakeSlackApiLog,
  isFakeSlackApiRunning,
} from "../services/connectors/slackApiEndpoint";
import {
  startFakeWhatsappApi,
  stopFakeWhatsappApi,
  setFakeWhatsappApiArm131047,
  setFakeWhatsappApiInvalidTokenMode,
  getFakeWhatsappApiLog,
  isFakeWhatsappApiRunning,
} from "../services/connectors/whatsappApiEndpoint";
import { setSlackApiBaseOverride } from "../services/connectors/slack";
import { setWhatsappApiBaseOverride } from "../services/connectors/whatsapp";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

let echoPort: number | null = null;

router.post("/start-echo-server", async (_req: Request, res: Response) => {
  try {
    if (echoPort !== null) {
      res.json({ port: echoPort });
      return;
    }
    echoPort = await start();
    logger.info(`[e2e-helper] Echo MCP server started on port ${echoPort}`);
    res.json({ port: echoPort });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[e2e-helper] Failed to start echo server", { error: message });
    sendInternalServerError(res, err);
  }
});

router.post("/stop-echo-server", async (_req: Request, res: Response) => {
  try {
    await stop();
    echoPort = null;
    logger.info("[e2e-helper] Echo MCP server stopped");
    res.json({ ok: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

/**
 * The agent-seam stub — ONE route factory serving the byte-identical
 * per-platform arms (platform prefix is cosmetic: the override is the same
 * connectorChatService.runConnectorChatTurn seam for every platform).
 *
 * Body: { reply: string } → every turn returns the canned reply;
 * { reply: null } clears the stub (the real orchestrator runs again). This
 * is the E2E full-mock doctrine (mcp-pin-use D-03) applied server-side: the
 * connector pipeline has no browser boundary to route-mock, so the LLM seam
 * is stubbed in-process via a dev-only override point.
 */
function agentStubRoute(req: Request, res: Response): void {
  const reply = (req.body as { reply?: unknown } | undefined)?.reply;
  if (typeof reply === "string" && reply.length > 0) {
    setConnectorChatTurnOverride(async () => reply);
    res.json({ stubbed: true });
    return;
  }
  if (reply === null) {
    setConnectorChatTurnOverride(null);
    res.json({ stubbed: false });
    return;
  }
  res.status(400).json({ error: "Body must be { reply: string } to stub, or { reply: null } to clear" });
}

// ===== 198-04 (OQ-1 option (b)): the in-process fake Bot API =====

router.post("/telegram-fake/start", async (_req: Request, res: Response) => {
  try {
    const { port } = await startFakeBotApi();
    // Runtime override: the telegram adapter's botApi consults this BEFORE
    // the env TELEGRAM_API_URL (OQ-1 option (b) override point). Trailing
    // slash stripped — the adapter composes `${base}/bot<token>/<method>`.
    setTelegramApiBaseOverride(`http://127.0.0.1:${port}`);
    logger.info(
      `[e2e-helper] Fake Telegram Bot API started on 127.0.0.1:${port} — TELEGRAM_API_URL override set`
    );
    res.json({ port });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[e2e-helper] Failed to start fake Bot API", { error: message });
    sendInternalServerError(res, err);
  }
});

router.post("/telegram-fake/stop", async (_req: Request, res: Response) => {
  try {
    await stopFakeBotApi();
    // Module-level reset: the override must NOT survive into other tests
    // (clears to env-driven production semantics). The agent-seam stub is
    // NOT cleared here — the specs clear it explicitly via agent-stub.
    setTelegramApiBaseOverride(null);
    logger.info("[e2e-helper] Fake Telegram Bot API stopped — base-URL override cleared");
    res.json({ ok: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

router.post("/telegram-fake/agent-stub", agentStubRoute);

router.post("/telegram-fake/enqueue", (req: Request, res: Response) => {
  const update = req.body as Record<string, unknown> | undefined;
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    res.status(400).json({ error: "Request body must be a Telegram update object" });
    return;
  }
  enqueueUpdate(update);
  const log = getFakeBotApiLog();
  res.json({ queued: log.length });
});

router.get("/telegram-fake/log", (_req: Request, res: Response) => {
  res.json(getFakeBotApiLog());
});

router.get("/telegram-fake/status", (_req: Request, res: Response) => {
  res.json(isFakeBotApiRunning());
});

// ===== 199-05 (D-11): the discord fake family (REST + gateway loopback) =====

router.post("/discord-fake/start", async (req: Request, res: Response) => {
  try {
    // Optional body flags: { invalidToken?: boolean, gatewayIdle?: boolean }.
    const body = (req.body ?? {}) as { invalidToken?: unknown; gatewayIdle?: unknown };

    const { port } = await startFakeDiscordApi();
    const { port: gwPort } = await startFakeDiscordGateway();
    // Runtime overrides: the adapter's discordApi consults
    // setDiscordApiBaseOverride BEFORE the env DISCORD_API_URL; the
    // GatewayClient consults setDiscordGatewayUrlOverride BEFORE the env
    // DISCORD_GATEWAY_URL at every connect/resume (199-01/199-03 seam
    // contracts). Both loopback-only.
    setDiscordApiBaseOverride(`http://127.0.0.1:${port}`);
    setDiscordGatewayUrlOverride(`ws://127.0.0.1:${gwPort}`);

    // Arm flags (default: REST fake valid-token, gateway ARMED for the
    // invalid-token row). gatewayIdle disarms the 4004 close so the real
    // client's healthy connection persists for the message rows.
    setFakeDiscordApiInvalidTokenMode(body.invalidToken === true);
    const armed = body.gatewayIdle !== true;
    setFakeDiscordGatewayArmed(armed);

    logger.info(
      `[e2e-helper] Fake Discord API started on 127.0.0.1:${port} (gw 127.0.0.1:${gwPort}, armed=${armed}) — DISCORD_API_URL + DISCORD_GATEWAY_URL overrides set`
    );
    res.json({ port, gwPort });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[e2e-helper] Failed to start fake Discord API", { error: message });
    sendInternalServerError(res, err);
  }
});

router.post("/discord-fake/stop", async (_req: Request, res: Response) => {
  try {
    await stopFakeDiscordApi();
    await stopFakeDiscordGateway();
    // Module-level reset: the overrides + the gateway clients must NOT
    // survive into other tests. The agent-seam stub is NOT cleared here —
    // the specs clear it explicitly via agent-stub.
    setDiscordApiBaseOverride(null);
    setDiscordGatewayUrlOverride(null);
    closeDiscordGateway();
    logger.info("[e2e-helper] Fake Discord API stopped — REST + gateway overrides cleared, gateway clients closed");
    res.json({ ok: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

router.post("/discord-fake/agent-stub", agentStubRoute);

// POST /discord-fake/gateway-inject — feed a raw MESSAGE_CREATE payload
// through the injectDiscordConnectorMessage seam into the REAL pipeline
// (dedup → session → limit → agent). Body: { connectorId: uuid,
// payload: object }. The manager's own row-state contract applies: no live
// gateway client for the connector (unknown id / disabled / tombstoned row —
// the reconciler keeps the Map aligned) → the manager logs + skips the
// pipeline → surfaced as 404 "Connector not found or disabled" (the
// row-state arm; T-199-16 — the seam must not bypass row state). A
// guild-shaped/bot-echo payload is filtered by the normalizer the same way
// the dispatch path filters it → { injected: false }.
router.post("/discord-fake/gateway-inject", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as {
    connectorId?: unknown;
    payload?: Record<string, unknown>;
  };
  const connectorId = typeof body.connectorId === "string" ? body.connectorId : null;
  if (!connectorId || typeof body.payload !== "object" || body.payload === null) {
    res.status(400).json({ error: "Body must be { connectorId: uuid, payload: object }" });
    return;
  }
  // The gateway Map is driven by the declarative reconciler on a 10 s tick.
  // A spec that creates or updates a connector and injects immediately would
  // race that tick, so bring the map current here. The row-state contract is
  // unchanged: a disabled/tombstoned/unknown row still has no client and
  // still 404s.
  await reconcileDiscordGateway();
  if (!hasGatewayClient(connectorId)) {
    res.status(404).json({ error: "Connector not found or disabled" });
    return;
  }
  try {
    await injectDiscordConnectorMessage(connectorId, body.payload);
    res.json({ injected: true });
  } catch {
    res.json({ injected: false });
  }
});

router.get("/discord-fake/log", (_req: Request, res: Response) => {
  res.json(getFakeDiscordApiLog());
});

router.get("/discord-fake/status", (_req: Request, res: Response) => {
  const rest = isFakeDiscordApiRunning();
  const gw = isFakeDiscordGatewayRunning();
  res.json({ running: rest.running, port: rest.port, gwRunning: gw.running, gwPort: gw.port });
});

// ===== 200-05 (D-15): the slack fake family (Slack Web API loopback) ======

router.post("/slack-fake/start", async (req: Request, res: Response) => {
  try {
    // Optional body flags: { ratelimited?: boolean, invalidToken?: boolean }.
    const body = (req.body ?? {}) as { ratelimited?: unknown; invalidToken?: unknown };

    const { port } = await startFakeSlackApi();
    // Runtime override: the adapter's slackApi consults setSlackApiBaseOverride
    // BEFORE the env SLACK_API_URL (200-01 seam contract). Loopback-only.
    setSlackApiBaseOverride(`http://127.0.0.1:${port}`);

    // Arm flags (default: valid-token, non-ratelimited posture).
    setFakeSlackApiRatelimitedMode(body.ratelimited === true);
    setFakeSlackApiInvalidTokenMode(body.invalidToken === true);

    logger.info(
      `[e2e-helper] Fake Slack API started on 127.0.0.1:${port} (ratelimited=${body.ratelimited === true}, invalidToken=${body.invalidToken === true}) — SLACK_API_URL override set`
    );
    res.json({ port });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[e2e-helper] Failed to start fake Slack API", { error: message });
    sendInternalServerError(res, err);
  }
});

router.post("/slack-fake/stop", async (_req: Request, res: Response) => {
  try {
    await stopFakeSlackApi();
    // Module-level reset: the SLACK override + the defensive WHATSAPP
    // cross-clear — the stop must leave NO base-URL override armed on any
    // platform seam, whatever order the suites started fakes in. The agent
    // override is cleared by the specs themselves (agent-stub).
    setSlackApiBaseOverride(null);
    setWhatsappApiBaseOverride(null);
    logger.info("[e2e-helper] Fake Slack API stopped — base-URL overrides cleared");
    res.json({ ok: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

router.post("/slack-fake/agent-stub", agentStubRoute);

router.get("/slack-fake/log", (_req: Request, res: Response) => {
  res.json(getFakeSlackApiLog());
});

router.get("/slack-fake/status", (_req: Request, res: Response) => {
  res.json(isFakeSlackApiRunning());
});

// ==== 200-05 (D-15): the whatsapp fake family (Graph API loopback) ========

router.post("/whatsapp-fake/start", async (req: Request, res: Response) => {
  try {
    // Optional body flags: { arm131047?: boolean, invalidToken?: boolean }.
    const body = (req.body ?? {}) as { arm131047?: unknown; invalidToken?: unknown };

    const { port } = await startFakeWhatsappApi();
    // Runtime override: the adapter's graphApi consults
    // setWhatsappApiBaseOverride BEFORE the env WHATSAPP_API_URL (200-02
    // seam contract). Loopback-only.
    setWhatsappApiBaseOverride(`http://127.0.0.1:${port}`);

    // Arm flags (default: valid-token, no-131047 posture).
    setFakeWhatsappApiArm131047(body.arm131047 === true);
    setFakeWhatsappApiInvalidTokenMode(body.invalidToken === true);

    logger.info(
      `[e2e-helper] Fake WhatsApp API started on 127.0.0.1:${port} (arm131047=${body.arm131047 === true}, invalidToken=${body.invalidToken === true}) — WHATSAPP_API_URL override set`
    );
    res.json({ port });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[e2e-helper] Failed to start fake WhatsApp API", { error: message });
    sendInternalServerError(res, err);
  }
});

router.post("/whatsapp-fake/stop", async (_req: Request, res: Response) => {
  try {
    await stopFakeWhatsappApi();
    // Module-level reset: the WHATSAPP override + the defensive SLACK
    // cross-clear (mirrors the slack-fake stop posture).
    setWhatsappApiBaseOverride(null);
    setSlackApiBaseOverride(null);
    logger.info("[e2e-helper] Fake WhatsApp API stopped — base-URL overrides cleared");
    res.json({ ok: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

router.post("/whatsapp-fake/agent-stub", agentStubRoute);

router.get("/whatsapp-fake/log", (_req: Request, res: Response) => {
  res.json(getFakeWhatsappApiLog());
});

router.get("/whatsapp-fake/status", (_req: Request, res: Response) => {
  res.json(isFakeWhatsappApiRunning());
});

export default router;

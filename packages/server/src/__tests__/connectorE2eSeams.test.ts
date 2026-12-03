// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 247 (D-16) — the connector E2E fake-kit lives in the community
 * e2eHelpers router. This suite pins the two things the Playwright specs
 * depend on without booting a single listener:
 *
 *  (a) the router source carries every /api/__tests__ fake path (same
 *      strings as v0.25) plus the preserved EE behaviours — gateway-inject
 *      reconciles the Discord gateway BEFORE checking the client map, and
 *      the router never reaches for the enterprise runtime;
 *  (b) the five fake modules expose the historical export surface and
 *      report "not running" before any start, with stopFake* idempotent.
 *
 * No port is ever bound here: the fake servers are exercised end-to-end by
 * the Playwright specs; this suite only pins the contract.
 */

import "./helpers/setupEnv";

import fs from "fs";
import path from "path";

import {
  startFakeBotApi,
  stopFakeBotApi,
  getFakeBotApiLog,
  enqueueUpdate,
  isFakeBotApiRunning,
} from "../services/connectors/botApiEndpoint";
import {
  startFakeDiscordApi,
  stopFakeDiscordApi,
  getFakeDiscordApiLog,
  setFakeDiscordApiInvalidTokenMode,
  isFakeDiscordApiRunning,
} from "../services/connectors/discordApiEndpoint";
import {
  startFakeDiscordGateway,
  stopFakeDiscordGateway,
  setFakeDiscordGatewayArmed,
  isFakeDiscordGatewayRunning,
} from "../services/connectors/discordGatewayEndpoint";
import {
  startFakeSlackApi,
  stopFakeSlackApi,
  getFakeSlackApiLog,
  setFakeSlackApiRatelimitedMode,
  setFakeSlackApiInvalidTokenMode,
  isFakeSlackApiRunning,
} from "../services/connectors/slackApiEndpoint";
import {
  startFakeWhatsappApi,
  stopFakeWhatsappApi,
  getFakeWhatsappApiLog,
  setFakeWhatsappApiArm131047,
  setFakeWhatsappApiInvalidTokenMode,
  isFakeWhatsappApiRunning,
} from "../services/connectors/whatsappApiEndpoint";

const ROUTER_SOURCE = fs.readFileSync(
  path.resolve(__dirname, "../routes/e2eHelpers.ts"),
  "utf8"
);

describe("connector E2E fake-kit — e2eHelpers router surface (D-16)", () => {
  const EXPECTED_PATHS = [
    "/start-echo-server",
    "/stop-echo-server",
    "/telegram-fake/start",
    "/telegram-fake/stop",
    "/telegram-fake/enqueue",
    "/telegram-fake/agent-stub",
    "/telegram-fake/log",
    "/telegram-fake/status",
    "/discord-fake/start",
    "/discord-fake/stop",
    "/discord-fake/agent-stub",
    "/discord-fake/gateway-inject",
    "/discord-fake/log",
    "/discord-fake/status",
    "/slack-fake/start",
    "/slack-fake/stop",
    "/slack-fake/agent-stub",
    "/slack-fake/log",
    "/slack-fake/status",
    "/whatsapp-fake/start",
    "/whatsapp-fake/stop",
    "/whatsapp-fake/agent-stub",
    "/whatsapp-fake/log",
    "/whatsapp-fake/status",
  ];

  it.each(EXPECTED_PATHS)("registers the historical path %s", (routePath) => {
    expect(ROUTER_SOURCE).toContain(`"${routePath}"`);
  });

  it("does not depend on the enterprise connector runtime", () => {
    expect(ROUTER_SOURCE).not.toContain("connectorRuntime");
    expect(ROUTER_SOURCE).not.toContain("connectorPrismaTypes");
  });

  it("documents a community fake-kit with no sibling/plugin reference", () => {
    expect(ROUTER_SOURCE).not.toContain("connectorE2eSeams");
    expect(ROUTER_SOURCE).not.toContain("simmetric-enterprise");
    expect(ROUTER_SOURCE).not.toContain("enterprise plugin");
  });

  it("reconciles the Discord gateway BEFORE the client-map check in gateway-inject", () => {
    const reconcileAt = ROUTER_SOURCE.indexOf("await reconcileDiscordGateway();");
    const clientCheckAt = ROUTER_SOURCE.indexOf("hasGatewayClient(connectorId)");
    expect(reconcileAt).toBeGreaterThan(-1);
    expect(clientCheckAt).toBeGreaterThan(-1);
    expect(reconcileAt).toBeLessThan(clientCheckAt);
  });
});

describe("connector E2E fake-kit — module export surface", () => {
  it("exposes the historical Bot API fixture surface", () => {
    for (const fn of [startFakeBotApi, stopFakeBotApi, getFakeBotApiLog, enqueueUpdate, isFakeBotApiRunning]) {
      expect(typeof fn).toBe("function");
    }
  });

  it("exposes the historical Discord REST fixture surface", () => {
    for (const fn of [
      startFakeDiscordApi,
      stopFakeDiscordApi,
      getFakeDiscordApiLog,
      setFakeDiscordApiInvalidTokenMode,
      isFakeDiscordApiRunning,
    ]) {
      expect(typeof fn).toBe("function");
    }
  });

  it("exposes the historical Discord gateway fixture surface", () => {
    for (const fn of [
      startFakeDiscordGateway,
      stopFakeDiscordGateway,
      setFakeDiscordGatewayArmed,
      isFakeDiscordGatewayRunning,
    ]) {
      expect(typeof fn).toBe("function");
    }
  });

  it("exposes the historical Slack fixture surface", () => {
    for (const fn of [
      startFakeSlackApi,
      stopFakeSlackApi,
      getFakeSlackApiLog,
      setFakeSlackApiRatelimitedMode,
      setFakeSlackApiInvalidTokenMode,
      isFakeSlackApiRunning,
    ]) {
      expect(typeof fn).toBe("function");
    }
  });

  it("exposes the historical WhatsApp fixture surface", () => {
    for (const fn of [
      startFakeWhatsappApi,
      stopFakeWhatsappApi,
      getFakeWhatsappApiLog,
      setFakeWhatsappApiArm131047,
      setFakeWhatsappApiInvalidTokenMode,
      isFakeWhatsappApiRunning,
    ]) {
      expect(typeof fn).toBe("function");
    }
  });
});

describe("connector E2E fake-kit — initial state and idempotent stop", () => {
  it("reports every fake as not running before any start", () => {
    expect(isFakeBotApiRunning()).toEqual({ running: false, port: null });
    expect(isFakeDiscordApiRunning()).toEqual({ running: false, port: null });
    expect(isFakeDiscordGatewayRunning()).toEqual({ running: false, port: null });
    expect(isFakeSlackApiRunning()).toEqual({ running: false, port: null });
    expect(isFakeWhatsappApiRunning()).toEqual({ running: false, port: null });
  });

  it("resolves stopFake* without a listener and stays stopped", async () => {
    await expect(stopFakeBotApi()).resolves.toBeUndefined();
    await expect(stopFakeDiscordApi()).resolves.toBeUndefined();
    await expect(stopFakeDiscordGateway()).resolves.toBeUndefined();
    await expect(stopFakeSlackApi()).resolves.toBeUndefined();
    await expect(stopFakeWhatsappApi()).resolves.toBeUndefined();

    expect(isFakeBotApiRunning()).toEqual({ running: false, port: null });
    expect(isFakeDiscordApiRunning()).toEqual({ running: false, port: null });
    expect(isFakeDiscordGatewayRunning()).toEqual({ running: false, port: null });
    expect(isFakeSlackApiRunning()).toEqual({ running: false, port: null });
    expect(isFakeWhatsappApiRunning()).toEqual({ running: false, port: null });
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 247 (D-04/D-05/D-15) — community connector wiring test.
 *
 * Pins the explicit-init contract (no module-load registration), the real
 * end-to-end path on a restored adapter, and the boot lifecycle added by
 * 247-05: all FOUR platform adapters registered, the Discord gateway
 * reconciler armed exactly once at 10s, an immediate initial reconcile, and
 * a stopConnectors() teardown that clears the tick and is idempotent.
 *
 * Postgres-free: the adapter's transport core is never reached here (parse is
 * pure), and the registry is the real module-level Map. The gateway module is
 * fully mocked — no socket, no `ws` load.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// D-05: observe the lifecycle without a socket (the gateway suite pins the
// real protocol).
jest.mock("../services/connectors/discordGateway", () => ({
  reconcileDiscordGateway: jest.fn(async () => undefined),
  closeDiscordGateway: jest.fn(),
}));

import { logger } from "../utils/logger";
import { initConnectors, stopConnectors } from "../services/connectors/initConnectors";
import { TelegramAdapter } from "../services/connectors/telegram";
import { DiscordAdapter } from "../services/connectors/discord";
import { SlackAdapter } from "../services/connectors/slack";
import { WhatsappAdapter } from "../services/connectors/whatsapp";
import { clearAdapters, getAdapter, isPlatformImplemented } from "../services/connectors/registry";
import {
  closeDiscordGateway,
  reconcileDiscordGateway,
} from "../services/connectors/discordGateway";

const PLATFORMS = ["telegram", "discord", "slack", "whatsapp"] as const;

beforeEach(() => {
  jest.clearAllMocks();
  clearAdapters();
});

afterEach(() => {
  // Never leak the module-level ticker into the next test/suite (a real
  // interval is an open handle; a fake one would stack counts).
  stopConnectors();
  jest.useRealTimers();
  clearAdapters();
});

describe("initConnectors (D-04)", () => {
  it("importing the modules registers nothing — the registry is empty before init", () => {
    expect(isPlatformImplemented("telegram")).toBe(false);
    expect(getAdapter("telegram")).toBeUndefined();
  });

  it("registers a real TelegramAdapter after initConnectors()", () => {
    initConnectors();

    expect(isPlatformImplemented("telegram")).toBe(true);
    expect(getAdapter("telegram")).toBeInstanceOf(TelegramAdapter);
  });

  it("registers all FOUR platform adapters (telegram, discord, slack, whatsapp)", () => {
    initConnectors();

    for (const platform of PLATFORMS) {
      expect(isPlatformImplemented(platform)).toBe(true);
    }
    expect(getAdapter("telegram")).toBeInstanceOf(TelegramAdapter);
    expect(getAdapter("discord")).toBeInstanceOf(DiscordAdapter);
    expect(getAdapter("slack")).toBeInstanceOf(SlackAdapter);
    expect(getAdapter("whatsapp")).toBeInstanceOf(WhatsappAdapter);
  });

  it("the registered adapter parses a private update end-to-end into the shared IncomingMessage shape", () => {
    initConnectors();

    const adapter = getAdapter("telegram");
    expect(adapter).toBeDefined();

    const message = adapter!.parseIncomingWebhook({
      message: {
        message_id: 1,
        date: 1,
        text: "ciao",
        chat: { id: 42, type: "private" },
        from: { id: 7, first_name: "Ada" },
      },
    });

    expect(message).not.toBeNull();
    expect(message).toMatchObject({
      platformUserId: "7",
      text: "ciao",
      chatType: "private",
    });
  });

  it("a second init is idempotent — no throw, registry stays implemented", () => {
    initConnectors();
    expect(() => initConnectors()).not.toThrow();

    expect(isPlatformImplemented("telegram")).toBe(true);
    expect(getAdapter("telegram")).toBeInstanceOf(TelegramAdapter);
  });
});

describe("initConnectors — Discord gateway lifecycle (D-05)", () => {
  it("runs the initial reconcile exactly once", () => {
    initConnectors();

    expect(reconcileDiscordGateway).toHaveBeenCalledTimes(1);
  });

  it("arms ONE 10s reconcile tick; a second init stacks no timer", () => {
    jest.useFakeTimers();
    initConnectors();
    const armed = jest.getTimerCount();
    expect(armed).toBe(1);

    initConnectors();

    expect(jest.getTimerCount()).toBe(armed); // no second interval
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining("already armed")
    );
    // A second init still performs its own immediate reconcile (a pure
    // function of DB + Map state — not a timer, not churn).
    expect(reconcileDiscordGateway).toHaveBeenCalledTimes(2);
  });

  it("the tick re-runs the reconciler every 10s (fake timers)", async () => {
    jest.useFakeTimers();
    initConnectors();
    expect(reconcileDiscordGateway).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(10_000);
    expect(reconcileDiscordGateway).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(10_000);
    expect(reconcileDiscordGateway).toHaveBeenCalledTimes(3);
  });
});

describe("stopConnectors (D-05 teardown)", () => {
  it("clears the tick and closes the gateway; a second call is a safe no-op", () => {
    jest.useFakeTimers();
    initConnectors();
    expect(jest.getTimerCount()).toBe(1);

    stopConnectors();

    expect(jest.getTimerCount()).toBe(0);
    expect(closeDiscordGateway).toHaveBeenCalledTimes(1);

    expect(() => stopConnectors()).not.toThrow();
    expect(closeDiscordGateway).toHaveBeenCalledTimes(2); // idempotent close
  });

  it("a stop without an init still closes the (empty) gateway without throwing", () => {
    expect(() => stopConnectors()).not.toThrow();
    expect(closeDiscordGateway).toHaveBeenCalledTimes(1);
  });
});

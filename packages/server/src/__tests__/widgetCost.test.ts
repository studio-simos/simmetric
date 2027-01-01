// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 232 (COST-01/02) — the widget/connector cost aggregate battery.
 *
 * Pins: the PURE summarizer (per-currency originals+billed, Decimal-summed
 * with ONE rounding — the G-quick-7 lesson; N/A rows excluded from totals but
 * REPORTED in byChat with null amounts — never invented "free"); the
 * getWidgetCost driver (sessions→chats→windowed rows; the empty arm returns
 * the zero summary — the no-prisma-query guard); the connector twin (the
 * ConnectorSession.chatId 198 D-08 link). Prisma mock per the unit-suite
 * discipline — NO live DB.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import prisma from "../utils/prisma";
import { summarizeWidgetCostRows, getWidgetCost, getConnectorCost } from "../services/widgetCostService";

const mockedSessions = prisma.widgetSession.findMany as jest.Mock;
const mockedRows = prisma.workspaceTokenUsage.findMany as jest.Mock;
const mockedConnectorSessions = prisma.connectorSession.findMany as jest.Mock;

describe("summarizeWidgetCostRows — the PURE aggregate", () => {
  it("sums per-currency ORIGINAL + BILLED with ONE rounding (G-quick-7: no per-row evaporation)", () => {
    const rows = [
      { chatId: "c1", chatName: "Chat one", chatBornAt: new Date("2026-10-14T10:00:00"), promptTokens: 5000, completionTokens: 300, totalTokens: 5300, totalCost: 0.004986, billedCost: 0.005773, currency: "USD" },
      { chatId: "c1", chatName: "Chat one", chatBornAt: new Date("2026-10-14T10:05:00"), promptTokens: 6000, completionTokens: 200, totalTokens: 6200, totalCost: 0.000892, billedCost: 0.000892, currency: "USD" },
      { chatId: "c2", chatName: "EUR chat", chatBornAt: new Date("2026-10-14T11:00:00"), promptTokens: 6000, completionTokens: 200, totalTokens: 6200, totalCost: "0.0055", billedCost: "0.0064", currency: "EUR" },
    ];
    const s = summarizeWidgetCostRows(rows, 2, 2, 30);
    expect(s.sessions).toBe(2);
    expect(s.chats).toBe(2);
    expect(s.totalsByCurrency.USD.original).toBeCloseTo(0.005878, 8);
    expect(s.totalsByCurrency.USD.billed).toBeCloseTo(0.006665, 8);
    expect(s.totalsByCurrency.EUR.original).toBeCloseTo(0.0055, 8);
    expect(s.totalsByCurrency.EUR.billed).toBeCloseTo(0.0064, 8);
    // The per-chat rows ride the ORIGINAL amounts (the display-level amounts;
    // billed = billed ?? original per row — the gou D-3 doctrine).
    expect(s.byChat).toHaveLength(3);
    expect(s.byChat[0]).toEqual(
      expect.objectContaining({ chatId: "c1", chatName: "Chat one", original: 0.004986, billed: 0.005773, currency: "USD" }),
    );
  });

  it("N/A rows are EXCLUDED from the totals but REPORTED with null amounts (never 'free')", () => {
    const rows = [
      { chatId: "c1", chatName: "Chat one", chatBornAt: new Date("2026-10-14T10:00:00"), promptTokens: 5000, completionTokens: 300, totalTokens: 5300, totalCost: null, billedCost: null, currency: null },
      { chatId: "c2", chatName: "Priced", chatBornAt: new Date("2026-10-14T10:05:00"), promptTokens: 10, completionTokens: 5, totalTokens: 15, totalCost: "0.000015", billedCost: null, currency: "EUR" },
    ];
    const s = summarizeWidgetCostRows(rows, 1, 2, 30);
    expect(s.totalsByCurrency).toEqual({ EUR: { original: 0.000015, billed: 0.000015 } }); // billed null → bills at original
    expect(s.byChat[0]).toEqual(expect.objectContaining({ chatId: "c1", original: null, billed: null, currency: null }));
  });

  it("EMPTY rows → the zero summary (no invented currencies)", () => {
    const s = summarizeWidgetCostRows([], 0, 0, 30);
    expect(s.totalsByCurrency).toEqual({});
    expect(s.byChat).toEqual([]);
    expect(s.chats).toBe(0);
  });
});

describe("getWidgetCost — the driver", () => {
  it("empty session list → the ZERO summary with NO prisma usage query", async () => {
    mockedSessions.mockResolvedValue([]);
    const s = await getWidgetCost("w1", 30);
    expect(s.sessions).toBe(0);
    expect(s.chats).toBe(0);
    expect(mockedRows).not.toHaveBeenCalled();
  });

  it("sessions' chats feed the windowed ledger query (the D-01 chain)", async () => {
    const now = new Date();
    mockedSessions.mockResolvedValue([
      { id: "s1", createdAt: now, chats: [{ id: "c1", name: "Chat A", createdAt: now }] },
      { id: "s2", createdAt: now, chats: [{ id: "c2", name: "Chat B", createdAt: now }, { id: "c1", name: "Chat A", createdAt: now }] },
    ] as never);
    mockedRows.mockResolvedValue([
      { chatId: "c1", promptTokens: 100, completionTokens: 50, totalTokens: 150, totalCost: "0.001", billedCost: "0.0012", currency: "USD", createdAt: now },
    ] as never);
    const s = await getWidgetCost("w1", 30);
    // The deduped chatIds (c1 shared by s1/s2 → queried once)
    const where = mockedRows.mock.calls[0][0].where;
    expect(where.chatId.in).toEqual(expect.arrayContaining(["c1", "c2"]));
    expect(where.chatId.in).toHaveLength(2); // dedup!
    expect(s.sessions).toBe(2);
    expect(s.chats).toBe(2);
    expect(s.totalsByCurrency.USD).toEqual({ original: 0.001, billed: 0.0012 });
  });

  it("audit fix: the Spese window applies to sessions/chats counts too (old rows excluded, windowed activity counted)", async () => {
    const now = new Date();
    const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    mockedSessions.mockResolvedValue([
      // old session + old chat, but it has ledger activity inside the window
      { id: "s-old", createdAt: old, chats: [{ id: "c-old", name: "Old chat", createdAt: old }] },
      // fresh session + fresh chat without any ledger rows yet
      { id: "s-new", createdAt: now, chats: [{ id: "c-new", name: "New chat", createdAt: now }] },
    ] as never);
    mockedRows.mockResolvedValue([
      { chatId: "c-old", promptTokens: 10, completionTokens: 5, totalTokens: 15, totalCost: "0.002", billedCost: null, currency: "USD", createdAt: now },
    ] as never);

    const s = await getWidgetCost("w1", 30);
    expect(s.sessions).toBe(1); // only s-new was created inside the window
    expect(s.chats).toBe(2); // c-new created in window + c-old with in-window activity
    expect(s.totalsByCurrency.USD).toEqual({ original: 0.002, billed: 0.002 });
  });
});

describe("getConnectorCost — the twin (ConnectorSession.chatId, 198 D-08)", () => {
  it("drives sessions-with-chats → rows; the chat-less sessions are skipped on the chat arm", async () => {
    const now = new Date();
    mockedConnectorSessions.mockResolvedValue([
      { platformUserId: "tg-1", platformUserName: "Mario", createdAt: now, chat: { id: "c1", name: "Tg chat", createdAt: now } },
      { platformUserId: "tg-2", platformUserName: null, createdAt: now, chat: null },
    ] as never);
    mockedRows.mockResolvedValue([]);

    const s = await getConnectorCost("conn-1", 30);
    expect(s.sessions).toBe(2); // BOTH sessions counted (the driver's select)
    expect(s.chats).toBe(1); // ONE chat (the chat-less session contributes none)
    expect(mockedRows).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ chatId: { in: ["c1"] } }) }),
    );
  });
});
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Quick 261116-prz — the pure expiry decision for the configurable chat-memory
 * window. The node test env cannot render the Preact hook (jest.config.js:
 * testEnvironment "node"), so the decision lives in a pure helper and is pinned
 * here for every arm, INCLUDING the exact boundary (savedAt + ttl === now is
 * expired; one millisecond earlier is not).
 *
 * D-01: the window slides from the LAST persisted message. D-04: a missing or
 * invalid count resolves to 1 (days/1 for an unconfigured widget).
 */

import {
  CHAT_MEMORY_DAY_MS,
  CHAT_MEMORY_HOUR_MS,
  chatMemoryStorageScope,
  isChatMemoryExpired,
} from "../widget/hooks/chatMemory";

const NOW = 1_700_000_000_000;

beforeEach(() => {
  jest.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("isChatMemoryExpired (261116-prz)", () => {
  it("never and session never expire, whatever the timestamp", () => {
    expect(isChatMemoryExpired({ mode: "never", value: null, savedAt: 0 })).toBe(false);
    expect(isChatMemoryExpired({ mode: "never", value: null, savedAt: NOW - 10 * CHAT_MEMORY_DAY_MS })).toBe(false);
    expect(isChatMemoryExpired({ mode: "session", value: null, savedAt: 0 })).toBe(false);
  });

  it("days/1 expires exactly at 86400000 ms", () => {
    expect(isChatMemoryExpired({ mode: "days", value: 1, savedAt: NOW - CHAT_MEMORY_DAY_MS })).toBe(true);
  });

  it("days/1 is NOT expired one millisecond earlier", () => {
    expect(isChatMemoryExpired({ mode: "days", value: 1, savedAt: NOW - CHAT_MEMORY_DAY_MS + 1 })).toBe(false);
  });

  it("hours/12 expires at 12 * 3600000 ms", () => {
    expect(
      isChatMemoryExpired({ mode: "hours", value: 12, savedAt: NOW - 12 * CHAT_MEMORY_HOUR_MS }),
    ).toBe(true);
    expect(
      isChatMemoryExpired({ mode: "hours", value: 12, savedAt: NOW - 12 * CHAT_MEMORY_HOUR_MS + 1 }),
    ).toBe(false);
  });

  it("a missing or unparsable timestamp is NOT expired — a legacy conversation survives its first upgrade", () => {
    expect(isChatMemoryExpired({ mode: "days", value: 1, savedAt: null })).toBe(false);
    expect(isChatMemoryExpired({ mode: "days", value: 1, savedAt: NaN })).toBe(false);
  });

  it("an invalid count with days falls back to 1 day (D-04)", () => {
    expect(isChatMemoryExpired({ mode: "days", value: null, savedAt: NOW - CHAT_MEMORY_DAY_MS })).toBe(true);
    expect(isChatMemoryExpired({ mode: "days", value: 0, savedAt: NOW - CHAT_MEMORY_DAY_MS + 1 })).toBe(false);
    expect(isChatMemoryExpired({ mode: "days", value: 2.5, savedAt: NOW - CHAT_MEMORY_DAY_MS })).toBe(true);
  });

  it("chatMemoryStorageScope is session only for session; local for the other three (D-02)", () => {
    expect(chatMemoryStorageScope("session")).toBe("session");
    expect(chatMemoryStorageScope("never")).toBe("local");
    expect(chatMemoryStorageScope("hours")).toBe("local");
    expect(chatMemoryStorageScope("days")).toBe("local");
  });
});

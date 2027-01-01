// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 code-review CR-01 — createSafeStreamingScanner entry retention.
 *
 * Pins the invariant: once the scanner degrades (create/push/flush throw),
 * `entries()` keeps returning every entry whose placeholder was RELIABLY
 * emitted by an earlier successful push/flush. Entries allocated inside the
 * failing operation are dropped (its output is [REDACTED]) and a failing
 * `entries()` call falls back to the last snapshot instead of `[]`, so the
 * route never persists an unrevealable `[SECRET_N]` placeholder without its
 * matching ChatSecret vault row.
 */
import "./helpers/setupEnv";

jest.mock("../services/chatMaskingService", () => ({
  createStreamingSecretScanner: jest.fn(),
}));

import { createStreamingSecretScanner } from "../services/chatMaskingService";
import { createSafeStreamingScanner } from "../services/dlpSafeScanner";
import type { ChatSecretEntry, StreamingSecretScanner } from "../services/chatMaskingService";

const mockCreate = createStreamingSecretScanner as jest.MockedFunction<
  typeof createStreamingSecretScanner
>;

const ENTRY_1: ChatSecretEntry = {
  placeholder: "[SECRET_1]",
  patternType: "email",
  original: "secret-1@example.invalid",
  occurrences: 1,
};

function makeInner(): StreamingSecretScanner {
  return {
    push: jest.fn(() => ({ safePrefix: "", remaining: "", matches: [] })),
    flush: jest.fn(() => ({ text: "", entries: [], matches: [] })),
    entries: jest.fn(() => []),
  };
}

const OPTIONS = { patterns: [], allowVault: true, reservedText: "" };

beforeEach(() => {
  jest.clearAllMocks();
});

describe("createSafeStreamingScanner — reliable entry retention (CR-01)", () => {
  it("create failure degrades every operation to [REDACTED] with no entries", () => {
    mockCreate.mockImplementation(() => {
      throw new Error("boom-create");
    });
    const onError = jest.fn();
    const scanner = createSafeStreamingScanner(OPTIONS, onError);

    expect(scanner.push("hello")).toEqual({
      safePrefix: "[REDACTED]",
      remaining: "",
      matches: [],
    });
    expect(scanner.flush()).toEqual({
      text: "[REDACTED]",
      entries: [],
      matches: [],
    });
    expect(scanner.entries()).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith("create", expect.any(Error));
  });

  it("retains entries emitted by earlier pushes when a later push throws", () => {
    const inner = makeInner();
    let storedEntries: ChatSecretEntry[] = [];
    let calls = 0;
    inner.push = jest.fn((_chunk: string) => {
      calls += 1;
      if (calls === 1) {
        storedEntries = [ENTRY_1];
        return { safePrefix: "[SECRET_1]", remaining: "", matches: [] };
      }
      // The failing push allocates an entry that is never emitted: it must not
      // be vaulted as an orphan.
      storedEntries = [ENTRY_1, { ...ENTRY_1, placeholder: "[SECRET_2]" }];
      throw new Error("boom-push");
    }) as StreamingSecretScanner["push"];
    inner.entries = jest.fn(() => storedEntries);
    mockCreate.mockReturnValue(inner);

    const onError = jest.fn();
    const scanner = createSafeStreamingScanner(OPTIONS, onError);

    expect(scanner.push("first")).toEqual({
      safePrefix: "[SECRET_1]",
      remaining: "",
      matches: [],
    });
    expect(scanner.push("second").safePrefix).toBe("[REDACTED]");
    expect(scanner.entries()).toEqual([ENTRY_1]);
    expect(scanner.flush()).toEqual({
      text: "[REDACTED]",
      entries: [],
      matches: [],
    });
    expect(scanner.entries()).toEqual([ENTRY_1]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith("push", expect.any(Error));
  });

  it("retains entries emitted by earlier pushes when flush throws", () => {
    const inner = makeInner();
    inner.push = jest.fn(() => ({
      safePrefix: "[SECRET_1]",
      remaining: "",
      matches: [],
    })) as StreamingSecretScanner["push"];
    inner.entries = jest.fn(() => [ENTRY_1]);
    inner.flush = jest.fn(() => {
      throw new Error("boom-flush");
    });
    mockCreate.mockReturnValue(inner);

    const onError = jest.fn();
    const scanner = createSafeStreamingScanner(OPTIONS, onError);

    scanner.push("chunk");
    const flushed = scanner.flush();
    expect(flushed.text).toBe("[REDACTED]");
    expect(flushed.entries).toEqual([]);
    expect(scanner.entries()).toEqual([ENTRY_1]);
    expect(onError).toHaveBeenCalledWith("flush", expect.any(Error));
  });

  it("entries() falls back to the flushed snapshot when the inner entries() throws", () => {
    const inner = makeInner();
    inner.entries = jest.fn(() => {
      throw new Error("boom-entries");
    });
    inner.flush = jest.fn(() => ({ text: "[SECRET_1]", entries: [ENTRY_1], matches: [] }));
    mockCreate.mockReturnValue(inner);

    const scanner = createSafeStreamingScanner(OPTIONS, jest.fn());
    expect(scanner.flush().text).toBe("[SECRET_1]");
    expect(scanner.entries()).toEqual([ENTRY_1]);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MAX_COMPOSER_DRAFT_LENGTH,
  adoptComposerDraft,
  clearComposerDraft,
  readComposerDraft,
  writeComposerDraft,
} from "@/lib/chat-composer-storage";

const key = (userId: string, workspaceId: string, chatId: string | null = null) =>
  `chatComposer:${userId}:${workspaceId}:${chatId ?? "new"}`;

beforeEach(() => localStorage.clear());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("chat composer storage", () => {
  it("round-trips a draft per user, workspace and chat", () => {
    writeComposerDraft("u1", "w1", "c1", "Bozza in corso");
    expect(readComposerDraft("u1", "w1", "c1")).toBe("Bozza in corso");
    expect(readComposerDraft("u1", "w1", "c2")).toBe("");
    expect(readComposerDraft("u1", "w2", "c1")).toBe("");
  });

  it("uses a dedicated slot for a new chat", () => {
    writeComposerDraft("u1", "w1", null, "Nuova bozza");
    expect(readComposerDraft("u1", "w1", null)).toBe("Nuova bozza");
    expect(localStorage.getItem(key("u1", "w1"))).toBe("Nuova bozza");
    expect(readComposerDraft("u1", "w1", "c1")).toBe("");
  });

  it("isolates drafts across users on the same browser (T-272-11)", () => {
    writeComposerDraft("u1", "w1", "c1", "Segreto di u1");
    expect(readComposerDraft("u2", "w1", "c1")).toBe("");
    expect(localStorage.getItem(key("u2", "w1", "c1"))).toBeNull();
    expect(readComposerDraft("u1", "w1", "c1")).toBe("Segreto di u1");
  });

  it("refuses to read or write without a user or workspace", () => {
    writeComposerDraft(null, "w1", "c1", "x");
    writeComposerDraft("u1", null, "c1", "x");
    writeComposerDraft("", "w1", "c1", "x");
    writeComposerDraft("u1", "", "c1", "x");
    expect(localStorage.length).toBe(0);
    expect(readComposerDraft(null, "w1", "c1")).toBe("");
    expect(readComposerDraft("u1", null, "c1")).toBe("");
    expect(readComposerDraft("", "w1", "c1")).toBe("");
  });

  it("clamps the draft to the wire cap on write and read", () => {
    const oversized = "a".repeat(MAX_COMPOSER_DRAFT_LENGTH + 100);
    writeComposerDraft("u1", "w1", "c1", oversized);
    expect(readComposerDraft("u1", "w1", "c1")).toHaveLength(MAX_COMPOSER_DRAFT_LENGTH);
    expect(localStorage.getItem(key("u1", "w1", "c1"))).toHaveLength(MAX_COMPOSER_DRAFT_LENGTH);

    // A tampered value written directly is clamped on read too.
    localStorage.setItem(key("u1", "w1", "c2"), oversized);
    expect(readComposerDraft("u1", "w1", "c2")).toHaveLength(MAX_COMPOSER_DRAFT_LENGTH);
  });

  it("stores only the draft text, never names or metadata", () => {
    writeComposerDraft("u1", "w1", "c1", "Solo testo");
    expect(localStorage.getItem(key("u1", "w1", "c1"))).toBe("Solo testo");
  });

  it("removes the key on an empty write", () => {
    writeComposerDraft("u1", "w1", "c1", "Bozza");
    writeComposerDraft("u1", "w1", "c1", "");
    expect(localStorage.getItem(key("u1", "w1", "c1"))).toBeNull();
    expect(readComposerDraft("u1", "w1", "c1")).toBe("");
  });

  it("adopts the new-chat draft only when asked and clears the new slot", () => {
    writeComposerDraft("u1", "w1", null, "Bozza nuova");
    adoptComposerDraft("u1", "w1", "c9");
    expect(readComposerDraft("u1", "w1", "c9")).toBe("Bozza nuova");
    expect(readComposerDraft("u1", "w1", null)).toBe("");
    expect(localStorage.getItem(key("u1", "w1"))).toBeNull();
  });

  it("does not overwrite an existing chat slot on adoption but still clears the new slot", () => {
    writeComposerDraft("u1", "w1", "c9", "Esistente");
    writeComposerDraft("u1", "w1", null, "Pendente");
    adoptComposerDraft("u1", "w1", "c9");
    expect(readComposerDraft("u1", "w1", "c9")).toBe("Esistente");
    expect(localStorage.getItem(key("u1", "w1"))).toBeNull();
  });

  it("never adopts the new-chat slot implicitly", () => {
    writeComposerDraft("u1", "w1", null, "Pendente");
    expect(readComposerDraft("u1", "w1", "c9")).toBe("");
    expect(readComposerDraft("u1", "w1", null)).toBe("Pendente");
  });

  it("clears the slot", () => {
    writeComposerDraft("u1", "w1", "c1", "Bozza");
    clearComposerDraft("u1", "w1", "c1");
    expect(readComposerDraft("u1", "w1", "c1")).toBe("");
  });

  it("degrades gracefully when storage is blocked or malformed", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(readComposerDraft("u1", "w1", "c1")).toBe("");
    expect(() => writeComposerDraft("u1", "w1", "c1", "Bozza")).not.toThrow();
    expect(() => adoptComposerDraft("u1", "w1", "c9")).not.toThrow();
    expect(() => clearComposerDraft("u1", "w1", "c1")).not.toThrow();
  });

  it("returns an empty string without throwing during SSR", () => {
    vi.stubGlobal("window", undefined);
    expect(readComposerDraft("u1", "w1", "c1")).toBe("");
    expect(() => writeComposerDraft("u1", "w1", "c1", "Bozza")).not.toThrow();
    expect(() => adoptComposerDraft("u1", "w1", "c9")).not.toThrow();
    expect(() => clearComposerDraft("u1", "w1", "c1")).not.toThrow();
  });
});

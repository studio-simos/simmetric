// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it } from "vitest";

import {
  MAX_ATTACHED_ARCHIVES,
  adoptArchiveDraft,
  clearArchiveDraft,
  readArchiveDraft,
  writeArchiveDraft,
} from "@/lib/chat-archive-storage";

beforeEach(() => localStorage.clear());

function keyFor(workspaceId: string, chatId: string | null): string {
  return `attachedArchives:${workspaceId}:${chatId ?? "new"}`;
}

describe("chat archive storage", () => {
  it("returns an empty list for a missing key and for malformed JSON", () => {
    expect(readArchiveDraft("w1", "c1")).toEqual([]);

    localStorage.setItem(keyFor("w1", "c1"), "{not json");
    expect(readArchiveDraft("w1", "c1")).toEqual([]);

    expect(readArchiveDraft(null, null)).toEqual([]);
  });

  it("keeps only non-empty string ids from a tampered payload", () => {
    localStorage.setItem(keyFor("w1", "c1"), JSON.stringify({ nope: true }));
    expect(readArchiveDraft("w1", "c1")).toEqual([]);

    localStorage.setItem(
      keyFor("w1", "c1"),
      JSON.stringify(["a1", 3, "", "b2", null, "a1"]),
    );
    expect(readArchiveDraft("w1", "c1")).toEqual(["a1", "b2"]);
  });

  it("clamps an over-long draft to the wire cap on read", () => {
    localStorage.setItem(
      keyFor("w1", "c1"),
      JSON.stringify(Array.from({ length: 9 }, (_, index) => `id-${index}`)),
    );

    const read = readArchiveDraft("w1", "c1");

    expect(MAX_ATTACHED_ARCHIVES).toBe(5);
    expect(read).toHaveLength(MAX_ATTACHED_ARCHIVES);
    expect(read).toEqual(["id-0", "id-1", "id-2", "id-3", "id-4"]);
  });

  it("round-trips per workspace and chat", () => {
    writeArchiveDraft("w1", "c1", ["a1", "b2"]);

    expect(readArchiveDraft("w1", "c1")).toEqual(["a1", "b2"]);
    expect(readArchiveDraft("w1", "c2")).toEqual([]);
    expect(readArchiveDraft("w2", "c1")).toEqual([]);
  });

  it("uses a dedicated slot for a new chat", () => {
    writeArchiveDraft("w1", null, ["a1"]);

    expect(readArchiveDraft("w1", null)).toEqual(["a1"]);
    expect(readArchiveDraft("w1", "c1")).toEqual([]);
  });

  it("adopts the new-chat slot only when asked and never overwrites", () => {
    writeArchiveDraft("w1", null, ["a1", "b2"]);
    adoptArchiveDraft("w1", "c9");

    expect(readArchiveDraft("w1", "c9")).toEqual(["a1", "b2"]);
    expect(readArchiveDraft("w1", null)).toEqual([]);

    writeArchiveDraft("w1", "c10", ["z9"]);
    writeArchiveDraft("w1", null, ["a1"]);
    adoptArchiveDraft("w1", "c10");

    expect(readArchiveDraft("w1", "c10")).toEqual(["z9"]);
  });

  it("clears only its own slot", () => {
    writeArchiveDraft("w1", "c1", ["a1"]);
    writeArchiveDraft("w1", "c2", ["b2"]);

    clearArchiveDraft("w1", "c1");

    expect(readArchiveDraft("w1", "c1")).toEqual([]);
    expect(readArchiveDraft("w1", "c2")).toEqual(["b2"]);
  });
});

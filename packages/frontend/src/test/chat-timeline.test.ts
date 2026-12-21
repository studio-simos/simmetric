// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import type { ImageRequestGroup } from "@/components/chat/image-request-cards";
import { compareTimelineEntries, type TimelineEntry } from "@/lib/chat-timeline";
import type { ChatMessage } from "@/lib/chat-types";

function messageEntry(
  id: string,
  role: ChatMessage["role"],
  createdAt: string,
  index: number,
): TimelineEntry {
  return {
    kind: "message",
    message: { id, role, content: id, createdAt },
    index,
  };
}

function imageEntry(requestId: string, earliest: string): TimelineEntry {
  const group: ImageRequestGroup = { requestId, earliest, rows: [] };
  return { kind: "image", group };
}

describe("compareTimelineEntries", () => {
  it("places the user message before the assistant reply at equal timestamps in both input orders", () => {
    const at = "2026-12-21T10:00:00.000Z";
    const user = messageEntry("user", "user", at, 0);
    const assistant = messageEntry("assistant", "assistant", at, 1);

    expect(compareTimelineEntries(user, assistant)).toBeLessThan(0);
    expect(compareTimelineEntries(assistant, user)).toBeGreaterThan(0);
    expect([assistant, user].sort(compareTimelineEntries)).toEqual([user, assistant]);
    expect([user, assistant].sort(compareTimelineEntries)).toEqual([user, assistant]);
  });

  it("is antisymmetric and transitive across three entries", () => {
    const entries = [
      messageEntry("u", "user", "2026-12-21T10:00:00.000Z", 0),
      messageEntry("a", "assistant", "2026-12-21T10:00:00.000Z", 1),
      messageEntry("later", "user", "2026-12-21T10:00:01.000Z", 2),
    ];
    for (const left of entries) {
      for (const right of entries) {
        const forward = Math.sign(compareTimelineEntries(left, right));
        const backward = Math.sign(compareTimelineEntries(right, left));
        expect(forward).toBe(backward === 0 ? 0 : -backward);
      }
    }
    const [first, second, third] = entries as [
      TimelineEntry,
      TimelineEntry,
      TimelineEntry,
    ];
    expect(compareTimelineEntries(first, second)).toBeLessThan(0);
    expect(compareTimelineEntries(second, third)).toBeLessThan(0);
    expect(compareTimelineEntries(first, third)).toBeLessThan(0);
  });

  it("puts a message before an image card at the same instant", () => {
    const at = "2026-12-21T10:00:00.000Z";
    const message = messageEntry("u", "user", at, 0);
    const image = imageEntry("req-1", at);

    expect(compareTimelineEntries(message, image)).toBeLessThan(0);
    expect(compareTimelineEntries(image, message)).toBeGreaterThan(0);
  });

  it("orders two image cards with the same earliest time by requestId", () => {
    const at = "2026-12-21T10:00:00.000Z";
    const alpha = imageEntry("alpha", at);
    const beta = imageEntry("beta", at);

    expect(compareTimelineEntries(alpha, beta)).toBeLessThan(0);
    expect(compareTimelineEntries(beta, alpha)).toBeGreaterThan(0);
  });

  it("maps invalid or missing timestamps deterministically to epoch 0", () => {
    const invalid = messageEntry("bad", "user", "not-a-date", 0);
    const valid = messageEntry("good", "user", "2026-12-21T10:00:00.000Z", 1);
    const alsoInvalid = messageEntry("bad-2", "assistant", "", 2);

    expect(compareTimelineEntries(invalid, valid)).toBeLessThan(0);
    expect(compareTimelineEntries(valid, invalid)).toBeGreaterThan(0);
    expect(compareTimelineEntries(invalid, alsoInvalid)).toBeLessThan(0);
    expect(compareTimelineEntries(alsoInvalid, invalid)).toBeGreaterThan(0);
  });

  it("returns 0 for an identical entry", () => {
    const entry = messageEntry("same", "user", "2026-12-21T10:00:00.000Z", 0);
    expect(compareTimelineEntries(entry, entry)).toBe(0);
    const image = imageEntry("same", "2026-12-21T10:00:00.000Z");
    expect(compareTimelineEntries(image, image)).toBe(0);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  chatTimestamp,
  normalizeChatList,
  normalizeChatMessage,
  normalizeChatMessages,
  normalizeMetadata,
} from "@/lib/chat-normalize";

describe("normalizeMetadata", () => {
  it("parses a JSON string", () =>
    expect(normalizeMetadata('{"modelUsed":"m1","sources":[]}')).toEqual({
      modelUsed: "m1",
      sources: [],
    }));

  it("passes an object through", () =>
    expect(normalizeMetadata({ modelUsed: "m2" })).toEqual({ modelUsed: "m2" }));

  it("returns undefined for null or malformed JSON", () => {
    expect(normalizeMetadata(null)).toBeUndefined();
    expect(normalizeMetadata("{not json")).toBeUndefined();
  });

  it("drops a sources field that is not an array", () => {
    expect(normalizeMetadata({ modelUsed: "m3", sources: "junk" })).toEqual({
      modelUsed: "m3",
    });
  });
});

describe("normalizeChatMessage", () => {
  it("keeps content, role and parsed metadata", () => {
    const message = normalizeChatMessage({
      id: "m1",
      role: "assistant",
      content: "Ciao",
      metadata: '{"modelUsed":"m1"}',
      createdAt: "2026-11-03T10:00:00.000Z",
    });
    expect(message.metadata?.modelUsed).toBe("m1");
    expect(message.createdAt).toBe("2026-11-03T10:00:00.000Z");
    expect(message.status).toBeUndefined();
  });

  it("survives missing metadata and createdAt", () => {
    const message = normalizeChatMessage({ id: "m2", role: "user", content: "x" });
    expect(message.metadata).toBeUndefined();
    expect(chatTimestamp(message.createdAt)).toBe(0);
  });
});

describe("normalizeChatList", () => {
  it("accepts a legacy array", () =>
    expect(normalizeChatList([{ id: "c1", name: "A" }])).toEqual([
      { id: "c1", name: "A", model: null, providerId: null },
    ]));

  // The model fields default to null so a chat with no model is distinguishable
  // from a payload that predates them.
  it("unwraps the paginated envelope", () =>
    expect(normalizeChatList({ items: [{ id: "c2" }], nextCursor: null })).toEqual([
      { id: "c2", model: null, providerId: null },
    ]));

  it("keeps the model a chat answers with", () =>
    expect(
      normalizeChatList([{ id: "c3", providerId: "p1", model: "claude-sonnet-5" }])[0],
    ).toMatchObject({ providerId: "p1", model: "claude-sonnet-5" }));

  it("returns [] for junk", () => expect(normalizeChatList(null)).toEqual([]));
});

describe("chatTimestamp", () => {
  it("converts ISO strings", () =>
    expect(chatTimestamp("2026-11-03T10:00:00.000Z")).toBe(Date.parse("2026-11-03T10:00:00.000Z")));

  it("converts numbers and Date", () => {
    expect(chatTimestamp(1000)).toBe(1000);
    expect(chatTimestamp(new Date(2000))).toBe(2000);
  });

  it("maps the top-level attached document fields into metadata", () => {
    const message = normalizeChatMessage({
      id: "m1",
      role: "user",
      content: "Ciao",
      attachedDocumentId: "d1",
      attachedDocumentName: "Manuale.pdf",
      createdAt: "2026-11-03T10:00:00Z",
    });
    expect(message.metadata).toMatchObject({
      attachedDocumentId: "d1",
      attachedDocumentName: "Manuale.pdf",
      attachedDocumentIds: ["d1"],
      attachedDocumentNames: ["Manuale.pdf"],
    });
  });

  it("uses the attachedDocumentIds array when present (array wins)", () => {
    const message = normalizeChatMessage({
      id: "m2",
      role: "user",
      content: "Ciao",
      attachedDocumentId: "d1",
      attachedDocumentName: "A.pdf",
      attachedDocumentIds: ["d1", "d2"],
      attachedDocumentNames: ["A.pdf", null],
      createdAt: "2026-11-03T10:00:00Z",
    });
    expect(message.metadata).toMatchObject({
      attachedDocumentIds: ["d1", "d2"],
      attachedDocumentNames: ["A.pdf", null],
      // Legacy first-id fields stay populated.
      attachedDocumentId: "d1",
      attachedDocumentName: "A.pdf",
    });
  });

  it("normalizeChatMessages forwards the new top-level fields", () => {
    const [message] = normalizeChatMessages([
      {
        id: "m3",
        role: "user",
        content: "Ciao",
        attachedDocumentIds: ["d1", "d2"],
        attachedDocumentNames: ["A.pdf", "B.pdf"],
      },
    ]);
    expect(message?.metadata).toMatchObject({
      attachedDocumentIds: ["d1", "d2"],
      attachedDocumentNames: ["A.pdf", "B.pdf"],
      attachedDocumentId: "d1",
      attachedDocumentName: "A.pdf",
    });
  });
});

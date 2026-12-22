// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeChatSearchResults } from "@/lib/chat-search-normalize";

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chatId: "c1",
    chatTitle: "Chat",
    messageId: "m1",
    role: "user",
    snippet: "hello",
    createdAt: "2026-12-01T10:00:00.000Z",
    match: "content",
    ...overrides,
  };
}

describe("normalizeChatSearchResults", () => {
  it("unwraps the { results } envelope and preserves valid rows", () => {
    const content = row();
    const title = {
      chatId: "c2",
      chatTitle: "Titled chat",
      messageId: null,
      role: null,
      snippet: null,
      createdAt: "2026-12-01T11:00:00.000Z",
      match: "title",
    };

    expect(normalizeChatSearchResults({ results: [content, title] })).toEqual([content, title]);
  });

  it("accepts a bare array defensively", () => {
    const result = row();
    expect(normalizeChatSearchResults([result])).toEqual([result]);
  });

  it("drops non-object rows and rows with an invalid or missing match", () => {
    const valid = row();
    const raw = {
      results: [
        null,
        "not an object",
        ["array"],
        row({ match: "bogus" }),
        row({ match: undefined }),
        valid,
      ],
    };

    expect(normalizeChatSearchResults(raw)).toEqual([valid]);
  });

  it("coerces an unknown role to null", () => {
    const [result] = normalizeChatSearchResults({
      results: [row({ role: "admin" })],
    });
    expect(result?.role).toBeNull();
  });

  it("keeps the valid roles", () => {
    const results = normalizeChatSearchResults({
      results: [row({ role: "user" }), row({ role: "assistant" }), row({ role: "system" })],
    });
    expect(results.map((entry) => entry.role)).toEqual(["user", "assistant", "system"]);
  });

  it("coerces missing string fields to empty strings and nullable fields to null", () => {
    const [result] = normalizeChatSearchResults({
      results: [{ match: "title" }],
    });

    expect(result).toEqual({
      chatId: "",
      chatTitle: "",
      messageId: null,
      role: null,
      snippet: null,
      createdAt: "",
      match: "title",
    });
  });

  it("coerces non-string values in nullable fields to null", () => {
    const [result] = normalizeChatSearchResults({
      results: [row({ messageId: 42, snippet: { html: "<b>x</b>" } })],
    });
    expect(result?.messageId).toBeNull();
    expect(result?.snippet).toBeNull();
  });

  it("never throws on junk input", () => {
    expect(normalizeChatSearchResults(null)).toEqual([]);
    expect(normalizeChatSearchResults(undefined)).toEqual([]);
    expect(normalizeChatSearchResults("junk")).toEqual([]);
    expect(normalizeChatSearchResults(42)).toEqual([]);
    expect(normalizeChatSearchResults({ results: "nope" })).toEqual([]);
    expect(normalizeChatSearchResults({ items: [] })).toEqual([]);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Pure unit tests for extractChatIdFromEventData (20261014-wid-chat-reuse):
// the missing `chat` SSE case made the widget never capture the chatId the
// server announces at stream start — every question created a NEW chat row
// in the dashboard. The extractor feeds the case handler.

import { extractChatIdFromEventData } from "../widget/hooks/useWidgetChat";

describe("extractChatIdFromEventData (20261014-wid-chat-reuse)", () => {
  it("extracts a valid chatId string", () => {
    expect(extractChatIdFromEventData({ chatId: "cm-abc123" })).toBe("cm-abc123");
  });

  it("returns null for a MISSING chatId (status events, token events…)", () => {
    expect(extractChatIdFromEventData({ message: "rag-degraded" })).toBeNull();
  });

  it("returns null for EMPTY/whitespace chatId", () => {
    expect(extractChatIdFromEventData({ chatId: "" })).toBeNull();
  });

  it("returns null for non-string chatId (number/object/null data)", () => {
    expect(extractChatIdFromEventData({ chatId: 42 })).toBeNull();
    expect(extractChatIdFromEventData({ chatId: null })).toBeNull();
    expect(extractChatIdFromEventData(null)).toBeNull();
    expect(extractChatIdFromEventData(undefined)).toBeNull();
  });
});
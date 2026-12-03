// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  CHAT_DRAG_TYPE,
  carriesChat,
  chatDragPayload,
  planChatDrop,
  readDraggedChatId,
} from "@/lib/chat-drag";

describe("chat drag payload", () => {
  it("publishes the chat id under the private format", () => {
    expect(chatDragPayload("c1")).toEqual({ [CHAT_DRAG_TYPE]: "c1" });
  });

  it("recognises a conversation drag and ignores anything else", () => {
    expect(carriesChat({ types: [CHAT_DRAG_TYPE] })).toBe(true);
    expect(carriesChat({ types: ["text/plain"] })).toBe(false);
    expect(carriesChat(null)).toBe(false);
  });

  it("reads the id back and treats an empty payload as nothing", () => {
    expect(readDraggedChatId({ getData: () => "c1" })).toBe("c1");
    expect(readDraggedChatId({ getData: () => "" })).toBeNull();
    expect(readDraggedChatId(null)).toBeNull();
  });
});

describe("planChatDrop", () => {
  it("moves an unfiled chat into a folder", () => {
    expect(planChatDrop({ folderId: null, isPinned: false }, "f1")).toEqual({
      folderId: "f1",
      unpin: false,
    });
  });

  it("takes a filed chat out of its folder", () => {
    expect(planChatDrop({ folderId: "f1", isPinned: false }, null)).toEqual({
      folderId: null,
      unpin: false,
    });
  });

  it("sends nothing when the drop changes nothing", () => {
    expect(planChatDrop({ folderId: "f1", isPinned: false }, "f1")).toBeNull();
    expect(planChatDrop({ folderId: null, isPinned: false }, null)).toBeNull();
  });

  it("unpins a pinned chat dropped into a folder, so the move is visible", () => {
    expect(planChatDrop({ folderId: null, isPinned: true }, "f1")).toEqual({
      folderId: "f1",
      unpin: true,
    });
  });

  it("leaves a pinned unfiled chat alone when dropped on the unfiled area", () => {
    expect(planChatDrop({ folderId: null, isPinned: true }, null)).toBeNull();
  });
});

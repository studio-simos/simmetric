// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import type { ChatSummary } from "@/lib/chat-types";
import { filterChats, groupChats, sortChats } from "@/lib/group-threads";

const base = {
  workspaceId: "w1",
  createdAt: "2026-11-03T08:00:00.000Z",
  updatedAt: "2026-11-03T08:00:00.000Z",
};

const chats: ChatSummary[] = [
  { ...base, id: "today", name: "Oggi", updatedAt: "2026-11-03T10:00:00.000Z" },
  { ...base, id: "old", name: "Vecchia", updatedAt: "2026-10-01T10:00:00.000Z" },
];

describe("groupChats", () => {
  it("buckets ISO dates by day", () => {
    const groups = groupChats(chats, Date.parse("2026-11-03T12:00:00.000Z"));

    expect(groups[0]?.threads.map((chat) => chat.id)).toEqual(["today"]);
    expect(groups.at(-1)?.threads.map((chat) => chat.id)).toEqual(["old"]);
  });

  it("sorts newest first", () =>
    expect(sortChats(chats, "updated-desc").map((chat) => chat.id)).toEqual(["today", "old"]));

  it("filters by name", () =>
    expect(filterChats(chats, "vec").map((chat) => chat.id)).toEqual(["old"]));
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { isChatMissing } from "@/lib/chat-view-state";

describe("isChatMissing", () => {
  it("does not report a missing chat while the list is refetching", () => {
    expect(
      isChatMissing({
        threadId: "c2",
        chatsLoading: false,
        chatsFetching: true,
        chatsSuccess: true,
        chatFound: false,
      }),
    ).toBe(false);
  });

  it("reports a missing chat once the list has settled without it", () => {
    expect(
      isChatMissing({
        threadId: "c2",
        chatsLoading: false,
        chatsFetching: false,
        chatsSuccess: true,
        chatFound: false,
      }),
    ).toBe(true);
  });

  it("is never true without a thread id", () => {
    expect(
      isChatMissing({
        threadId: undefined,
        chatsLoading: false,
        chatsFetching: false,
        chatsSuccess: true,
        chatFound: false,
      }),
    ).toBe(false);
  });
});

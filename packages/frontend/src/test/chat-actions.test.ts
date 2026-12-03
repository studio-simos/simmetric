// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it, vi } from "vitest";

import { deleteChatAndLeave } from "@/lib/chat-actions";

describe("deleteChatAndLeave", () => {
  it("navigates only after a successful delete", async () => {
    const navigateHome = vi.fn();

    await expect(deleteChatAndLeave({ deleteChat: async () => {}, navigateHome })).resolves.toBe(
      true,
    );
    expect(navigateHome).toHaveBeenCalledTimes(1);
  });

  it("keeps the user on the chat when the delete fails", async () => {
    const navigateHome = vi.fn();

    await expect(
      deleteChatAndLeave({
        deleteChat: async () => {
          throw new Error("403");
        },
        navigateHome,
      }),
    ).resolves.toBe(false);
    expect(navigateHome).not.toHaveBeenCalled();
  });
});

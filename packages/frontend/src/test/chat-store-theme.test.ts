// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it } from "vitest";

import { useChatStore } from "@/lib/chat-store";

/**
 * Phase 256 (CR-01) — the persisted store is untrusted input.
 *
 * `PageActions` renders `THEME_ICONS[theme]` as a component. Before the merge
 * sanitised the value, an unknown stored theme produced `undefined`, the JSX
 * element threw, and the root error boundary replaced every page that shows
 * the header. `readStoredTheme` is the same sanitiser the boot script and the
 * Appearance panel use, so the store now agrees with them.
 */
const STORAGE_KEY = "simmetric-chat";

function persistTheme(theme: unknown): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { theme }, version: 0 }));
}

describe("chat store — persisted theme sanitisation", () => {
  beforeEach(() => {
    localStorage.clear();
    useChatStore.setState({ theme: "dark" });
  });

  it("resolves an unknown persisted theme to dark instead of leaving it undefined", async () => {
    persistTheme("neon");
    await useChatStore.persist.rehydrate();
    expect(useChatStore.getState().theme).toBe("dark");
  });

  it("resolves a null persisted theme to dark", async () => {
    persistTheme(null);
    await useChatStore.persist.rehydrate();
    expect(useChatStore.getState().theme).toBe("dark");
  });

  it("keeps a valid persisted theme untouched", async () => {
    persistTheme("hacker");
    await useChatStore.persist.rehydrate();
    expect(useChatStore.getState().theme).toBe("hacker");
  });

  it("keeps the system preference untouched", async () => {
    persistTheme("system");
    await useChatStore.persist.rehydrate();
    expect(useChatStore.getState().theme).toBe("system");
  });
});

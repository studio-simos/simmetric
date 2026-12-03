// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Quick 261116-prz — the pure decision layer for the configurable chat-memory
 * window (D-01 sliding from the last persisted message, D-02 session scope).
 *
 * Type-only import: the widget IIFE bundle has NO runtime dependency on
 * @simmetric-chat/shared (vite.widget.config.ts has no alias); `import type` is
 * erased by esbuild, so this file adds none either.
 *
 * Node-testable (jest testEnvironment "node", T-65-SC): the Preact hook cannot
 * render here, so the expiry decision and the scope mapping live in pure
 * functions the seam tests and the unit tests pin directly.
 */
import type { ChatMemoryMode } from "@simmetric-chat/shared";

export const CHAT_MEMORY_HOUR_MS = 60 * 60 * 1000;
export const CHAT_MEMORY_DAY_MS = 24 * CHAT_MEMORY_HOUR_MS;

export type ChatMemoryStorageScope = "local" | "session";

/** The two time-based modes' TTL arithmetic — module-private by design: the
 *  public contract is isChatMemoryExpired, not the millisecond math. */
const TTL_MS: Record<"hours" | "days", number> = {
  hours: CHAT_MEMORY_HOUR_MS,
  days: CHAT_MEMORY_DAY_MS,
};

/**
 * Has the cached conversation outlived the widget's window?
 *
 * - never/session: no automatic expiry (session dies with the tab instead).
 * - hours/days: expired when `savedAt + count * TTL <= now` — the boundary
 *   itself is expired, one millisecond earlier is not.
 * - A missing or non-finite `savedAt` (a conversation persisted BEFORE this
 *   feature) is NOT expired: the upgrade must never destroy an ongoing
 *   conversation; its window starts at the next persist.
 * - An invalid count falls back to 1 (the D-04 default), matching the shared
 *   resolveChatMemoryValue read path.
 */
export function isChatMemoryExpired(args: {
  mode: ChatMemoryMode;
  value: number | null;
  savedAt: number | null;
}): boolean {
  const { mode, value, savedAt } = args;
  if (mode !== "hours" && mode !== "days") return false;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return false;
  const count = typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : 1;
  return savedAt + count * TTL_MS[mode] <= Date.now();
}

/** D-02: "end of session" keeps the conversation in the parent page's
 *  sessionStorage; every other mode keeps today's durable localStorage. */
export function chatMemoryStorageScope(mode: ChatMemoryMode): ChatMemoryStorageScope {
  return mode === "session" ? "session" : "local";
}

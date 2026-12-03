// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { isPrivacyTargetLive, privacyWindowForMessage } from "@/lib/console-privacy-window";
import type { ChatMessage } from "@/lib/chat-types";

const at = (minutes: number) => `2026-11-08T10:${String(minutes).padStart(2, "0")}:00.000Z`;

const message = (id: string, role: ChatMessage["role"], minutes: number): ChatMessage => ({
  id,
  role,
  content: id,
  createdAt: at(minutes),
});

describe("privacyWindowForMessage", () => {
  it("opens a user turn at its own stamp and closes it where the next turn begins", () => {
    const user = message("u1", "user", 1);
    const answer = message("a1", "assistant", 2);
    const nextUser = message("u2", "user", 3);
    const nextAnswer = message("a2", "assistant", 4);
    expect(
      privacyWindowForMessage([user, answer, nextUser, nextAnswer], user),
    ).toEqual({ from: at(1), to: at(3) });
  });

  it("opens an assistant turn at the previous user stamp and closes it where the next turn begins", () => {
    const user = message("u1", "user", 1);
    const answer = message("a1", "assistant", 2);
    const nextUser = message("u2", "user", 3);
    const nextAnswer = message("a2", "assistant", 4);
    expect(
      privacyWindowForMessage([user, answer, nextUser, nextAnswer], answer),
    ).toEqual({ from: at(1), to: at(3) });
  });

  it("uses the nearest earlier user as the lower bound", () => {
    const firstUser = message("u1", "user", 1);
    const firstAnswer = message("a1", "assistant", 2);
    const secondUser = message("u2", "user", 3);
    const secondAnswer = message("a2", "assistant", 4);
    expect(
      privacyWindowForMessage([firstUser, firstAnswer, secondUser, secondAnswer], secondAnswer),
    ).toEqual({ from: at(3), to: null });
  });

  it("leaves the final turn open so the run it describes is never cut", () => {
    // The answer of a just-finished run carries an optimistic `createdAt`
    // (send time) that precedes every ledger row of the run. The final turn
    // must omit its upper bound instead of closing on that stamp.
    const user = message("u1", "user", 1);
    const answer = message("a1", "assistant", 2);
    expect(privacyWindowForMessage([user, answer], answer)).toEqual({ from: at(1), to: null });
    expect(privacyWindowForMessage([user, answer], user)).toEqual({ from: at(1), to: null });
  });

  it("leaves the missing side null for a lone user message", () => {
    const user = message("u1", "user", 1);
    expect(privacyWindowForMessage([user], user)).toEqual({ from: at(1), to: null });
  });

  it("leaves the missing side null for an assistant message with no prompt", () => {
    const assistant = message("a1", "assistant", 2);
    expect(privacyWindowForMessage([assistant], assistant)).toEqual({
      from: null,
      to: null,
    });
  });

  it("returns an empty window for a message id absent from the list", () => {
    const user = message("u1", "user", 1);
    const stranger = message("x1", "user", 9);
    expect(privacyWindowForMessage([user], stranger)).toEqual({ from: null, to: null });
  });

  it("does not mutate the input array", () => {
    const user = message("u1", "user", 1);
    const assistant = message("a1", "assistant", 2);
    const input = [user, assistant];
    const before = input.map((item) => item.id);

    privacyWindowForMessage(input, assistant);

    expect(input.map((item) => item.id)).toEqual(before);
    expect(input).toHaveLength(2);
  });
});

describe("isPrivacyTargetLive", () => {
  const user = message("u1", "user", 1);
  const answer = message("a1", "assistant", 2);
  const nextUser = message("u2", "user", 3);

  it("is live for the in-flight turn's user and assistant", () => {
    expect(isPrivacyTargetLive([user, answer], { messageId: user.id }, true)).toBe(true);
    expect(isPrivacyTargetLive([user, answer], { messageId: answer.id }, true)).toBe(true);
  });

  it("is not live for a historical badge while another turn streams", () => {
    // The streamed turn appended `nextUser` (+ its answer) after the historical pair.
    const thread = [user, answer, nextUser, message("a2", "assistant", 4)];
    expect(isPrivacyTargetLive(thread, { messageId: user.id }, true)).toBe(false);
    expect(isPrivacyTargetLive(thread, { messageId: answer.id }, true)).toBe(false);
    expect(isPrivacyTargetLive(thread, { messageId: nextUser.id }, true)).toBe(true);
  });

  it("is never live without streaming or a target", () => {
    expect(isPrivacyTargetLive([user], null, true)).toBe(false);
    expect(isPrivacyTargetLive([user], { messageId: user.id }, false)).toBe(false);
  });

  it("is not live for a target absent from the thread", () => {
    expect(isPrivacyTargetLive([user], { messageId: "x1" }, true)).toBe(false);
  });
});

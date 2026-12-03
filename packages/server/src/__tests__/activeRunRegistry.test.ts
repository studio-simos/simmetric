// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  __clearActiveRunsForTest,
  abortActiveRun,
  registerActiveRun,
  requestActiveRunAbort,
  unregisterActiveRun,
} from "../services/activeRunRegistry";

// Default null = single-instance mode. The cross-instance cases install a fake
// client below; a mocked-null default keeps the three original cases hermetic
// (no ioredis connection is attempted).
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

const { getRedis: mockGetRedis } = jest.requireMock("../services/redisService") as {
  getRedis: jest.Mock;
};

type MessageHandler = (pattern: string, channel: string, message: string) => void;

interface FakeSubscriber {
  handlers: Map<string, MessageHandler>;
  psubscribe: jest.Mock;
  disconnect: jest.Mock;
}

const subscribers: FakeSubscriber[] = [];
const publish = jest.fn();

function latestSubscriber(): FakeSubscriber {
  const subscriber = subscribers.at(-1);
  if (!subscriber) throw new Error("no subscriber was created");
  return subscriber;
}

function relay(userId: string): void {
  const handler = latestSubscriber().handlers.get("pmessage");
  if (!handler) throw new Error("no pmessage handler");
  handler("run:abort:*", "run:abort:chat-1", JSON.stringify({ userId }));
}

function fakeRedis(present: boolean) {
  if (!present) return null;
  return {
    publish,
    duplicate: () => {
      const handlers = new Map<string, MessageHandler>();
      const subscriber = {
        on: (event: string, handler: MessageHandler) => {
          handlers.set(event, handler);
          return subscriber;
        },
        psubscribe: jest.fn(async () => 1),
        disconnect: jest.fn(),
      };
      subscribers.push({
        handlers,
        psubscribe: subscriber.psubscribe,
        disconnect: subscriber.disconnect,
      });
      return subscriber;
    },
  };
}

beforeEach(() => {
  __clearActiveRunsForTest();
  subscribers.length = 0;
  publish.mockReset();
  publish.mockResolvedValue(1);
  mockGetRedis.mockReturnValue(fakeRedis(true));
});

describe("activeRunRegistry (in-process path)", () => {
  it("aborts the run for its owner", () => {
    const controller = new AbortController();
    registerActiveRun("chat-1", "user-1", controller);
    expect(controller.signal.aborted).toBe(false);

    expect(abortActiveRun("chat-1", "user-1")).toBe(true);
    expect(controller.signal.aborted).toBe(true);
  });

  it("does not abort another user's run", () => {
    const controller = new AbortController();
    registerActiveRun("chat-1", "user-1", controller);

    expect(abortActiveRun("chat-1", "user-2")).toBe(false);
    expect(controller.signal.aborted).toBe(false);
  });

  it("returns false with no active run and unregisters only the same controller", () => {
    expect(abortActiveRun("chat-x", "user-1")).toBe(false);

    const first = new AbortController();
    const second = new AbortController();
    registerActiveRun("chat-1", "user-1", first);
    registerActiveRun("chat-1", "user-1", second);

    // A late `res.close` from the first run must not remove the current one.
    unregisterActiveRun("chat-1", first);
    expect(abortActiveRun("chat-1", "user-1")).toBe(true);
    expect(second.signal.aborted).toBe(true);
  });
});

describe("activeRunRegistry (cross-instance bus)", () => {
  it("subscribes to the abort pattern as soon as a run is registered", () => {
    registerActiveRun("chat-1", "user-1", new AbortController());

    // Listening starts with the run, not with the first stop: a replica can
    // only be asked to stop a run it is already running.
    expect(subscribers).toHaveLength(1);
    expect(latestSubscriber().psubscribe).toHaveBeenCalledWith("run:abort:*");
  });

  it("publishes the stop when this replica does not hold the run", () => {
    expect(requestActiveRunAbort("chat-9", "user-1")).toBe("relayed");

    expect(publish).toHaveBeenCalledWith(
      "run:abort:chat-9",
      JSON.stringify({ userId: "user-1" }),
    );
  });

  it("aborts locally and publishes nothing when this replica owns the run", () => {
    const controller = new AbortController();
    registerActiveRun("chat-1", "user-1", controller);

    expect(requestActiveRunAbort("chat-1", "user-1")).toBe("aborted");
    expect(controller.signal.aborted).toBe(true);
    expect(publish).not.toHaveBeenCalled();
  });

  it("aborts on a relayed stop, but only for the run's owner", () => {
    const controller = new AbortController();
    registerActiveRun("chat-1", "user-1", controller);

    relay("user-2");
    expect(controller.signal.aborted).toBe(false);

    relay("user-1");
    expect(controller.signal.aborted).toBe(true);
  });

  it("ignores malformed payloads and messages on a foreign channel", () => {
    const controller = new AbortController();
    registerActiveRun("chat-1", "user-1", controller);
    const handler = latestSubscriber().handlers.get("pmessage");
    if (!handler) throw new Error("no pmessage handler");

    expect(() => handler("run:abort:*", "run:abort:chat-1", "not-json")).not.toThrow();
    expect(() => handler("run:abort:*", "run:abort:chat-1", JSON.stringify({ userId: 7 }))).not.toThrow();
    handler("run:abort:*", "sse:chat:chat-1", JSON.stringify({ userId: "user-1" }));

    expect(controller.signal.aborted).toBe(false);
  });

  it("stays local-only without Redis (single-instance path unchanged)", () => {
    mockGetRedis.mockReturnValue(null);

    expect(requestActiveRunAbort("chat-x", "user-1")).toBe("none");
    expect(publish).not.toHaveBeenCalled();
    expect(subscribers).toHaveLength(0);

    // The in-process abort still works, and it needs no bus.
    const controller = new AbortController();
    registerActiveRun("chat-1", "user-1", controller);
    expect(requestActiveRunAbort("chat-1", "user-1")).toBe("aborted");
    expect(controller.signal.aborted).toBe(true);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * cacheInvalidationBus unit tests.
 *
 * Covers: the topic-only publish, the Redis-null no-op, a swallowed publish
 * failure, one subscriber per process, dispatch, malformed payloads, unknown
 * topics, a throwing handler, and the test reset. Hermetic — no live Redis.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Default null = single-instance mode. The bus cases install a fake client
// below; a mocked-null default keeps the no-Redis case hermetic.
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

import {
  CACHE_INVALIDATION_CHANNEL,
  __resetCacheInvalidationBusForTest,
  ensureCacheInvalidationSubscriber,
  onCacheInvalidation,
  publishCacheInvalidation,
} from "../services/cacheInvalidationBus";
import { logger } from "../utils/logger";

const { getRedis: mockGetRedis } = jest.requireMock("../services/redisService") as {
  getRedis: jest.Mock;
};

type MessageHandler = (channel: string, message: string) => void;

interface FakeSubscriber {
  handlers: Map<string, MessageHandler>;
  subscribe: jest.Mock;
  disconnect: jest.Mock;
}

const subscribers: FakeSubscriber[] = [];
const publish = jest.fn();

function latestSubscriber(): FakeSubscriber {
  const subscriber = subscribers.at(-1);
  if (!subscriber) throw new Error("no subscriber was created");
  return subscriber;
}

function relay(topic: string): void {
  const handler = latestSubscriber().handlers.get("message");
  if (!handler) throw new Error("no message handler");
  handler(CACHE_INVALIDATION_CHANNEL, JSON.stringify({ topic }));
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
        subscribe: jest.fn(async () => 1),
        disconnect: jest.fn(),
      };
      subscribers.push({
        handlers,
        subscribe: subscriber.subscribe,
        disconnect: subscriber.disconnect,
      });
      return subscriber;
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetRedis.mockReturnValue(null);
  __resetCacheInvalidationBusForTest();
  subscribers.length = 0;
  publish.mockReset();
  publish.mockResolvedValue(1);
});

describe("cacheInvalidationBus (publish)", () => {
  it("publishes one topic-only payload on the shared channel", () => {
    mockGetRedis.mockReturnValue(fakeRedis(true));

    publishCacheInvalidation("test:topic-a");

    expect(publish).toHaveBeenCalledTimes(1);
    const call = publish.mock.calls[0] as [string, string];
    expect(call[0]).toBe(CACHE_INVALIDATION_CHANNEL);
    expect(JSON.parse(call[1])).toEqual({ topic: "test:topic-a" });
  });

  it("is a local no-op without Redis — no publish, no throw", () => {
    mockGetRedis.mockReturnValue(null);

    expect(() => publishCacheInvalidation("test:topic-b")).not.toThrow();
    expect(publish).not.toHaveBeenCalled();
    expect(subscribers).toHaveLength(0);
  });

  it("swallows a failed publish and logs at warn", async () => {
    mockGetRedis.mockReturnValue(fakeRedis(true));
    publish.mockRejectedValueOnce(new Error("redis down"));

    expect(() => publishCacheInvalidation("test:topic-c")).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    expect(logger.warn).toHaveBeenCalled();
  });
});

describe("cacheInvalidationBus (subscriber)", () => {
  it("duplicates and subscribes exactly once across repeated ensures", () => {
    mockGetRedis.mockReturnValue(fakeRedis(true));

    ensureCacheInvalidationSubscriber();
    ensureCacheInvalidationSubscriber();
    ensureCacheInvalidationSubscriber();

    expect(subscribers).toHaveLength(1);
    expect(latestSubscriber().subscribe).toHaveBeenCalledTimes(1);
    expect(latestSubscriber().subscribe).toHaveBeenCalledWith(CACHE_INVALIDATION_CHANNEL);
  });

  it("dispatches a well-formed message to the registered handler", () => {
    const handler = jest.fn();
    onCacheInvalidation("test:topic-d", handler);
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();

    relay("test:topic-d");

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("runs every handler registered for one topic", () => {
    const first = jest.fn();
    const second = jest.fn();
    onCacheInvalidation("test:topic-e", first);
    onCacheInvalidation("test:topic-e", second);
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();

    relay("test:topic-e");

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("ignores malformed payloads without throwing or dispatching", () => {
    const handler = jest.fn();
    onCacheInvalidation("test:topic-f", handler);
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();

    const messageHandler = latestSubscriber().handlers.get("message");
    if (!messageHandler) throw new Error("no message handler");
    const malformed = [
      "{not json",
      "null",
      "[]",
      "{}",
      JSON.stringify({ topic: 42 }),
      JSON.stringify({ topic: "" }),
    ];
    for (const message of malformed) {
      expect(() => messageHandler(CACHE_INVALIDATION_CHANNEL, message)).not.toThrow();
    }

    expect(handler).not.toHaveBeenCalled();
  });

  it("ignores a message for a topic with no registered handler", () => {
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();

    expect(() => relay("test:topic-unknown")).not.toThrow();

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("contains a throwing handler so the next handler still runs", () => {
    const boom = jest.fn(() => {
      throw new Error("boom");
    });
    const after = jest.fn();
    onCacheInvalidation("test:topic-g", boom);
    onCacheInvalidation("test:topic-g", after);
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();

    expect(() => relay("test:topic-g")).not.toThrow();

    expect(after).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();
  });

  it("disconnects on reset and a later ensure creates a new subscriber", () => {
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();
    const first = latestSubscriber();

    __resetCacheInvalidationBusForTest();
    expect(first.disconnect).toHaveBeenCalledTimes(1);

    ensureCacheInvalidationSubscriber();
    expect(subscribers).toHaveLength(2);
    expect(latestSubscriber()).not.toBe(first);
  });
});

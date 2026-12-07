// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The counter is module-level state, so every case boots a fresh module: the
 * update guard must never inherit a leaked stream from a previous test.
 */
async function load() {
  vi.resetModules();
  return import("@/lib/stream-activity");
}

describe("stream activity", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("starts inactive and one begin/end toggles the snapshot", async () => {
    const activity = await load();

    expect(activity.isStreamActive()).toBe(false);
    expect(activity.getStreamActivitySnapshot()).toBe(false);

    const end = activity.beginStreamActivity();
    expect(activity.isStreamActive()).toBe(true);
    expect(activity.getStreamActivitySnapshot()).toBe(true);

    end();
    expect(activity.isStreamActive()).toBe(false);
    expect(activity.getStreamActivitySnapshot()).toBe(false);
  });

  it("a double end decrements only once", async () => {
    const activity = await load();

    const end = activity.beginStreamActivity();
    end();
    end();
    end();

    expect(activity.isStreamActive()).toBe(false);
    expect(activity.getStreamActivitySnapshot()).toBe(false);
  });

  it("two concurrent streams require two ends", async () => {
    const activity = await load();

    const first = activity.beginStreamActivity();
    const second = activity.beginStreamActivity();

    first();
    expect(activity.isStreamActive()).toBe(true);
    // Calling the same handle again must not release the other stream.
    first();
    expect(activity.isStreamActive()).toBe(true);

    second();
    expect(activity.isStreamActive()).toBe(false);
  });

  it("notifies a subscriber on each transition and stops after unsubscribe", async () => {
    const activity = await load();
    const listener = vi.fn();
    const unsubscribe = activity.subscribeStreamActivity(listener);

    const end = activity.beginStreamActivity();
    expect(listener).toHaveBeenCalledTimes(1);

    end();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    activity.beginStreamActivity();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

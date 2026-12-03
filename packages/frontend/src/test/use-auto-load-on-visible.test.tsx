// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAutoLoadOnVisible } from "@/hooks/use-auto-load-on-visible";
import {
  FakeIntersectionObserver,
  installFakeIntersectionObserver,
} from "@/test/intersection-observer-mock";

function Sentinel({ onVisible, enabled }: { onVisible: () => void; enabled: boolean }) {
  const ref = useAutoLoadOnVisible(onVisible, enabled);
  return <div ref={ref} data-testid="sentinel" />;
}

beforeEach(() => {
  installFakeIntersectionObserver();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAutoLoadOnVisible", () => {
  it("observes the sentinel and fires when it becomes visible", () => {
    const onVisible = vi.fn();
    render(<Sentinel onVisible={onVisible} enabled />);

    const observer = FakeIntersectionObserver.latest();
    expect(observer.targets.has(screen.getByTestId("sentinel"))).toBe(true);
    expect(observer.options?.rootMargin).toBe("200px");

    observer.emit(true);
    expect(onVisible).toHaveBeenCalledTimes(1);

    // Leaving the viewport is not a trigger: only entering it is.
    observer.emit(false);
    expect(onVisible).toHaveBeenCalledTimes(1);
  });

  it("does not observe while disabled and re-arms when enabled again", () => {
    const onVisible = vi.fn();
    const { rerender } = render(<Sentinel onVisible={onVisible} enabled={false} />);

    expect(FakeIntersectionObserver.instances).toHaveLength(0);

    rerender(<Sentinel onVisible={onVisible} enabled />);
    const first = FakeIntersectionObserver.latest();
    first.emit(true);
    expect(onVisible).toHaveBeenCalledTimes(1);

    // The gate closes while the page is in flight: the observer is dropped, so
    // a second intersection cannot start a parallel fetch.
    rerender(<Sentinel onVisible={onVisible} enabled={false} />);
    expect(first.disconnected).toBe(true);

    // …and a fresh observe() after the page lands fires the initial batch even
    // though the sentinel never stopped being visible — that is what lets a
    // short page pull the next one instead of waiting for a scroll event.
    rerender(<Sentinel onVisible={onVisible} enabled />);
    const second = FakeIntersectionObserver.latest();
    expect(second).not.toBe(first);
    expect(second.targets.size).toBe(1);
  });

  it("stays inert without IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const onVisible = vi.fn();

    expect(() => render(<Sentinel onVisible={onVisible} enabled />)).not.toThrow();
    expect(onVisible).not.toHaveBeenCalled();
  });
});

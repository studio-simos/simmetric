// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * How far outside the viewport the sentinel starts counting as visible, so the
 * next page is already in flight by the time the user reaches the end.
 */
const DEFAULT_ROOT_MARGIN = "200px";

/**
 * Returns a callback ref for a sentinel element and calls `onVisible` each time
 * that element becomes visible. The sentinel usually wraps the "load more"
 * button: the button stays as the accessible, keyboard-reachable trigger and
 * the observer only saves the click.
 *
 * `root` is the viewport: a sentinel scrolled out of an ancestor scroll
 * container is clipped and therefore not intersecting, so the same hook works
 * for the chat history (the message pane scrolls) and for the sidebar list.
 *
 * The callback is held in a ref so a new closure every render does not rebuild
 * the observer. When `IntersectionObserver` is missing — jsdom, or a browser
 * old enough to predate it — the hook is inert and the button remains the only
 * path, which is also what every test exercises unless it stubs the observer.
 */
export function useAutoLoadOnVisible(
  onVisible: () => void,
  enabled: boolean,
  rootMargin: string = DEFAULT_ROOT_MARGIN,
): (node: HTMLElement | null) => void {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const onVisibleRef = useRef(onVisible);

  // A ref, not a dependency: changing the callback must not re-observe.
  useEffect(() => {
    onVisibleRef.current = onVisible;
  }, [onVisible]);

  const sentinelRef = useCallback((node: HTMLElement | null) => {
    setSentinel(node);
  }, []);

  useEffect(() => {
    // `enabled` also re-arms the observer after every page: the observer fires
    // once per intersection change, so a page that does not fill the viewport
    // needs a fresh observe() to fire again — and that is exactly what the
    // hasNextPage/isFetchingNextPage gate does.
    if (!enabled || sentinel === null) return;
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onVisibleRef.current();
      },
      { rootMargin },
    );
    observer.observe(sentinel);
    return () => {
      observer.disconnect();
    };
  }, [enabled, sentinel, rootMargin]);

  return sentinelRef;
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it } from "vitest";

import { useOnlineStatus } from "@/hooks/use-online-status";

let online = true;

beforeEach(() => {
  online = true;
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
});

afterEach(() => {
  Reflect.deleteProperty(window.navigator, "onLine");
});

function Probe() {
  return <span>{String(useOnlineStatus())}</span>;
}

it("follows the browser online and offline events", () => {
  const { result } = renderHook(() => useOnlineStatus());
  expect(result.current).toBe(true);

  online = false;
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
  expect(result.current).toBe(false);

  online = true;
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
  expect(result.current).toBe(true);
});

it("reports online on the server snapshot so hydration agrees", () => {
  // The browser is offline, but the server render cannot know that: the
  // constant `true` server snapshot is what keeps SSR and hydration in sync.
  online = false;
  expect(renderToString(<Probe />)).toBe("<span>true</span>");
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

import { useMounted } from "@/hooks/use-mounted";

function Probe() {
  return <span>{String(useMounted())}</span>;
}

it("is false during SSR and true after mount", () => {
  expect(renderToString(<Probe />)).toBe("<span>false</span>");

  const { result } = renderHook(() => useMounted());
  expect(result.current).toBe(true);
});

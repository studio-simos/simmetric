// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { routerBasepath, withBase } from "@/lib/base-path";

describe("routerBasepath", () => {
  it("leaves the root base alone", () => expect(routerBasepath("/")).toBe("/"));
  it("strips the trailing slash", () => expect(routerBasepath("/next/")).toBe("/next"));
  it("accepts a bare path", () => expect(routerBasepath("/next")).toBe("/next"));
});

describe("withBase", () => {
  it("leaves the root path at the root base", () => expect(withBase("/", "/")).toBe("/"));
  it("keeps the trailing slash for a root path under a base", () =>
    expect(withBase("/next/", "/")).toBe("/next/"));
  it("leaves a root-relative path alone at the root base", () =>
    expect(withBase("/", "/favicon.ico")).toBe("/favicon.ico"));
  it("prefixes a root-relative path with the base", () =>
    expect(withBase("/next/", "/favicon.ico")).toBe("/next/favicon.ico"));
  it("treats a bare base as if it had a trailing slash", () =>
    expect(withBase("/next", "/manifest.webmanifest")).toBe("/next/manifest.webmanifest"));
});

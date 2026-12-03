// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { buildDevProxy } from "@/lib/dev-proxy";

const WIDGET_KEY = "^/widget/";
const WIDGET_API_KEY = "^/api/(sessions|config|chat|lead)(/|$)";

describe("buildDevProxy", () => {
  it("keeps the widget rules ahead of the generic /api in insertion order", () => {
    expect(Object.keys(buildDevProxy("http://api", "http://widget"))).toEqual([
      "^/widget/",
      "^/api/(sessions|config|chat|lead)(/|$)",
      "/api",
      "/avatars",
      "/branding",
      "/webstudio",
    ]);
  });

  it("routes the widget rules to the widget target and the rest to the API", () => {
    const proxy = buildDevProxy("http://api", "http://widget");

    expect(proxy[WIDGET_KEY]?.target).toBe("http://widget");
    expect(proxy[WIDGET_API_KEY]?.target).toBe("http://widget");
    expect(proxy["/api"]?.target).toBe("http://api");
    expect(proxy["/avatars"]?.target).toBe("http://api");
    expect(proxy["/branding"]?.target).toBe("http://api");
    expect(proxy["/webstudio"]?.target).toBe("http://api");
  });

  it("leaves the SPA's /widgets surface alone", () => {
    const widgetPattern = new RegExp(WIDGET_KEY);

    expect(widgetPattern.test("/widgets")).toBe(false);
    expect(widgetPattern.test("/widget/abc")).toBe(true);
  });

  it("matches only the widget service API routes", () => {
    const pattern = new RegExp(WIDGET_API_KEY);

    expect(pattern.test("/api/chats")).toBe(false);
    expect(pattern.test("/api/chat")).toBe(true);
    expect(pattern.test("/api/sessions/1")).toBe(true);
  });

  it("sets changeOrigin on every entry", () => {
    const proxy = buildDevProxy("http://api", "http://widget");

    for (const entry of Object.values(proxy)) {
      expect(entry.changeOrigin).toBe(true);
    }
  });

  it("keeps TLS verification for a plain-http widget target", () => {
    const proxy = buildDevProxy("http://api", "http://widget");

    expect(proxy[WIDGET_KEY]?.secure).toBeUndefined();
    expect(proxy[WIDGET_API_KEY]?.secure).toBeUndefined();
  });

  it("skips TLS verification only for a self-signed https widget target", () => {
    const proxy = buildDevProxy("http://api", "https://localhost");

    expect(proxy[WIDGET_KEY]?.secure).toBe(false);
    expect(proxy[WIDGET_API_KEY]?.secure).toBe(false);
    // The backend target is untouched: its certificate story is its own.
    expect(proxy["/api"]?.secure).toBeUndefined();
  });

  it("skips TLS verification for the loopback aliases", () => {
    for (const target of ["https://127.0.0.1:8443", "https://[::1]:8443"]) {
      const proxy = buildDevProxy("http://api", target);

      expect(proxy[WIDGET_KEY]?.secure).toBe(false);
      expect(proxy[WIDGET_API_KEY]?.secure).toBe(false);
    }
  });

  it("keeps TLS verification for a remote https widget target", () => {
    const proxy = buildDevProxy("http://api", "https://widget.example.com");

    expect(proxy[WIDGET_KEY]?.secure).toBeUndefined();
    expect(proxy[WIDGET_API_KEY]?.secure).toBeUndefined();
  });
});

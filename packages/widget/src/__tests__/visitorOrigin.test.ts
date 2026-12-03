// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Quick 261117-fqz: the widget service decides what origin it may FORWARD as
 * X-Widget-Origin. These pins cover the "cannot decide" arms that keep every
 * embed working: opaque `Origin: null`, this service's own origin, an
 * unparseable referrer and a missing everything.
 */
import "./helpers/setupEnv";

import type { Request } from "express";
import { deriveVisitorOrigin, forwardedVisitorOrigin, normalizeOrigin } from "../utils/visitorOrigin";

const SELF_ORIGIN = "https://widget.example";

function makeReq(headers: Record<string, string | string[] | undefined>): Request {
  return {
    headers,
    protocol: "https",
    get: (name: string) => (name === "host" ? "widget.example" : undefined),
  } as unknown as Request;
}

describe("normalizeOrigin", () => {
  it("normalizes scheme/host case, default port, path, query, hash and trailing slash", () => {
    expect(normalizeOrigin("HTTPS://Customer.Example:443/path?q=1#h")).toBe(
      "https://customer.example",
    );
    expect(normalizeOrigin("http://localhost:3000/x")).toBe("http://localhost:3000");
  });

  it("rejects the opaque-origin literal, non-http(s), blanks and non-strings", () => {
    expect(normalizeOrigin("null")).toBeNull();
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
    expect(normalizeOrigin(42)).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
  });
});

describe("deriveVisitorOrigin", () => {
  it("derives the origin from a Referer carrying path and query", () => {
    const req = makeReq({ referer: "https://customer.example/page?utm=1" });
    expect(deriveVisitorOrigin(req)).toBe("https://customer.example");
  });

  it("canonicalizes an uppercase Referer with a default port", () => {
    const req = makeReq({ referer: "HTTPS://CUSTOMER.EXAMPLE:443/page" });
    expect(deriveVisitorOrigin(req)).toBe("https://customer.example");
  });

  it("returns null for the browser's opaque Origin: null", () => {
    const req = makeReq({ origin: "null" });
    expect(deriveVisitorOrigin(req)).toBeNull();
  });

  it("returns null when the Referer is the widget service's own origin", () => {
    const req = makeReq({ referer: `${SELF_ORIGIN}/widget/widget-1` });
    expect(deriveVisitorOrigin(req)).toBeNull();
  });

  it("returns null when the Origin is the widget service's own origin", () => {
    const req = makeReq({ origin: SELF_ORIGIN });
    expect(deriveVisitorOrigin(req)).toBeNull();
  });

  it("returns null when nothing usable is present", () => {
    expect(deriveVisitorOrigin(makeReq({}))).toBeNull();
  });

  it("returns null for a javascript: referrer", () => {
    expect(deriveVisitorOrigin(makeReq({ referer: "javascript:alert(1)" }))).toBeNull();
  });

  it("prefers the browser-set Referer over a non-null Origin", () => {
    const req = makeReq({
      referer: "https://customer.example/page",
      origin: "https://other.example",
    });
    expect(deriveVisitorOrigin(req)).toBe("https://customer.example");
  });
});

describe("forwardedVisitorOrigin", () => {
  it("falls back to the echoed X-Widget-Origin when the Referer is the self origin", () => {
    const req = makeReq({
      referer: `${SELF_ORIGIN}/widget/widget-1`,
      "x-widget-origin": "https://customer.example",
    });
    expect(forwardedVisitorOrigin(req)).toBe("https://customer.example");
  });

  it("prefers the browser-set Referer over the echoed header", () => {
    const req = makeReq({
      referer: "https://customer.example/page",
      "x-widget-origin": "https://evil.example",
    });
    expect(forwardedVisitorOrigin(req)).toBe("https://customer.example");
  });

  it("returns null when the echo is the self origin or unparseable", () => {
    expect(
      forwardedVisitorOrigin(makeReq({ "x-widget-origin": SELF_ORIGIN })),
    ).toBeNull();
    expect(
      forwardedVisitorOrigin(makeReq({ "x-widget-origin": "not a url" })),
    ).toBeNull();
  });

  it("returns null when nothing is present at all", () => {
    expect(forwardedVisitorOrigin(makeReq({}))).toBeNull();
  });
});

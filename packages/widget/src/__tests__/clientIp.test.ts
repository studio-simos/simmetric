// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Pure unit tests for resolveClientIp (20261014-ipfix): behind the multi-hop
// proxy chain (Cloudflare → Traefik → nginx → widget) req.ip collapses to the
// ingress for every visitor — resolveClientIp prefers CF-Connecting-IP and
// falls back to req.ip, byte-identical to pre-guard behavior.

import { resolveClientIp } from "../utils/clientIp";

function reqWith(headers: Record<string, unknown>, ip?: string) {
  return { headers, ip } as unknown as {
    headers: Record<string, string | string[] | undefined>;
    ip?: string;
  };
}

describe("resolveClientIp (20261014-ipfix)", () => {
  it("prefers CF-Connecting-IP when present", () => {
    expect(resolveClientIp(reqWith({ "cf-connecting-ip": "203.0.113.7" }, "10.0.3.2"))).toBe("203.0.113.7");
  });

  it("CF-Connecting-IP wins even when req.ip is set (ingress collapse)", () => {
    // THE production shape: req.ip = ingress for EVERY visitor; the header
    // carries the real visitor — it must win over req.ip.
    expect(
      resolveClientIp(reqWith({ "cf-connecting-ip": "198.51.100.23" }, "10.0.3.2")),
    ).toBe("198.51.100.23");
  });

  it("falls back to req.ip when the header is absent", () => {
    expect(resolveClientIp(reqWith({}, "10.0.3.2"))).toBe("10.0.3.2");
  });

  it("returns undefined when neither the header nor req.ip exist", () => {
    expect(resolveClientIp(reqWith({}, undefined))).toBeUndefined();
  });

  it("falls back to req.ip on garbage/implausible header values", () => {
    expect(
      resolveClientIp(reqWith({ "cf-connecting-ip": "not-an-ip; DROP TABLE" }, "10.0.3.2")),
    ).toBe("10.0.3.2");
    expect(resolveClientIp(reqWith({ "cf-connecting-ip": "   " }, "10.0.3.2"))).toBe("10.0.3.2");
    expect(
      resolveClientIp(reqWith({ "cf-connecting-ip": "203.0.113.7, 198.51.1.1" }, "10.0.3.2")),
    ).toBe("10.0.3.2"); // multi-value injection → implausible → fallback
  });

  it("accepts IPv6 values and trims whitespace", () => {
    expect(
      resolveClientIp(reqWith({ "cf-connecting-ip": "  2001:db8::1  " }, undefined)),
    ).toBe("2001:db8::1");
  });

  it("array-valued header takes the first element (standard list semantics)", () => {
    expect(
      resolveClientIp(reqWith({ "cf-connecting-ip": ["203.0.113.7", "1.1.1.1"] }, "10.0.3.2")),
    ).toBe("203.0.113.7");
  });
});
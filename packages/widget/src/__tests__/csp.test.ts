// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

jest.mock("../services/widgetApi", () => ({
  createSession: jest.fn(),
  getWidgetConfig: jest.fn(),
  validateSession: jest.fn(),
  incrementSessionCounters: jest.fn(),
}));

import request from "supertest";
import { createApp } from "../index";
import { getWidgetConfig } from "../services/widgetApi";
import { buildWidgetCsp, isPlainOrigin } from "../csp";

const mockedGetWidgetConfig = getWidgetConfig as jest.Mock;
const TEST_WIDGET_ID = "11111111-1111-4111-8111-111111111111";
const app = createApp();

const baseConfig = {
  id: TEST_WIDGET_ID,
  name: "x",
  isActive: true,
  workspaceId: "ws-1",
  primaryColor: "#000",
  botName: "bot",
  welcomeMessage: "",
  fallbackMessage: "",
};

beforeEach(() => {
  jest.clearAllMocks();
  mockedGetWidgetConfig.mockResolvedValue({
    ...baseConfig,
    allowedOrigins: ["https://tenant.example"],
  });
});

describe("buildWidgetCsp (Phase 252 / D-11)", () => {
  it("uses the explicit request origin and never the implicit keyword", () => {
    const csp = buildWidgetCsp("https://widget.example", null);
    expect(csp).toContain("default-src https://widget.example");
    expect(csp).not.toContain("'self'");
  });

  it("frame-ancestors includes the widget origin and the allowlist", () => {
    const csp = buildWidgetCsp("https://widget.example", [
      "https://tenant.example",
      " https://other.example ",
      "",
    ]);
    expect(csp).toContain(
      "frame-ancestors https://widget.example https://tenant.example https://other.example",
    );
  });

  it("an absent allowlist keeps the unrestricted embed (*), an empty one fails closed", () => {
    expect(buildWidgetCsp("https://widget.example", null)).toContain(
      "frame-ancestors *",
    );
    // The server emits [] only for a MALFORMED blob: never widen.
    expect(buildWidgetCsp("https://widget.example", [])).toContain(
      "frame-ancestors 'none'",
    );
  });

  it("drops an allowlist entry that is not a plain origin (no directive injection)", () => {
    const csp = buildWidgetCsp("https://widget.example", [
      "https://tenant.example",
      "https://evil.example; script-src *",
      "https://evil.example;upgrade-insecure-requests",
      "https://*.example.com",
      "https://evil.example/path",
    ]);
    expect(csp).toContain(
      "frame-ancestors https://widget.example https://tenant.example",
    );
    expect(csp).not.toContain("evil.example");
    // Nothing was injected as a new directive.
    expect(csp.split("; ").map((d) => d.trim().split(/\s+/)[0])).toEqual([
      "default-src",
      "script-src",
      "style-src",
      "img-src",
      "font-src",
      "connect-src",
      "frame-src",
      "base-uri",
      "object-src",
      "frame-ancestors",
    ]);
  });

  it("a configured list whose entries are all non-plain still fails closed", () => {
    expect(
      buildWidgetCsp("https://widget.example", ["https://evil.example;x"]),
    ).toContain("frame-ancestors 'none'");
  });

  it("isPlainOrigin accepts plain origins, ports and bracketed IPv6 only", () => {
    expect(isPlainOrigin("https://ok.example")).toBe(true);
    expect(isPlainOrigin("http://ok.example:8080")).toBe(true);
    expect(isPlainOrigin("https://[::1]:8443")).toBe(true);
    expect(isPlainOrigin("https://evil.example;x")).toBe(false);
    expect(isPlainOrigin("https://*.example.com")).toBe(false);
    expect(isPlainOrigin("https://ok.example/path")).toBe(false);
  });

  it("admits https images for configured logos/avatars", () => {
    expect(buildWidgetCsp("https://widget.example", [])).toContain(
      "img-src https://widget.example data: https:",
    );
  });

  it("emits each directive exactly once", () => {
    const directives = buildWidgetCsp("https://widget.example", []).split("; ");
    const names = directives.map((d) => d.trim().split(/\s+/)[0]);
    expect(new Set(names).size).toBe(names.length);
  });
});

/** The tokens of the `script-src` directive, in emission order. */
function scriptSrcTokens(policy: string): string[] {
  for (const directive of policy.split("; ")) {
    const tokens = directive.trim().split(/\s+/);
    if (tokens[0] === "script-src") return tokens.slice(1);
  }
  return [];
}

/**
 * Phase 260 (WIDGET-02). The emitted policy is already correct — the
 * production violation came from a script the edge injected into the loader
 * document (Cloudflare Web Analytics). This pin keeps `script-src` exact: the
 * widget's own request origin plus `'unsafe-inline'` for the contact form's
 * inheriting srcdoc frame, and nothing else. Every future widening goes red.
 */
describe("Phase 260 — script-src pin (WIDGET-02)", () => {
  it("pins script-src to the request origin alone when no allowlist is configured", () => {
    const policy = buildWidgetCsp("https://widget.example", null);
    expect(scriptSrcTokens(policy)).toEqual([
      "https://widget.example",
      "'unsafe-inline'",
    ]);
  });

  it("never leaks a configured embedder allowlist into script-src", () => {
    const policy = buildWidgetCsp("https://widget.example", [
      "https://tenant.example",
    ]);
    expect(scriptSrcTokens(policy)).toEqual([
      "https://widget.example",
      "'unsafe-inline'",
    ]);
  });

  it("the exact-token assertion rejects a widened script-src", () => {
    const policy = buildWidgetCsp("https://widget.example", [
      "https://tenant.example",
    ]);
    const widened = policy.replace(
      "script-src https://widget.example 'unsafe-inline'",
      "script-src https://widget.example 'unsafe-inline' https://static.cloudflareinsights.com",
    );
    // The splice must actually have applied, or the control proves nothing.
    expect(widened).not.toBe(policy);
    // This is the same assertion the two pins above make: it MUST fail for a
    // widened directive. Without this, a control that only compared strings
    // would stay green under the exact regression it is named after.
    expect(() =>
      expect(scriptSrcTokens(widened)).toEqual([
        "https://widget.example",
        "'unsafe-inline'",
      ]),
    ).toThrow();
  });

  it("emits no third-party analytics host and no wildcard source", () => {
    for (const allowed of [null, ["https://tenant.example"]]) {
      const policy = buildWidgetCsp("https://widget.example", allowed);
      expect(policy).not.toContain("cloudflareinsights");
      const tokens = scriptSrcTokens(policy);
      expect(tokens).not.toContain("*");
      expect(tokens).not.toContain("https:");
    }
  });
});

describe("GET /widget/:widgetId — CSP header", () => {
  it("emits the scoped policy with the request origin", async () => {
    const res = await request(app)
      .get(`/widget/${TEST_WIDGET_ID}`)
      .set("Host", "widget.example.com")
      .set("X-Forwarded-Proto", "https");

    const csp = res.headers["content-security-policy"] as string;
    expect(csp).toBeTruthy();
    expect(csp).toContain("https://widget.example.com");
    expect(csp).toContain(
      "frame-ancestors https://widget.example.com https://tenant.example",
    );
    expect(csp).not.toContain("'self'");
  });
});

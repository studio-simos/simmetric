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

jest.mock("../services/widgetConfigCache", () => ({
  peekCachedConfig: jest.fn(async () => undefined),
  peekMemoryConfig: jest.fn(() => undefined),
  loadWidgetConfigCached: jest.fn(),
  cacheConfig: jest.fn(),
  resolveConfigForLimiter: jest.fn(async () => null),
  bustWidgetConfig: jest.fn(async () => 0),
}));

import request from "supertest";
import { createApp } from "../index";
import { getWidgetConfig } from "../services/widgetApi";
import { loadWidgetConfigCached } from "../services/widgetConfigCache";

const mockedGetWidgetConfig = getWidgetConfig as jest.Mock;
const mockedLoadConfig = loadWidgetConfigCached as jest.Mock;
const app = createApp();

const baseConfig = {
  id: "widget-1",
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
  mockedLoadConfig.mockResolvedValue({
    ...baseConfig,
    allowedOrigins: ["https://tenant.example"],
  });
});

describe("per-widget CORS predicate (Phase 252 / S-251-12)", () => {
  it("reflects an allowlisted origin", async () => {
    const res = await request(app)
      .get("/api/config/11111111-1111-4111-8111-111111111111")
      .set("Origin", "https://tenant.example");
    expect(res.headers["access-control-allow-origin"]).toBe(
      "https://tenant.example",
    );
  });

  it("does not reflect an origin outside the allowlist", async () => {
    const res = await request(app)
      .get("/api/config/11111111-1111-4111-8111-111111111111")
      .set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers an allowlisted preflight with 204 before authentication", async () => {
    const res = await request(app)
      .options("/api/config/11111111-1111-4111-8111-111111111111")
      .set("Origin", "https://tenant.example")
      .set("Access-Control-Request-Method", "GET");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(
      "https://tenant.example",
    );
  });

  it("emits no CORS header without an Origin (same-origin navigation)", async () => {
    const res = await request(app).get("/api/config/11111111-1111-4111-8111-111111111111");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("reflects nothing when the widget allowlist is empty", async () => {
    mockedLoadConfig.mockResolvedValueOnce({ ...baseConfig, allowedOrigins: [] });
    const res = await request(app)
      .get("/api/config/11111111-1111-4111-8111-111111111111")
      .set("Origin", "https://tenant.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("keeps the sandboxed iframe's own API readable (opaque Origin: null)", async () => {
    // The iframe has no allow-same-origin: its fetches are cross-origin with
    // the literal `null`. The session token (not Origin) authorizes them.
    const res = await request(app)
      .post("/api/sessions")
      .set("Origin", "null")
      .send({});
    expect(res.headers["access-control-allow-origin"]).toBe("null");
  });

  it("never falls back to the query widgetId for a CORS decision", async () => {
    const res = await request(app)
      .get("/api/config/not-a-uuid?widgetId=11111111-1111-4111-8111-111111111111")
      .set("Origin", "https://tenant.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    // The route may resolve ITS path id, but the query id never drives a
    // CORS decision (and therefore never triggers its own config fetch).
    // Assert the actual fetch targets: the path id, and nothing else. A bare
    // `not.toHaveBeenCalled()` would be wrong here — the route legitimately
    // fetches by its own (invalid) path segment — and a single `calledWith`
    // negation alone cannot see a second, query-driven call.
    const fetchedIds = mockedLoadConfig.mock.calls.map((call) => call[0]);
    expect(fetchedIds).toEqual(["not-a-uuid"]);
  });
});

/** Access-Control-Allow-Headers as lowercase tokens (comma-separated). */
function allowedHeaderTokens(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
}

const preflightWidgetId = "11111111-1111-4111-8111-111111111111";

/**
 * Phase 260 (WIDGET-01). The shipped client sends `X-Widget-Origin` on
 * POST /api/sessions and POST /api/chat/:widgetId/stream (useWidgetChat.ts).
 * A request header outside Access-Control-Allow-Headers makes the browser
 * refuse the POST before it is sent, so the preflight is the gate that was
 * missing. The origin predicate is NOT under test here — only which request
 * headers a permitted caller may send.
 */
describe("Phase 260 — X-Widget-Origin preflight (WIDGET-01)", () => {
  it("admits X-Widget-Origin on OPTIONS /api/sessions from the opaque origin", async () => {
    const res = await request(app)
      .options("/api/sessions")
      .set("Origin", "null")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,x-widget-origin");

    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("null");
    expect(
      allowedHeaderTokens(res.headers["access-control-allow-headers"]),
    ).toContain("x-widget-origin");
  });

  it("admits X-Widget-Origin on OPTIONS /api/chat/:widgetId/stream (ownApi family)", async () => {
    const res = await request(app)
      .options(`/api/chat/${preflightWidgetId}/stream`)
      .set("Origin", "null")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,x-widget-origin");

    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("null");
    expect(
      allowedHeaderTokens(res.headers["access-control-allow-headers"]),
    ).toContain("x-widget-origin");
  });

  it("admits X-Widget-Origin on OPTIONS /api/config/:widgetId (buildWidgetCors family)", async () => {
    const res = await request(app)
      .options(`/api/config/${preflightWidgetId}`)
      .set("Origin", "https://tenant.example")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "content-type,x-widget-origin");

    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(
      "https://tenant.example",
    );
    expect(
      allowedHeaderTokens(res.headers["access-control-allow-headers"]),
    ).toContain("x-widget-origin");
  });

  it("still reflects no origin for a non-allowlisted origin", async () => {
    const res = await request(app)
      .options(`/api/config/${preflightWidgetId}`)
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "content-type,x-widget-origin");

    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

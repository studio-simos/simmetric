// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

jest.mock("axios", () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    get: jest.fn(),
    patch: jest.fn(),
  },
}));

import axios from "axios";
import {
  searchWidgetWorkspaces,
  getWidgetConfig,
  createSession,
  validateSession,
  submitLead,
} from "../services/widgetApi";

const mockedAxiosPost = axios.post as jest.Mock;
const mockedAxiosGet = axios.get as jest.Mock;

describe("searchWidgetWorkspaces", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("calls POST /api/internal/widget/search with correct body { query, widgetId, limit }", async () => {
    mockedAxiosPost.mockResolvedValue({
      data: { results: [{ chunkId: "c1", chunkText: "text", score: 0.9 }] },
    });

    await searchWidgetWorkspaces("hello world", "widget-123", null, 5);

    expect(mockedAxiosPost).toHaveBeenCalledTimes(1);
    const [url, body] = mockedAxiosPost.mock.calls[0];
    expect(url).toContain("/api/internal/widget/search");
    expect(body).toEqual({
      query: "hello world",
      widgetId: "widget-123",
      limit: 5,
    });
  });

  it("sends widgetId (NOT workspaceIds) in request body", async () => {
    mockedAxiosPost.mockResolvedValue({
      data: { results: [] },
    });

    await searchWidgetWorkspaces("test query", "widget-456", null);

    const body = mockedAxiosPost.mock.calls[0][1];
    // Must NOT contain workspaceIds -- server resolves from DB whitelist
    expect(body).not.toHaveProperty("workspaceIds");
    expect(body.widgetId).toBe("widget-456");
  });

  it("passes X-Api-Key header from env", async () => {
    mockedAxiosPost.mockResolvedValue({
      data: { results: [] },
    });

    await searchWidgetWorkspaces("test", "widget-789", null);

    const config = mockedAxiosPost.mock.calls[0][2];
    expect(config.headers["X-Api-Key"]).toBe("sk-test-widget-key");
  });

  it("uses 30s timeout", async () => {
    mockedAxiosPost.mockResolvedValue({
      data: { results: [] },
    });

    await searchWidgetWorkspaces("test", "widget-789", null);

    const config = mockedAxiosPost.mock.calls[0][2];
    expect(config.timeout).toBe(30000);
  });

  it("returns { results } from server response", async () => {
    const mockResults = [
      { chunkId: "c1", documentId: "d1", chunkText: "text 1", score: 0.9 },
      { chunkId: "c2", documentId: "d2", chunkText: "text 2", score: 0.7 },
    ];
    mockedAxiosPost.mockResolvedValue({
      data: { results: mockResults },
    });

    const result = await searchWidgetWorkspaces("test", "widget-789", null);

    expect(result).toEqual({ results: mockResults });
  });

  it("uses default limit of 10 when not specified", async () => {
    mockedAxiosPost.mockResolvedValue({
      data: { results: [] },
    });

    await searchWidgetWorkspaces("test", "widget-789", null);

    const body = mockedAxiosPost.mock.calls[0][1];
    expect(body.limit).toBe(10);
  });
});

const WIDGET_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

describe("getWidgetConfig", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("calls GET /api/internal/widget/{id}/config with the widget id", async () => {
    mockedAxiosGet.mockResolvedValue({
      data: { id: WIDGET_ID },
    });

    await getWidgetConfig(WIDGET_ID);

    expect(mockedAxiosGet).toHaveBeenCalledTimes(1);
    const [url] = mockedAxiosGet.mock.calls[0];
    expect(url).toContain(`/api/internal/widget/${WIDGET_ID}/config`);
  });

  it("rejects a non-UUID widget id before any request (252-09 hardening)", async () => {
    await expect(getWidgetConfig("widget-1")).rejects.toThrow("Invalid widget id");
    expect(mockedAxiosGet).not.toHaveBeenCalled();
  });

  it("passes X-Api-Key header from env", async () => {
    mockedAxiosGet.mockResolvedValue({
      data: { id: WIDGET_ID },
    });

    await getWidgetConfig(WIDGET_ID);

    const config = mockedAxiosGet.mock.calls[0][1];
    expect(config.headers["X-Api-Key"]).toBe("sk-test-widget-key");
  });

  it("returns the server response data", async () => {
    mockedAxiosGet.mockResolvedValue({
      data: { id: "w-1", workspaceId: "ws-1" },
    });

    const result = await getWidgetConfig(WIDGET_ID);

    expect(result).toEqual({ id: "w-1", workspaceId: "ws-1" });
  });
});

// Quick 261117-fqz: every internal call carries X-Widget-Origin when an origin
// is known and OMITS it when unknown (a missing header is the server's
// "cannot decide" arm, not a denial).
describe("visitor origin forwarding (quick 261117-fqz)", () => {
  const ORIGIN = "https://customer.example";

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("searchWidgetWorkspaces forwards X-Widget-Origin when known, omits it when null", async () => {
    mockedAxiosPost.mockResolvedValue({ data: { results: [] } });

    await searchWidgetWorkspaces("q", "widget-1", ORIGIN);
    expect(mockedAxiosPost.mock.calls[0][2].headers["X-Widget-Origin"]).toBe(ORIGIN);

    await searchWidgetWorkspaces("q", "widget-1", null);
    expect(mockedAxiosPost.mock.calls[1][2].headers).not.toHaveProperty("X-Widget-Origin");
  });

  it("createSession forwards X-Widget-Origin when known, omits it when null", async () => {
    mockedAxiosPost.mockResolvedValue({ data: { sessionToken: "t" } });

    await createSession("widget-1", "1.2.3.4", ORIGIN);
    expect(mockedAxiosPost.mock.calls[0][2].headers["X-Widget-Origin"]).toBe(ORIGIN);

    await createSession("widget-1", "1.2.3.4", null);
    expect(mockedAxiosPost.mock.calls[1][2].headers).not.toHaveProperty("X-Widget-Origin");
  });

  it("validateSession forwards X-Widget-Origin when known, omits it when null", async () => {
    mockedAxiosGet.mockResolvedValue({ data: { id: "s1" } });

    await validateSession("token", ORIGIN);
    expect(mockedAxiosGet.mock.calls[0][1].headers["X-Widget-Origin"]).toBe(ORIGIN);

    await validateSession("token", null);
    expect(mockedAxiosGet.mock.calls[1][1].headers).not.toHaveProperty("X-Widget-Origin");
  });

  it("submitLead forwards X-Widget-Origin when known, omits it when null", async () => {
    mockedAxiosPost.mockResolvedValue({ data: { id: "l1", email: "a@b.c", createdAt: "now" } });

    await submitLead("widget-1", "a@b.c", undefined, [], null, ORIGIN);
    expect(mockedAxiosPost.mock.calls[0][2].headers["X-Widget-Origin"]).toBe(ORIGIN);

    await submitLead("widget-1", "a@b.c", undefined, [], null, null);
    expect(mockedAxiosPost.mock.calls[1][2].headers).not.toHaveProperty("X-Widget-Origin");
  });

  it("getWidgetConfig forwards X-Widget-Origin only when passed", async () => {
    mockedAxiosGet.mockResolvedValue({ data: { id: "w-1" } });

    await getWidgetConfig(WIDGET_ID);
    expect(mockedAxiosGet.mock.calls[0][1].headers).not.toHaveProperty("X-Widget-Origin");

    await getWidgetConfig(WIDGET_ID, ORIGIN);
    expect(mockedAxiosGet.mock.calls[1][1].headers["X-Widget-Origin"]).toBe(ORIGIN);
  });
});
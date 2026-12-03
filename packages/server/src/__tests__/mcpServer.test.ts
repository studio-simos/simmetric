// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 150 — MCP-03 (Bearer auth + loopback fallback + IDOR principal).
 * Phase 250 — Streamable HTTP is the ONLY inbound MCP transport.
 *
 * Mounts the REAL `mountMCPServer` onto a fresh Express app and drives it over
 * a real `http.Server` with raw HTTP requests, so the SDK's
 * `NodeStreamableHTTPServerTransport` runs unmocked. `axios` is mocked so
 * `rag_query`'s collector call is deterministic; `prisma` is mocked for
 * `list_workspaces`.
 *
 * The transport is stateless (`sessionIdGenerator: undefined`): a single POST
 * is fully self-contained — no `initialize` handshake, no `Mcp-Session-Id`.
 * The Accept header is contractual: it must carry BOTH `application/json` and
 * `text/event-stream`, otherwise the transport answers 406.
 *
 * Auth behaviour under test:
 *  - MCP_API_KEY set  → Bearer token required on /api/mcp/mcp.
 *  - MCP_API_KEY unset → loopback (127.0.0.1/::1) allowed, remote 401,
 *    and a single `logger.warn` fires at mount time.
 *
 * IDOR principal (D-07): with MCP_API_KEY set, `list_workspaces` ignores
 * client `toolArgs.userId` and returns ALL non-deleted workspaces (admin
 * principal). With MCP_API_KEY unset (loopback), `toolArgs.userId` IS
 * honored.
 *
 * The legacy SSE surface (`GET /api/mcp/sse` + `POST /api/mcp/message`) was
 * removed in Phase 250; the single absence pin lives in the last describe.
 */
// @ts-nocheck
import "./helpers/setupEnv";

// Mock axios so rag_query's collector call is deterministic.
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn(() => Promise.resolve({ data: { results: [] } })) },
}));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: unknown) => where,
  };
});

// Use the REAL env module so clearEnvCache/getEnv drive the auth check. We
// manipulate process.env.MCP_API_KEY + call clearEnvCache() before each
// mount to re-parse. The setupEnv.ts fallback sets JWT_SECRET etc.
import { clearEnvCache } from "../config/env";

import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mountMCPServer } from "../agent/mcpServer";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

jest.setTimeout(15000);

// ─── helpers ──────────────────────────────────────────────────────────────

/** Both media types are required by the Streamable transport; a lone
 * `application/json` answers 406. */
const STREAMABLE_ACCEPT = "application/json, text/event-stream";

interface McpResponse {
  status: number;
  contentType: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: any;
}

/** Start an Express app on an ephemeral port; returns { server, url }. */
function startApp(app: express.Express): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
    server.on("error", reject);
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    // Forcefully drop any lingering keep-alive sockets so close() completes.
    // Node 18.2+: closeAllConnections(); fall back to destroying sockets.
    if (typeof (server as any).closeAllConnections === "function") {
      (server as any).closeAllConnections();
    }
    server.close(() => resolve());
    // Hard timeout: if sockets linger, resolve anyway.
    setTimeout(() => resolve(), 1000);
  });
}

/**
 * One raw HTTP request against the mounted app. POSTs default to the
 * Streamable contract headers (`Content-Type: application/json` +
 * `Accept: application/json, text/event-stream`); a caller-supplied header
 * overrides them (used by the 406 arm). The body is JSON-parsed when
 * possible and returned verbatim otherwise (the minimal harness 404 is
 * Express's finalhandler HTML).
 */
function requestMcp(
  url: string,
  opts: {
    method?: string;
    path: string;
    body?: unknown;
    headers?: Record<string, string>;
  },
): Promise<McpResponse> {
  const { method = "POST", path, body, headers = {} } = opts;
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${url}${path}`,
      {
        method,
        headers: {
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": payload.length,
                Accept: STREAMABLE_ACCEPT,
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
        });
        res.on("end", () => {
          let parsed: any = null;
          try {
            parsed = buf ? JSON.parse(buf) : null;
          } catch {
            parsed = buf;
          }
          resolve({
            status: res.statusCode ?? 0,
            contentType: res.headers["content-type"],
            headers: res.headers,
            body: parsed,
          });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Set or clear MCP_API_KEY in process.env + clear the env cache so getEnv() re-parses. */
function setMcpApiKey(value: string | undefined): void {
  if (value === undefined) delete process.env.MCP_API_KEY;
  else process.env.MCP_API_KEY = value;
  clearEnvCache();
}

// ─── shared setup/teardown ────────────────────────────────────────────────

async function mountFresh(): Promise<{
  app: express.Express;
  server: http.Server;
  url: string;
  warnSpy: jest.SpyInstance;
}> {
  const app = express();
  app.set("trust proxy", true);
  // The Streamable transport reads `req.body` (production mounts express.json
  // at index.ts:799) — the pre-250 SSE suite never needed it.
  app.use(express.json());
  const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => logger as any);
  mountMCPServer(app);
  const { server, url } = await startApp(app);
  return { app, server, url, warnSpy };
}

// ─── tests ────────────────────────────────────────────────────────────────

describe("MCP Streamable HTTP — stateless primary", () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    setMcpApiKey("streamable-test-250");
    const m = await mountFresh();
    server = m.server;
    url = m.url;
  });

  afterAll(async () => {
    await closeServer(server);
    setMcpApiKey(undefined);
  });

  it("POST tools/list → 200 application/json with both tools, no initialize handshake", async () => {
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { Authorization: "Bearer streamable-test-250" },
    });
    expect(r.status).toBe(200);
    expect(r.contentType).toContain("application/json");
    expect(r.body.jsonrpc).toBe("2.0");
    const names = r.body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(["rag_query", "list_workspaces"]);
  });

  it("two concurrent POSTs are independent — both 200 and no mcp-session-id response header", async () => {
    const post = (id: number) =>
      requestMcp(url, {
        path: "/api/mcp/mcp",
        body: { jsonrpc: "2.0", id, method: "tools/list" },
        headers: { Authorization: "Bearer streamable-test-250" },
      });
    const [a, b] = await Promise.all([post(10), post(11)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.headers["mcp-session-id"]).toBeUndefined();
    expect(b.headers["mcp-session-id"]).toBeUndefined();
    expect(a.body.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "rag_query",
      "list_workspaces",
    ]);
    expect(b.body.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "rag_query",
      "list_workspaces",
    ]);
  });

  it("POST with Accept missing text/event-stream → 406", async () => {
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 3, method: "tools/list" },
      headers: { Authorization: "Bearer streamable-test-250", Accept: "application/json" },
    });
    expect(r.status).toBe(406);
    expect(JSON.stringify(r.body)).toContain("text/event-stream");
  });
});

describe("MCP-03: auth — MCP_API_KEY set", () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    setMcpApiKey("test-secret-150");
    const m = await mountFresh();
    server = m.server;
    url = m.url;
  });

  afterAll(async () => {
    await closeServer(server);
    setMcpApiKey(undefined);
  });

  it("POST /api/mcp/mcp without Authorization → 401", async () => {
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(r.status).toBe(401);
    expect(String(r.body.error)).toContain("MCP_API_KEY");
  });

  it("POST /api/mcp/mcp with wrong token → 401", async () => {
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(r.status).toBe(401);
    expect(String(r.body.error)).toContain("MCP_API_KEY");
  });

  it("POST /api/mcp/mcp with correct token → 200 and both tools", async () => {
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { Authorization: "Bearer test-secret-150" },
    });
    expect(r.status).toBe(200);
    expect(r.body.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "rag_query",
      "list_workspaces",
    ]);
  });
});

describe("MCP-03: loopback fallback — MCP_API_KEY unset", () => {
  let server: http.Server;
  let url: string;
  let warnSpy: jest.SpyInstance;

  beforeAll(async () => {
    setMcpApiKey(undefined);
    const m = await mountFresh();
    server = m.server;
    url = m.url;
    warnSpy = m.warnSpy;
  });

  afterAll(async () => {
    warnSpy.mockRestore();
    await closeServer(server);
    setMcpApiKey(undefined);
  });

  it("emits a warn log at mount time about localhost-only mode", () => {
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("MCP_API_KEY not set"),
    );
  });

  it("loopback (127.0.0.1) POST → 200 and both tools", async () => {
    // Our server is bound to 127.0.0.1, so req.ip is loopback.
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(r.status).toBe(200);
    expect(r.body.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "rag_query",
      "list_workspaces",
    ]);
  });

  it("X-Forwarded-For cannot forge a remote client (nor demote a local one): header is ignored", async () => {
    // The loopback decision reads the SOCKET PEER, not `req.ip`. This harness
    // connects over loopback, so a forged X-Forwarded-For must change nothing:
    // the request stays authorized. A proxied (non-loopback) request can never
    // reach the authorized arm because its socket peer is not loopback
    // (automated security review, 2026-11-23).
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { "X-Forwarded-For": "203.0.113.5" },
    });
    expect(r.status).toBe(200);
    expect(r.body.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "rag_query",
      "list_workspaces",
    ]);
  });

  it("browser/DNS-rebinding: a non-allowlisted Origin is rejected with 403 on the loopback fallback", async () => {
    // MCP spec: a local server must validate Origin. No Origin would be a
    // non-browser client; an allowlisted one is the app's own frontend.
    // Anything else is refused before the transport sees it, independently of
    // whether the browser honours the CORS preflight.
    const r = await requestMcp(url, {
      path: "/api/mcp/mcp",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { Origin: "http://evil.example" },
    });
    expect(r.status).toBe(403);
    expect(String(r.body.error)).toContain("Origin not allowed");
  });
});

describe("MCP-03: IDOR principal (D-07) — list_workspaces", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    setMcpApiKey(undefined);
  });

  /**
   * `list_workspaces` is reached with a SINGLE stateless `tools/call` POST —
   * no initialize / notifications/initialized handshake is needed because the
   * transport's `sessionIdGenerator` is undefined. The assertion lives at the
   * prisma layer: in authenticated mode the `where` clause must NOT contain
   * the victim userId; in loopback mode it must.
   */

  it("authenticated mode (MCP_API_KEY set) — ignores toolArgs.userId, lists ALL workspaces", async () => {
    setMcpApiKey("idor-test-150");
    const m = await mountFresh();
    try {
      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([
        { id: "ws-all-1", name: "All Workspace 1", projectId: "p1" },
      ]);

      const r = await requestMcp(m.url, {
        path: "/api/mcp/mcp",
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "list_workspaces", arguments: { userId: "victim-uuid-123" } },
        },
        headers: { Authorization: "Bearer idor-test-150" },
      });
      expect(r.status).toBe(200);
      expect(r.body.result.content[0].text).toContain("ws-all-1");

      expect(prisma.workspace.findMany).toHaveBeenCalled();
      const whereArg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0]?.where;
      // Authenticated mode: where must NOT filter by the victim userId.
      expect(JSON.stringify(whereArg)).not.toContain("victim-uuid-123");
      // And it should be the admin-principal shape (deletedAt: null only).
      expect(whereArg).toEqual({ deletedAt: null });
    } finally {
      await closeServer(m.server);
      setMcpApiKey(undefined);
      (prisma.workspace.findMany as jest.Mock).mockReset();
    }
  });

  it("loopback mode (MCP_API_KEY unset) — honors toolArgs.userId", async () => {
    setMcpApiKey(undefined);
    const m = await mountFresh();
    try {
      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([
        { id: "ws-u1", name: "User WS", projectId: "p1" },
      ]);

      const r = await requestMcp(m.url, {
        path: "/api/mcp/mcp",
        body: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "list_workspaces", arguments: { userId: "user-loopback-1" } },
        },
      });
      expect(r.status).toBe(200);
      expect(r.body.result.content[0].text).toContain("ws-u1");

      expect(prisma.workspace.findMany).toHaveBeenCalled();
      const whereArg = (prisma.workspace.findMany as jest.Mock).mock.calls[0][0]?.where;
      // Loopback mode: where MUST reference the client-supplied userId.
      expect(JSON.stringify(whereArg)).toContain("user-loopback-1");
    } finally {
      await closeServer(m.server);
      setMcpApiKey(undefined);
      (prisma.workspace.findMany as jest.Mock).mockReset();
    }
  });

  // Automated security review 2026-11-23: an EMPTY `arguments` in loopback mode
  // reached the query builder with `userId: undefined`, which Prisma DROPS from
  // the `OR` filters — the arm then matched every workspace. The gate now fails
  // closed before any query is issued.
  it("loopback mode with `arguments: {}` → isError and NO query issued (fail-closed principal)", async () => {
    setMcpApiKey(undefined);
    const m = await mountFresh();
    try {
      (prisma.workspace.findMany as jest.Mock).mockResolvedValue([]);

      const r = await requestMcp(m.url, {
        path: "/api/mcp/mcp",
        body: {
          jsonrpc: "2.0",
          id: 21,
          method: "tools/call",
          params: { name: "list_workspaces", arguments: {} },
        },
      });
      expect(r.status).toBe(200);
      expect(r.body.result.isError).toBe(true);
      expect(String(r.body.result.content[0].text)).toContain("userId is required in loopback mode");
      expect(prisma.workspace.findMany).not.toHaveBeenCalled();
    } finally {
      await closeServer(m.server);
      setMcpApiKey(undefined);
      (prisma.workspace.findMany as jest.Mock).mockReset();
    }
  });

  // Review 250 WR-01: `arguments` is optional in the MCP schema. An absent
  // `arguments` must surface as this tool's own error result, not escape the
  // handler as a JSON-RPC InternalError. The destructure lives inside the
  // tool's `try` precisely so this arm answers 200 + isError.
  it("tools/call with no `arguments` → 200 and the tool's own error result, never a JSON-RPC error", async () => {
    setMcpApiKey("idor-test-150");
    const m = await mountFresh();
    try {
      const r = await requestMcp(m.url, {
        path: "/api/mcp/mcp",
        body: {
          jsonrpc: "2.0",
          id: 20,
          method: "tools/call",
          params: { name: "list_workspaces" },
        },
        headers: { Authorization: "Bearer idor-test-150" },
      });
      expect(r.status).toBe(200);
      expect(r.body.error).toBeUndefined();
      expect(r.body.result.isError).toBe(true);
      expect(String(r.body.result.content[0].text)).toMatch(/^Failed to list workspaces: /);
    } finally {
      await closeServer(m.server);
      setMcpApiKey(undefined);
    }
  });
});

// ─── The single absence pin (D-06) ────────────────────────────────────────

describe("MCP legacy SSE surface is gone", () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    setMcpApiKey(undefined);
    const m = await mountFresh();
    server = m.server;
    url = m.url;
  });

  afterAll(async () => {
    await closeServer(server);
    setMcpApiKey(undefined);
  });

  // D-06: this is the ONE place the "no legacy transport" rule is verified.
  // Status-only on purpose: the minimal harness mounts no catch-all, so the
  // 404 body is Express's finalhandler HTML, not the canonical JSON envelope.
  // What matters is that no handler serves the route any more.
  it.each([
    ["GET", "/api/mcp/sse"],
    ["POST", "/api/mcp/message"],
  ])("%s %s → 404 (route does not exist)", async (method, path) => {
    const r = await requestMcp(url, { method, path });
    expect(r.status).toBe(404);
  });
});

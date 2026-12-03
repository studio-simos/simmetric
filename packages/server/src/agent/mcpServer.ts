// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MCP Server — exposes the RAG search capability via the Model Context Protocol.
 *
 * External clients (like Cursor, VS Code, or other IDEs) can connect to this
 * MCP server to query the workspace knowledge base natively.
 *
 * Exposed tools:
 * - rag_query: Search a workspace's documents
 * - list_workspaces: List available workspaces for the authenticated user
 *
 * Transports:
 * - Streamable HTTP (stateless mode, primary): POST /api/mcp/mcp
 *   Each request is self-contained (MCP `2026-07-28` stateless core) — no
 *   initialize handshake, no Mcp-Session-Id, any instance can serve any
 *   request. `enableJsonResponse` keeps responses JSON-only so no SSE stream
 *   is held open behind load balancers. Streamable HTTP is the ONLY inbound
 *   MCP transport (the legacy SSE surface is gone).
 *
 * Uses the low-level Server class with proper schema imports from
 * `@modelcontextprotocol/core` (the v2 split-package home for schemas).
 */

import { Server } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { CallToolRequest, ListToolsResult } from "@modelcontextprotocol/server";
import type { Express, Request, Response } from "express";
import prisma from "../utils/prisma";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import axios from "axios";
import crypto from "crypto";

// MCP v2 (SEP-2549): cache hints for the cacheable `2026-07-28` results,
// keyed by operation. The SDK stamps `ttlMs` / `cacheScope` into the result
// `_meta` when the handler does not provide its own values. The tool list is
// static per deployment (workspace filtering happens at tools/call), so a
// 5-minute PUBLIC cache lets clients skip repeated tools/list round-trips
// without holding a stream open to observe changes.
const TOOLS_LIST_CACHE_HINT = { ttlMs: 300_000, cacheScope: "public" as const };

/**
 * MCP-03 (D-05 / D-06 / Phase 150): auth gate for the MCP server endpoints.
 *
 * - When `MCP_API_KEY` is set (non-empty): require
 *   `Authorization: Bearer <MCP_API_KEY>`. Missing/wrong → 401.
 * - When `MCP_API_KEY` is unset: allow loopback (127.0.0.1 / ::1 / IPv4-mapped
 *   ::ffff:127.0.0.1) only; non-loopback remote → 401. Preserves the local
 *   dev workflow (Cursor → localhost) without exposing an unauthenticated
 *   surface to the network.
 *
 * Returns a discriminated union so callers can `return` early on `!ok`.
 */
function mcpAuthCheck(req: Request): { ok: true } | { ok: false; status: number; message: string } {
  const apiKey = getEnv().MCP_API_KEY;
  if (apiKey && apiKey.length > 0) {
    const expected = `Bearer ${apiKey}`;
    // Phase 250 review WR-03: the shared secret is compared in constant time,
    // matching the `secretEquals` idiom the other bypass sites already use.
    // Length-mismatch short-circuits (timingSafeEqual throws on unequal buffers).
    const actual = Buffer.from(req.headers.authorization ?? "");
    const wanted = Buffer.from(expected);
    if (actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted)) {
      return { ok: true };
    }
    return { ok: false, status: 401, message: "Missing or invalid MCP_API_KEY" };
  }
  // MCP_API_KEY unset → loopback-only fallback (D-06).
  // The decision is made on the SOCKET PEER only — never on `req.ip`, which is
  // proxy-derived and therefore forgeable: with `trust proxy` enabled and the
  // server port reachable, a caller-supplied `X-Forwarded-For: 127.0.0.1` makes
  // `req.ip` look loopback and would bypass this gate (automated security
  // review, 2026-11-23). A TCP peer address cannot be set by the caller, so a
  // request arriving through nginx is never loopback: it gets the 401 below.
  const rawPeer = req.socket?.remoteAddress ?? "";
  const peer = rawPeer.startsWith("::ffff:") ? rawPeer.slice(7) : rawPeer;
  const isLoopback = peer === "127.0.0.1" || peer === "::1";
  if (isLoopback) {
    // Browser / DNS-rebinding defence (MCP spec: a local server must validate
    // the Origin). No Origin header = a non-browser client (Cursor, CLI, curl)
    // and stays allowed; an allowlisted frontend origin stays allowed; any
    // other Origin is rejected outright. The global CORS preflight already
    // blocks such a request, so this is defence in depth: the route's own
    // contract no longer depends on the browser enforcing CORS.
    const origin = req.headers.origin;
    if (origin && !getEnv().ALLOWED_ORIGINS.includes(origin)) {
      return {
        ok: false,
        status: 403,
        message: "Origin not allowed for the unauthenticated MCP fallback",
      };
    }
    return { ok: true };
  }
  return {
    ok: false,
    status: 401,
    message: "MCP_API_KEY not set — remote connections require authentication",
  };
}

/**
 * Create and configure the MCP server.
 */
function createMCPServer(): Server {
  const server = new Server(
    {
      name: "simmetric-chat-rag",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
      // MCP v2 (SEP-2549): cache hints for the cacheable 2026-07-28 results.
      // Applied when the handler result does not provide its own cache fields.
      cacheHints: {
        "tools/list": TOOLS_LIST_CACHE_HINT,
      },
    },
  );

  // Register the tool list handler. v2 typed form: string-key method +
  // typed request payload (replaces the v1 Zod-schema single-arg form).
  server.setRequestHandler("tools/list", async (): Promise<ListToolsResult> => {
    return {
      tools: [
        {
          name: "rag_query",
          description: "Search documents in a specific workspace. Returns relevant chunks with source citations.",
          inputSchema: {
            type: "object" as const,
            properties: {
              workspaceId: {
                type: "string",
                description: "The ID of the workspace to search in",
              },
              query: {
                type: "string",
                description: "The search query",
              },
              limit: {
                type: "number",
                description: "Maximum number of results (default: 5)",
              },
            },
            required: ["workspaceId", "query"],
          },
        },
        {
          name: "list_workspaces",
          description: "List all workspaces the authenticated user has access to.",
          inputSchema: {
            type: "object" as const,
            properties: {
              userId: {
                type: "string",
                description: "The user ID to list workspaces for",
              },
            },
            required: ["userId"],
          },
        },
      ],
    };
  });

  // Handle tool calls. v2 typed form: string-key method + typed request.
  server.setRequestHandler("tools/call", async (request: CallToolRequest) => {
    const { name, arguments: args } = request.params;
    // D-08: `arguments` is optional in CallToolRequestParams (`Record<string,
    // unknown> | undefined`). The non-null assertion below is a TYPE-only
    // bridge: at runtime an absent `arguments` stays `undefined`. Each tool
    // destructures it INSIDE its own `try`, so that case becomes that tool's
    // own error result ("Search failed: …" / "Failed to list workspaces: …")
    // rather than a TypeError escaping the handler and surfacing to the client
    // as a JSON-RPC InternalError (review 250 WR-01).
    const toolArgs: Record<string, unknown> = args!;

    switch (name) {
      case "rag_query": {
        const env = getEnv();

        try {
          const { workspaceId, query, limit = 5 } = toolArgs as { workspaceId?: string; query?: string; limit?: number };
          const response = await axios.post(`${env.COLLECTOR_URL}/api/ingest/query`, {
            query,
            workspaceId,
            limit,
            // quick 261027-kfn: the collector gates /ingest/query. A 401 lands
            // in the existing catch as a `Search failed: …` tool result.
          }, { timeout: 30000, headers: { "X-Collector-Secret": env.COLLECTOR_SECRET } });

          const results = response.data.results || [];
          const text = results.map((r: Record<string, unknown>) => {
            const meta = (r.metadata || {}) as Record<string, unknown>;
            return `[Source: ${meta.documentName || "Unknown"}${meta.pageNumber ? `, p.${meta.pageNumber}` : ""}]\n${meta.chunkText || ""}`;
          }).join("\n\n---\n\n");

          return {
            content: [{ type: "text", text: text || "No results found." }],
          };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text", text: `Search failed: ${message}` }],
            isError: true,
          };
        }
      }

      case "list_workspaces": {
        // MCP-03 (D-07 / Phase 150): IDOR mitigation. In authenticated mode
        // (MCP_API_KEY set), the MCP_API_KEY holder is an admin-level
        // integration principal — `toolArgs.userId` is IGNORED and ALL
        // non-deleted workspaces are listed. The client can no longer
        // impersonate arbitrary users by passing a spoofed `userId`.
        // In dev loopback mode (MCP_API_KEY unset), `toolArgs.userId` is
        // honored so local Cursor+session testing still filters to the
        // signed-in user's workspaces.
        const apiKey = getEnv().MCP_API_KEY;
        const authenticated = !!(apiKey && apiKey.length > 0);

        try {
          const { userId } = toolArgs as { userId?: string };
          // Fail closed in loopback mode. Prisma DROPS `undefined` filter
          // fields, so `OR: [{ project: { createdBy: undefined } },
          // { accessGrants: { some: { userId: undefined } } }]` degenerates to
          // an unscoped match (fail-open). The loopback arm honors the client
          // principal by design, so it requires one; the authenticated arm is
          // the admin platform principal and never consults it.
          if (!authenticated && (typeof userId !== "string" || userId.length === 0)) {
            return {
              content: [{ type: "text", text: "Failed to list workspaces: userId is required in loopback mode" }],
              isError: true,
            };
          }
          // Authenticated → admin principal: list ALL non-deleted workspaces.
          // Loopback → honor client userId (dev/testing only).
          const where: Record<string, unknown> = authenticated
            ? { deletedAt: null }
            : {
                deletedAt: null,
                OR: [
                  { project: { createdBy: userId } },
                  { accessGrants: { some: { userId } } },
                ],
              };

          const workspaces = await prisma.workspace.findMany({
            where,
            select: { id: true, name: true, projectId: true },
          });

          const text = workspaces.map((w: { name: string; id: string }) => `- ${w.name} (ID: ${w.id})`).join("\n") || "No workspaces found.";

          return {
            content: [{ type: "text", text }],
          };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text", text: `Failed to list workspaces: ${message}` }],
            isError: true,
          };
        }
      }

      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  });

  return server;
}

/**
 * Mount the MCP server onto the Express app.
 * Provides:
 * - POST /api/mcp/mcp — Streamable HTTP (stateless, MCP v2 primary)
 */
export function mountMCPServer(app: Express): void {
  // MCP-03 (D-06): emit ONE warn log at mount time when MCP_API_KEY is unset
  // so the operator is alerted that the MCP server is running in
  // unauthenticated localhost-only mode.
  if (!getEnv().MCP_API_KEY) {
    logger.warn("[mcp-server] MCP_API_KEY not set — MCP server running in unauthenticated localhost-only mode");
  }

  // ── v2 stateless Streamable HTTP ────────────────────────────────────────
  // Each POST is fully self-contained: a fresh `Server` + stateless
  // `NodeStreamableHTTPServerTransport` per request (sessionIdGenerator
  // undefined → no Mcp-Session-Id is issued or validated). Any server
  // instance can serve any request — no sticky sessions, no session store.
  // `enableJsonResponse: true` keeps responses as plain JSON (no SSE stream).
  app.post("/api/mcp/mcp", async (req: Request, res: Response) => {
    const auth = mcpAuthCheck(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.message });
      return;
    }

    // Phase 185: platform principal — the single bypass site for the MCP
    // surface, set only after the auth gate passes.
    req.tenantBypass = true;

    const server = createMCPServer();
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless (v2)
      enableJsonResponse: true,
    });
    res.on("close", () => {
      // Best-effort teardown; ignore errors — the transport/request ends here.
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      // Express has already parsed the body — pass it so the transport does
      // not attempt to re-read the consumed stream.
      await transport.handleRequest(req, res, req.body);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[mcp-server] Streamable HTTP request failed", { error: message });
      if (!res.headersSent) {
        res.status(500).json({ error: "MCP request failed" });
      }
    }
  });

  logger.info("[mcp-server] MCP server mounted at /api/mcp/mcp (stateless Streamable HTTP, v2)");
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 10 (D-135.a) — per-call actor header on MCP connections.
 *
 * Drives the REAL `connectMCPServer` registration path and invokes the skill
 * it registers. Only the MCP client is faked (the socket boundary). Pins:
 *   - `source: "plugin"` gets `X-WS-Actor` (signed) and the abort `signal`;
 *   - `source: "manual"` gets neither header nor a claim;
 *   - `Authorization` is never sent per-call (the SDK reserves and drops it);
 *   - a missing secret invents NO header (no weaker authorization fallback).
 */

import "../../__tests__/helpers/setupEnv";
import { createHmac } from "node:crypto";

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../../__tests__/helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("@modelcontextprotocol/client", () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    listTools: jest.fn().mockResolvedValue({
      tools: [
        { name: "ws_write_file", description: "Write a file", inputSchema: {} },
      ],
    }),
    close: jest.fn().mockResolvedValue(undefined),
    callTool: jest.fn().mockResolvedValue({
      content: [{ type: "text", text: "ok" }],
    }),
  })),
  SSEClientTransport: jest.fn().mockImplementation(() => ({ __kind: "sse" })),
  StreamableHTTPClientTransport: jest.fn().mockImplementation(() => ({ __kind: "streamable-http" })),
}));

const mockRegisteredSkills: Array<{
  name: string;
  execute: (params: unknown) => Promise<unknown>;
}> = [];
jest.mock("../skills", () => ({
  registerSkill: jest.fn((def: (typeof mockRegisteredSkills)[number]) => {
    mockRegisteredSkills.push(def);
  }),
  unregisterSkillsForConnection: jest.fn(),
}));

const mockGetEnv = jest.fn();
jest.mock("../../config/env", () => ({
  getEnv: (...args: unknown[]) => mockGetEnv(...args),
}));

jest.mock("../../services/licenseService", () => ({
  initLicense: jest.fn(),
  getLicenseInfo: jest.fn(() => ({ tier: "community" })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));
jest.mock("../../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../../services/oauthTokenLifecycle", () => ({
  decryptTokenBlob: jest.fn(),
  encryptTokenBlob: jest.fn(),
  refreshAccessToken: jest.fn(),
}));
jest.mock("../../services/oauthProviderRegistry", () => ({
  resolveProvider: jest.fn(),
  hasClientConfigured: jest.fn(),
  hasRowOAuthClientCredentials: jest.fn(() => false),
  resolveMcpClientCredentials: jest.fn(),
  resolveScopes: jest.fn(),
}));

import { Client } from "@modelcontextprotocol/client";
import prisma from "../../utils/prisma";
import { connectMCPServer } from "../mcpClient";

const SECRET = "c".repeat(40);

function baseEnv(overrides: Record<string, unknown> = {}) {
  return {
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    AGENT_MAX_TOOL_OUTPUT_LENGTH: 5000,
    WEBSTUDIO_AGENT_CLAIM_SECRET: SECRET,
    ...overrides,
  };
}

function connectionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    name: "webstudio",
    url: "http://127.0.0.1:3000/api/webstudio/agent/mcp",
    transportType: "sse",
    authType: "static",
    enabled: true,
    headers: "{}",
    projectId: null,
    workspaceId: "ws-1",
    organizationId: "org-1",
    source: "plugin",
    ...overrides,
  };
}

function lastSkill() {
  return mockRegisteredSkills[mockRegisteredSkills.length - 1]!;
}

async function connectAndGetCallTool(connection: Record<string, unknown>) {
  (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue(connection);
  await connectMCPServer(connection.id as string);
  const instances = (Client as jest.Mock).mock.results;
  return instances[instances.length - 1]!.value.callTool as jest.Mock;
}

function verifyClaim(claim: string, expected: Record<string, string>) {
  const [body = "", sig = ""] = claim.split(".");
  const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  const expectedSig = createHmac("sha256", SECRET)
    .update("ws-actor:" + body)
    .digest("base64url");
  expect(sig).toBe(expectedSig);
  expect(parsed.v).toBe(1);
  expect(parsed.userId).toBe(expected.userId);
  expect(parsed.workspaceId).toBe(expected.workspaceId);
  expect(parsed.chatId).toBe(expected.chatId);
  expect(parsed.runId).toBe(expected.runId);
}

describe("mcpClient — per-call actor header (D-135.a)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRegisteredSkills.length = 0;
    mockGetEnv.mockReturnValue(baseEnv());
  });

  it("source=plugin: sends a signed X-WS-Actor claim and forwards the signal", async () => {
    const connection = connectionRow({ id: "conn-plugin-1" });
    const callTool = await connectAndGetCallTool(connection);
    const signal = new AbortController().signal;

    await lastSkill().execute({
      workspaceId: "ws-1",
      userId: "u-1",
      chatId: "c-1",
      runId: "run-1",
      signal,
    });

    expect(callTool).toHaveBeenCalledTimes(1);
    const [args, options] = callTool.mock.calls[0];
    expect(args.name).toBe("ws_write_file");
    expect(options.signal).toBe(signal);
    expect(options.headers["X-WS-Actor"]).toEqual(expect.any(String));
    expect(options.headers.Authorization).toBeUndefined();
    verifyClaim(options.headers["X-WS-Actor"], {
      userId: "u-1",
      workspaceId: "ws-1",
      chatId: "c-1",
      runId: "run-1",
    });
  });

  it("source=manual: sends NO actor header (and still forwards the signal)", async () => {
    const connection = connectionRow({ id: "conn-manual-1", source: "manual" });
    const callTool = await connectAndGetCallTool(connection);
    const signal = new AbortController().signal;

    await lastSkill().execute({
      workspaceId: "ws-1",
      userId: "u-1",
      chatId: "c-1",
      runId: "run-1",
      signal,
    });

    const [, options] = callTool.mock.calls[0];
    expect(options.headers).toBeUndefined();
    expect(options.signal).toBe(signal);
  });

  it("never passes Authorization per-call, even for a plugin connection", async () => {
    const connection = connectionRow({ id: "conn-no-auth-1" });
    const callTool = await connectAndGetCallTool(connection);

    await lastSkill().execute({
      workspaceId: "ws-1",
      userId: "u-1",
      chatId: "c-1",
      runId: "run-1",
    });

    const [, options] = callTool.mock.calls[0];
    expect(options.headers.Authorization).toBeUndefined();
    expect(Object.keys(options.headers)).toEqual(["X-WS-Actor"]);
  });

  it("missing secret: invents NO header (the plugin answers ws_agent_unavailable)", async () => {
    mockGetEnv.mockReturnValue(baseEnv({ WEBSTUDIO_AGENT_CLAIM_SECRET: undefined }));
    const connection = connectionRow({ id: "conn-no-secret-1" });
    const callTool = await connectAndGetCallTool(connection);

    await lastSkill().execute({
      workspaceId: "ws-1",
      userId: "u-1",
      chatId: "c-1",
      runId: "run-1",
    });

    const [, options] = callTool.mock.calls[0];
    expect(options.headers).toBeUndefined();
  });

  it("missing runId: sends NO header (nothing to attribute the call to)", async () => {
    const connection = connectionRow({ id: "conn-no-run-1" });
    const callTool = await connectAndGetCallTool(connection);

    await lastSkill().execute({
      workspaceId: "ws-1",
      userId: "u-1",
      chatId: "c-1",
    });

    const [, options] = callTool.mock.calls[0];
    expect(options.headers).toBeUndefined();
  });
});

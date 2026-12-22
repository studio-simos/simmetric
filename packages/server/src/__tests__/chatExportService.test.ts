// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
/**
 * Unit tests for chatExportService — CSW-15 (Phase 159-01, D-07).
 *
 * Covers sanitizeFilename (pure function, 5 edge cases) + exportWorkspaceChats
 * (workspace-not-found + happy path) + exportSingleChat (workspace-not-found,
 * chat-not-found, happy path). Follows the postProcessingService.test.ts mock
 * pattern: jest.mock prisma + withSoftDelete, jest.mock parseMetadata.
 */

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    workspace: { findUnique: jest.fn() },
    chat: { findMany: jest.fn(), findFirst: jest.fn(), count: jest.fn() },
  },
  withSoftDelete: jest.fn((where: unknown) => where),
}));

jest.mock("../utils/parseMetadata", () => ({
  __esModule: true,
  parseMetadata: jest.fn(),
}));

jest.mock("../services/accessService", () => ({
  __esModule: true,
  chatAccessWhere: jest.fn(),
  canAccessChat: jest.fn(),
  resolveChatWorkspaceRole: jest.fn(),
}));

jest.mock("../services/eventLogService", () => ({
  __esModule: true,
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

import prisma, { withSoftDelete } from "../utils/prisma";
import { parseMetadata } from "../utils/parseMetadata";
import {
  chatAccessWhere,
  canAccessChat,
  resolveChatWorkspaceRole,
  type AccessContext,
} from "../services/accessService";
import { logEvent } from "../services/eventLogService";
import { sanitizeFilename, exportWorkspaceChats, exportSingleChat } from "../services/chatExportService";

const mockPrisma = prisma as unknown as {
  workspace: { findUnique: jest.Mock };
  chat: { findMany: jest.Mock; findFirst: jest.Mock; count: jest.Mock };
};
const mockWithSoftDelete = withSoftDelete as jest.Mock;
const mockParseMetadata = parseMetadata as jest.Mock;
const mockChatAccessWhere = chatAccessWhere as jest.Mock;
const mockCanAccessChat = canAccessChat as jest.Mock;
const mockResolveWorkspaceRole = resolveChatWorkspaceRole as jest.Mock;
const mockLogEvent = logEvent as jest.Mock;

const EXPECTED_MESSAGE_INCLUDE = {
  where: { deletedAt: null },
  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
};

const ctx = {
  actor: { userId: "user-1" },
  mode: "explicit",
  isAdmin: false,
  bypassAdmin: false,
  scope: { visibleUserIds: ["user-1"] },
} as unknown as AccessContext;

beforeEach(() => {
  jest.clearAllMocks();
  // Default: parseMetadata returns {} (no model)
  mockParseMetadata.mockReturnValue({});
  mockWithSoftDelete.mockImplementation((w: unknown) => w);
  mockChatAccessWhere.mockResolvedValue({ workspaceId: "ws-1", deletedAt: null });
  mockCanAccessChat.mockResolvedValue(true);
  mockResolveWorkspaceRole.mockResolvedValue("viewer");
  mockPrisma.chat.count.mockResolvedValue(0);
  mockLogEvent.mockResolvedValue(undefined);
});

describe("sanitizeFilename", () => {
  it("replaces spaces and special chars with underscores: 'hello world!' -> 'hello_world_'", () => {
    expect(sanitizeFilename("hello world!")).toBe("hello_world_");
  });

  it("returns empty string for empty input", () => {
    expect(sanitizeFilename("")).toBe("");
  });

  it("neutralizes path traversal: '../etc/passwd' -> no '..' in output", () => {
    const result = sanitizeFilename("../etc/passwd");
    expect(result).not.toContain("..");
    // "../etc/passwd" (13 chars): ..  /  etc / passwd → 2 dots + 2 slashes = 4 underscores
    expect(result).toBe("___etc_passwd");
  });

  it("replaces unicode chars with underscores", () => {
    const result = sanitizeFilename("日本語");
    // Each non-ASCII char becomes '_'
    expect(result).toBe("___");
  });

  it("truncates to 50 characters", () => {
    const result = sanitizeFilename("a".repeat(100));
    expect(result.length).toBe(50);
    expect(result).toBe("a".repeat(50));
  });
});

describe("exportWorkspaceChats", () => {
  it("throws 'Workspace not found' when workspace.findUnique returns null", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue(null);

    await expect(exportWorkspaceChats("ws-missing", ctx)).rejects.toThrow("Workspace not found");
    expect(mockPrisma.chat.findMany).not.toHaveBeenCalled();
  });

  it("throws 'Workspace not found' when the caller has no workspace role and no visible chats", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "Secret Workspace" });
    mockResolveWorkspaceRole.mockResolvedValue(null);
    mockChatAccessWhere.mockResolvedValue({
      workspaceId: "ws-1",
      deletedAt: null,
      createdBy: { in: ["user-1"] },
    });
    mockPrisma.chat.count.mockResolvedValue(0);

    await expect(exportWorkspaceChats("ws-1", ctx)).rejects.toThrow("Workspace not found");
    expect(mockPrisma.chat.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.chat.count).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1", deletedAt: null, createdBy: { in: ["user-1"] } },
    });
  });

  it("creator-scoped caller with visible chats still exports (chatList parity)", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "Shared Workspace" });
    mockResolveWorkspaceRole.mockResolvedValue(null);
    mockChatAccessWhere.mockResolvedValue({
      workspaceId: "ws-1",
      deletedAt: null,
      createdBy: { in: ["user-1"] },
    });
    mockPrisma.chat.count.mockResolvedValue(1);
    mockPrisma.chat.findMany.mockResolvedValue([]);

    const result = await exportWorkspaceChats("ws-1", ctx);

    expect(result.workspace.name).toBe("Shared Workspace");
    expect(result.chats).toEqual([]);
    expect(mockPrisma.chat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-1", deletedAt: null, createdBy: { in: ["user-1"] } },
      }),
    );
  });

  it("happy path: returns ChatExportData with workspace name + mapped chats", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "My Workspace" });
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const updatedAt = new Date("2026-01-02T00:00:00Z");
    const msgDate = new Date("2026-01-01T01:00:00Z");
    mockPrisma.chat.findMany.mockResolvedValue([
      {
        id: "chat-1",
        name: "Chat One",
        folder: { name: "Folder A" },
        createdAt,
        updatedAt,
        messages: [
          { role: "user", content: "Hello", createdAt: msgDate, metadata: null },
          { role: "assistant", content: "Hi there", createdAt: msgDate, metadata: '{"model":"gpt-4"}' },
        ],
      },
    ]);
    mockParseMetadata.mockImplementationOnce(() => ({})).mockImplementationOnce(() => ({ model: "gpt-4" }));

    const result = await exportWorkspaceChats("ws-1", ctx);

    expect(result.version).toBe("1.0");
    expect(result.workspace.name).toBe("My Workspace");
    expect(result.chats).toHaveLength(1);
    expect(result.chats[0].title).toBe("Chat One");
    expect(result.chats[0].folderName).toBe("Folder A");
    expect(result.chats[0].messages).toHaveLength(2);
    expect(result.chats[0].messages[0].role).toBe("user");
    expect(result.chats[0].messages[0].content).toBe("Hello");
    expect(result.chats[0].messages[1].model).toBe("gpt-4");
    // Phase 274 (D-04): the workspace export filters through chatAccessWhere.
    expect(mockChatAccessWhere).toHaveBeenCalledWith(ctx, "ws-1");
    expect(mockPrisma.chat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws-1", deletedAt: null } }),
    );
  });
});

describe("exportSingleChat", () => {
  it("throws 'Workspace not found' when workspace.findUnique returns null", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue(null);

    await expect(exportSingleChat("ws-missing", "chat-1", ctx)).rejects.toThrow("Workspace not found");
    expect(mockPrisma.chat.findFirst).not.toHaveBeenCalled();
  });

  it("throws 'Chat not found' when chat.findFirst returns null", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findFirst.mockResolvedValue(null);

    await expect(exportSingleChat("ws-1", "chat-missing", ctx)).rejects.toThrow("Chat not found");
  });

  it("throws 'Chat not found' when canAccessChat denies the chat (non-enumerating)", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findFirst.mockResolvedValue({
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "someone-else",
      deletedAt: null,
      name: "Foreign Chat",
      folder: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
      messages: [],
    });
    mockCanAccessChat.mockResolvedValue(false);

    await expect(exportSingleChat("ws-1", "chat-1", ctx)).rejects.toThrow("Chat not found");
    expect(mockCanAccessChat).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ id: "chat-1", createdBy: "someone-else" }),
      "ws-1",
    );
  });

  it("happy path: returns ChatExportData with a single chat", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const updatedAt = new Date("2026-01-02T00:00:00Z");
    const msgDate = new Date("2026-01-01T01:00:00Z");
    const chatRow = {
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-1",
      deletedAt: null,
      name: "Solo Chat",
      folder: null,
      createdAt,
      updatedAt,
      messages: [
        { role: "user", content: "Test", createdAt: msgDate, metadata: null },
      ],
    };
    mockPrisma.chat.findFirst.mockResolvedValue(chatRow);

    const result = await exportSingleChat("ws-1", "chat-1", ctx);

    expect(result.chats).toHaveLength(1);
    expect(result.chats[0].title).toBe("Solo Chat");
    expect(result.chats[0].folderName).toBeNull();
    expect(result.chats[0].messages).toHaveLength(1);
    expect(result.chats[0].messages[0].role).toBe("user");
    expect(result.chats[0].messages[0].model).toBeNull();
    // Phase 274 (D-04): single-chat export checks canAccessChat on the full row.
    expect(mockCanAccessChat).toHaveBeenCalledWith(ctx, chatRow, "ws-1");
    const lookup = mockPrisma.chat.findFirst.mock.calls[0][0];
    expect(lookup.select).toBeUndefined();
  });
});

describe("EXP-04 — soft-deleted message exclusion, deterministic order and counts-only audit", () => {
  const createdAt = new Date("2026-01-01T00:00:00Z");
  const updatedAt = new Date("2026-01-02T00:00:00Z");
  const msgDate = new Date("2026-01-01T01:00:00Z");

  function workspaceChatRow() {
    return {
      id: "chat-1",
      name: "Private Chat Title",
      folder: null,
      createdAt,
      updatedAt,
      messages: [
        { role: "user", content: "Secret user message", createdAt: msgDate, metadata: null },
        { role: "assistant", content: "Secret assistant reply", createdAt: msgDate, metadata: null },
      ],
    };
  }

  function singleChatRow() {
    return {
      id: "chat-1",
      workspaceId: "ws-1",
      createdBy: "user-1",
      deletedAt: null,
      name: "Private Chat Title",
      folder: null,
      createdAt,
      updatedAt,
      messages: [
        { role: "user", content: "Secret user message", createdAt: msgDate, metadata: null },
        { role: "assistant", content: "Secret assistant reply", createdAt: msgDate, metadata: null },
      ],
    };
  }

  it("workspace export queries messages with deletedAt null and createdAt/id orderBy", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findMany.mockResolvedValue([]);

    await exportWorkspaceChats("ws-1", ctx);

    expect(mockPrisma.chat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({ messages: EXPECTED_MESSAGE_INCLUDE }),
      }),
    );
  });

  it("single-chat export queries messages with deletedAt null and createdAt/id orderBy", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findFirst.mockResolvedValue(singleChatRow());

    await exportSingleChat("ws-1", "chat-1", ctx);

    expect(mockPrisma.chat.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({ messages: EXPECTED_MESSAGE_INCLUDE }),
      }),
    );
  });

  it("workspace export logs chat.exported with exact counts-only metadata and no title/content", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findMany.mockResolvedValue([workspaceChatRow()]);

    const result = await exportWorkspaceChats("ws-1", ctx);

    expect(result.chats[0].messages).toHaveLength(2);
    expect(mockLogEvent).toHaveBeenCalledTimes(1);
    expect(mockLogEvent).toHaveBeenCalledWith("chat", "ws-1", "chat.exported", "user-1", {
      chatCount: 1,
      messageCount: 2,
    });
    const metadata = mockLogEvent.mock.calls[0][4];
    expect(Object.keys(metadata).sort()).toEqual(["chatCount", "messageCount"]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("Private Chat Title");
    expect(serialized).not.toContain("Secret user message");
    expect(serialized).not.toContain("Secret assistant reply");
  });

  it("single-chat export logs chat.exported with exact counts-only metadata and no title/content", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findFirst.mockResolvedValue(singleChatRow());

    const result = await exportSingleChat("ws-1", "chat-1", ctx);

    expect(result.chats[0].messages).toHaveLength(2);
    expect(mockLogEvent).toHaveBeenCalledTimes(1);
    expect(mockLogEvent).toHaveBeenCalledWith("chat", "chat-1", "chat.exported", "user-1", {
      chatCount: 1,
      messageCount: 2,
    });
    const metadata = mockLogEvent.mock.calls[0][4];
    expect(Object.keys(metadata).sort()).toEqual(["chatCount", "messageCount"]);
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("Private Chat Title");
    expect(serialized).not.toContain("Secret user message");
    expect(serialized).not.toContain("Secret assistant reply");
  });

  it("error paths do not log chat.exported (workspace missing, no visible chats, chat missing, access denied)", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValueOnce(null);
    await expect(exportWorkspaceChats("ws-missing", ctx)).rejects.toThrow("Workspace not found");

    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockResolveWorkspaceRole.mockResolvedValue(null);
    mockPrisma.chat.count.mockResolvedValue(0);
    await expect(exportWorkspaceChats("ws-1", ctx)).rejects.toThrow("Workspace not found");

    mockPrisma.workspace.findUnique.mockResolvedValue(null);
    await expect(exportSingleChat("ws-missing", "chat-1", ctx)).rejects.toThrow("Workspace not found");

    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findFirst.mockResolvedValue(null);
    await expect(exportSingleChat("ws-1", "chat-missing", ctx)).rejects.toThrow("Chat not found");

    mockPrisma.chat.findFirst.mockResolvedValue(singleChatRow());
    mockCanAccessChat.mockResolvedValue(false);
    await expect(exportSingleChat("ws-1", "chat-1", ctx)).rejects.toThrow("Chat not found");

    expect(mockLogEvent).not.toHaveBeenCalled();
  });

  it("is read-only and repeatable: two exports return equivalent chats and each logs its own counts", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "WS" });
    mockPrisma.chat.findMany.mockResolvedValue([workspaceChatRow()]);

    const first = await exportWorkspaceChats("ws-1", ctx);
    const second = await exportWorkspaceChats("ws-1", ctx);

    expect(Object.keys(first).sort()).toEqual(Object.keys(second).sort());
    expect(first.version).toBe(second.version);
    expect(first.workspace).toEqual(second.workspace);
    expect(first.chats).toEqual(second.chats);
    for (const key of Object.keys(first)) {
      if (key === "exportDate") continue;
      expect(first[key as keyof typeof first]).toEqual(second[key as keyof typeof second]);
    }
    expect(mockLogEvent).toHaveBeenCalledTimes(2);
    expect(mockLogEvent).toHaveBeenNthCalledWith(1, "chat", "ws-1", "chat.exported", "user-1", {
      chatCount: 1,
      messageCount: 2,
    });
    expect(mockLogEvent).toHaveBeenNthCalledWith(2, "chat", "ws-1", "chat.exported", "user-1", {
      chatCount: 1,
      messageCount: 2,
    });
  });

  it("empty workspace export remains a valid file with chats: [] and logs zero counts", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ name: "Empty WS" });
    mockPrisma.chat.findMany.mockResolvedValue([]);

    const result = await exportWorkspaceChats("ws-1", ctx);

    expect(result.version).toBe("1.0");
    expect(result.chats).toEqual([]);
    expect(mockLogEvent).toHaveBeenCalledWith("chat", "ws-1", "chat.exported", "user-1", {
      chatCount: 0,
      messageCount: 0,
    });
  });
});
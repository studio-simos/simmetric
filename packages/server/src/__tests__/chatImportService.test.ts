// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
/**
 * Unit tests for chatImportService — CSW-15 (Phase 159-01, D-06).
 *
 * Covers detectImportFormat (8 cases), all 4 pure parsers (parseChatGPT,
 * parseClaude, parseOpenWebUI, parseGeneric), generateImportPreview, and
 * importChats (empty/failure/happy-path). The 4 parsers + detectImportFormat
 * + generateImportPreview are pure (no mocks); importChats mocks prisma +
 * uuid.
 */

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    chat: { create: jest.fn() },
    chatMessage: { create: jest.fn() },
    chatFolder: { findMany: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("uuid", () => {
  let counter = 0;
  return {
    __esModule: true,
    v4: jest.fn(() => `test-import-uuid-${++counter}`),
  };
});

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../services/dlpFilter", () => ({
  scanContentAsync: jest.fn(),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));

import fs from "node:fs";
import path from "node:path";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { scanContentAsync } from "../services/dlpFilter";
import { logEvent } from "../services/eventLogService";
import { indexChatMessageVector } from "../services/chatSearchService";
import { logger } from "../utils/logger";
import {
  detectImportFormat,
  parseChatGPT,
  parseClaude,
  parseOpenWebUI,
  parseGeneric,
  parseSimmetric,
  generateImportPreview,
  importChats,
} from "../services/chatImportService";

const mockPrisma = prisma as unknown as {
  chat: { create: jest.Mock };
  chatMessage: { create: jest.Mock };
  chatFolder: { findMany: jest.Mock };
  $transaction: jest.Mock;
};

const createdChatData = () => mockPrisma.chat.create.mock.calls[0][0].data;
const createdMessageData = () =>
  mockPrisma.chatMessage.create.mock.calls.map(
    (call: unknown[]) => (call[0] as { data: Record<string, unknown> }).data,
  );

const getSettingMock = getSetting as jest.Mock;
const scanContentAsyncMock = scanContentAsync as jest.Mock;
const logEventMock = logEvent as jest.Mock;
const indexChatMessageVectorMock = indexChatMessageVector as jest.Mock;
const loggerWarnMock = logger.warn as jest.Mock;

function configureDlp(opts: { enabled?: boolean; bypassRoles?: string[] } = {}): void {
  getSettingMock.mockImplementation(async (key: string) => {
    if (key === "DLP_ENABLED") return { value: opts.enabled ? "true" : "false" };
    if (key === "DLP_BYPASS_ROLES") return { value: JSON.stringify(opts.bypassRoles ?? []) };
    return { value: "" };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.chatFolder.findMany.mockResolvedValue([]);
  configureDlp({ enabled: false, bypassRoles: [] });
  scanContentAsyncMock.mockImplementation(async (text: string) => ({
    hasMatch: false,
    matches: [],
    redactedText: text,
  }));
});

// ===== detectImportFormat (pure) =====
describe("detectImportFormat", () => {
  it("returns null for null input", () => {
    expect(detectImportFormat(null)).toBeNull();
  });

  it("returns null for empty array", () => {
    expect(detectImportFormat([])).toBeNull();
  });

  it("wraps single object with 'mapping' (not array) and returns 'chatgpt'", () => {
    const single = { mapping: {}, title: "Chat" };
    expect(detectImportFormat(single)).toBe("chatgpt");
  });

  it("returns 'chatgpt' when array[0] has 'mapping'", () => {
    expect(detectImportFormat([{ mapping: {} }])).toBe("chatgpt");
  });

  it("returns 'claude' when array[0] has 'chat_messages'", () => {
    expect(detectImportFormat([{ chat_messages: [] }])).toBe("claude");
  });

  it("returns 'openwebui' when array[0] has 'messages' + 'models'", () => {
    expect(detectImportFormat([{ messages: [], models: [] }])).toBe("openwebui");
  });

  it("returns 'generic' when array[0] has 'messages' array of {role, content}", () => {
    expect(detectImportFormat([{ messages: [{ role: "user", content: "hi" }] }])).toBe("generic");
  });

  it("returns null when array[0] is non-object", () => {
    expect(detectImportFormat(["not-an-object"])).toBeNull();
  });

  it("returns 'simmetric' for a workspace export wrapper", () => {
    expect(
      detectImportFormat({ chats: [{ title: "A", messages: [{ role: "user", content: "hi" }] }] }),
    ).toBe("simmetric");
  });

  it("returns 'simmetric' for a single-chat export wrapper", () => {
    expect(
      detectImportFormat({
        exportDate: "2026-01-01T00:00:00.000Z",
        version: "1.0",
        workspace: { name: "WS" },
        chats: [{ id: "c1", title: "A", messages: [] }],
      }),
    ).toBe("simmetric");
  });

  it("returns 'simmetric' for { chats: [] }", () => {
    expect(detectImportFormat({ chats: [] })).toBe("simmetric");
  });

  it("returns null for { chats: 'x' } and { chats: [{}] }", () => {
    expect(detectImportFormat({ chats: "x" })).toBeNull();
    expect(detectImportFormat({ chats: [{}] })).toBeNull();
  });
});

// ===== parseChatGPT (pure) =====
describe("parseChatGPT", () => {
  it("extracts user/assistant messages from a realistic mapping tree, joins text parts", () => {
    const data = [
      {
        title: "My Chat",
        current_node: "n2",
        mapping: {
          root: { id: "root", parent: null, children: ["n1"] },
          n1: {
            id: "n1",
            parent: "root",
            children: ["n2"],
            message: { author: { role: "user" }, content: { parts: ["Hello"] } },
          },
          n2: {
            id: "n2",
            parent: "n1",
            children: [],
            message: { author: { role: "assistant" }, content: { parts: ["Hi", "there"] } },
          },
        },
      },
    ];

    const result = parseChatGPT(data);

    expect(result).toHaveLength(1);
    expect(result[0].title).toBe("My Chat");
    expect(result[0].messages).toEqual([
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi\nthere" },
    ]);
    expect(result[0].attachmentCount).toBe(0);
    expect(result[0].skippedMessageCount).toBe(0);
  });

  it("counts non-string parts as attachments, excludes them from messages", () => {
    const data = [
      {
        mapping: {
          n1: {
            parent: null,
            children: [],
            message: {
              author: { role: "user" },
              content: { parts: ["text", { image_url: "http://..." }, "more"] },
            },
          },
        },
      },
    ];

    const result = parseChatGPT(data);

    expect(result[0].attachmentCount).toBe(1);
    expect(result[0].messages).toEqual([{ role: "user", content: "text\nmore" }]);
  });

  it("skips non-user/assistant roles and counts them as skipped messages", () => {
    const data = [
      {
        mapping: {
          n1: { parent: null, children: ["n2"], message: { author: { role: "system" }, content: { parts: ["sys"] } } },
          n2: { parent: "n1", children: [], message: { author: { role: "user" }, content: { parts: ["hi"] } } },
        },
      },
    ];

    const result = parseChatGPT(data);

    expect(result[0].messages).toEqual([{ role: "user", content: "hi" }]);
    expect(result[0].skippedMessageCount).toBe(1);
  });

  it("walks root→current_node order even when mapping insertion order differs", () => {
    const data = [
      {
        title: "Branched",
        current_node: "leaf",
        mapping: {
          leaf: {
            id: "leaf",
            parent: "b",
            children: [],
            message: { author: { role: "assistant" }, content: { parts: ["Second"] } },
          },
          a: {
            id: "a",
            parent: "root",
            children: ["b", "sibling"],
            message: { author: { role: "user" }, content: { parts: ["First"] } },
          },
          sibling: {
            id: "sibling",
            parent: "a",
            children: [],
            message: { author: { role: "assistant" }, content: { parts: ["Off branch"] } },
          },
          b: {
            id: "b",
            parent: "a",
            children: ["leaf"],
            message: { author: { role: "assistant" }, content: { parts: ["Middle"] } },
          },
          root: { id: "root", parent: null, children: ["a"] },
        },
      },
    ];

    const result = parseChatGPT(data);

    expect(result[0].messages).toEqual([
      { role: "user", content: "First" },
      { role: "assistant", content: "Middle" },
      { role: "assistant", content: "Second" },
    ]);
  });

  it("DFS-walks roots in value order and children array order without current_node", () => {
    const data = [
      {
        mapping: {
          r1: { parent: null, children: ["c2", "c1"] },
          c1: { parent: "r1", children: [], message: { author: { role: "user" }, content: { parts: ["c1"] } } },
          c2: { parent: "r1", children: [], message: { author: { role: "assistant" }, content: { parts: ["c2"] } } },
          r2: { parent: null, children: ["c3"] },
          c3: { parent: "r2", children: [], message: { author: { role: "user" }, content: { parts: ["c3"] } } },
        },
      },
    ];

    const result = parseChatGPT(data);
    expect(result[0].messages.map((m) => m.content)).toEqual(["c2", "c1", "c3"]);
  });

  it("terminates on a cyclic mapping and emits each node once", () => {
    const data = [
      {
        mapping: {
          a: {
            parent: "b",
            children: ["b"],
            message: { author: { role: "user" }, content: { parts: ["A"] } },
          },
          b: {
            parent: "a",
            children: ["a"],
            message: { author: { role: "assistant" }, content: { parts: ["B"] } },
          },
        },
      },
    ];

    const result = parseChatGPT(data);
    expect(result[0].messages.map((m) => m.content).sort()).toEqual(["A", "B"]);
    expect(result[0].messages).toHaveLength(2);
  });

  it("skips non-object elements and malformed mapping shapes instead of throwing (WR-02)", () => {
    const malformed = parseChatGPT([null, "x", 42, { mapping: "not-an-object" }]);
    expect(malformed).toHaveLength(4);
    expect(malformed.every((chat) => chat.messages.length === 0)).toBe(true);
    expect(malformed.every((chat) => chat.title === "Untitled Chat")).toBe(true);
  });

  it("coerces non-string titles to the default string title (WR-03)", () => {
    const result = parseChatGPT([
      { title: 42, mapping: {} },
      { title: { nested: true }, mapping: {} },
      { title: "  Trimmed  ", mapping: {} },
    ]);

    expect(result[0].title).toBe("Untitled Chat");
    expect(result[1].title).toBe("Untitled Chat");
    expect(result[2].title).toBe("Trimmed");
  });

  it("keeps insertion order when mapping nodes carry no link metadata", () => {
    const data = [
      {
        mapping: {
          firstInserted: { message: { author: { role: "assistant" }, content: { parts: ["second"] } } },
          secondInserted: { message: { author: { role: "user" }, content: { parts: ["first"] } } },
        },
      },
    ];

    const result = parseChatGPT(data);
    expect(result[0].messages.map((m) => m.content)).toEqual(["second", "first"]);
  });
});

// ===== parseClaude (pure) =====
describe("parseClaude", () => {
  it("maps sender 'human'→'user' and 'assistant'→'assistant'", () => {
    const data = [
      {
        name: "Claude Chat",
        chat_messages: [
          { sender: "human", text: "Hi" },
          { sender: "assistant", text: "Hello" },
        ],
      },
    ];

    const result = parseClaude(data);

    expect(result[0].title).toBe("Claude Chat");
    expect(result[0].messages).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
    ]);
    expect(result[0].skippedMessageCount).toBe(0);
  });

  it("counts non-string text as attachments and other senders as skipped messages", () => {
    const data = [
      {
        chat_messages: [
          { sender: "human", text: { obj: true } },
          { sender: "system", text: "sys" },
          { sender: "assistant", text: "ok" },
        ],
      },
    ];

    const result = parseClaude(data);

    expect(result[0].attachmentCount).toBe(1);
    expect(result[0].skippedMessageCount).toBe(1);
    expect(result[0].messages).toEqual([{ role: "assistant", content: "ok" }]);
  });

  it("joins text blocks from array text and counts non-text blocks as attachments", () => {
    const data = [
      {
        chat_messages: [
          {
            sender: "human",
            text: [
              { type: "text", text: "Hello" },
              { type: "image", source: { type: "base64" } },
              { type: "text", text: "world" },
            ],
          },
          { sender: "assistant", text: [{ type: "text", text: "Reply" }] },
        ],
      },
    ];

    const result = parseClaude(data);

    expect(result[0].attachmentCount).toBe(1);
    expect(result[0].messages).toEqual([
      { role: "user", content: "Hello\nworld" },
      { role: "assistant", content: "Reply" },
    ]);
  });

  it("skips non-object elements and malformed chat_messages shapes instead of throwing (WR-02)", () => {
    const malformed = parseClaude([
      null,
      { chat_messages: "not-an-array" },
      { chat_messages: [null, { sender: "human", text: "kept" }] },
    ]);

    expect(malformed).toHaveLength(3);
    expect(malformed[0].messages).toEqual([]);
    expect(malformed[1].messages).toEqual([]);
    expect(malformed[2].messages).toEqual([{ role: "user", content: "kept" }]);
    expect(malformed[2].skippedMessageCount).toBe(1);
  });

  it("coerces non-string names to the default string title (WR-03)", () => {
    const result = parseClaude([{ name: 42, chat_messages: [] }]);
    expect(result[0].title).toBe("Untitled Chat");
  });

  it("counts unsupported senders and blank content as skipped messages", () => {
    const data = [
      {
        chat_messages: [
          { sender: "system", text: "sys" },
          { sender: "human", text: "   " },
          { sender: "assistant", text: [] },
        ],
      },
    ];

    const result = parseClaude(data);

    expect(result[0].skippedMessageCount).toBe(3);
    expect(result[0].messages).toEqual([]);
  });
});

// ===== parseOpenWebUI (pure) =====
describe("parseOpenWebUI", () => {
  it("extracts role+content from messages array, skips non-string content as attachments", () => {
    const data = [
      {
        title: "OWUI Chat",
        messages: [
          { role: "user", content: "Question" },
          { role: "assistant", content: 42 },
          { role: "assistant", content: "Answer" },
        ],
      },
    ];

    const result = parseOpenWebUI(data);

    expect(result[0].title).toBe("OWUI Chat");
    expect(result[0].attachmentCount).toBe(1);
    expect(result[0].messages).toEqual([
      { role: "user", content: "Question" },
      { role: "assistant", content: "Answer" },
    ]);
  });

  it("walks history.messages tree by parentId/childrenIds from currentId", () => {
    const data = [
      {
        title: "OWUI Tree",
        messages: [{ role: "user", content: "ignored" }],
        history: {
          currentId: "m3",
          messages: {
            m3: { id: "m3", parentId: "m2", childrenIds: [], role: "assistant", content: "Third" },
            m1: { id: "m1", parentId: null, childrenIds: ["m2"], role: "user", content: "First" },
            m2: { id: "m2", parentId: "m1", childrenIds: ["m3"], role: "assistant", content: "Second" },
            branch: { id: "branch", parentId: "m1", childrenIds: [], role: "assistant", content: "Off branch" },
          },
        },
      },
    ];

    const result = parseOpenWebUI(data);
    expect(result[0].messages.map((m) => m.content)).toEqual(["First", "Second", "Third"]);
  });

  it("walks history.messages from root nodes in value order when currentId is absent", () => {
    const data = [
      {
        history: {
          messages: {
            b: { parentId: null, childrenIds: [], role: "assistant", content: "B" },
            a: { parentId: null, childrenIds: ["c"], role: "user", content: "A" },
            c: { parentId: "a", childrenIds: [], role: "assistant", content: "C" },
          },
        },
      },
    ];

    const result = parseOpenWebUI(data);
    expect(result[0].messages.map((m) => m.content)).toEqual(["B", "A", "C"]);
  });

  it("coerces non-string titles to the default string title (WR-03)", () => {
    const result = parseOpenWebUI([{ title: 42, messages: [] }]);
    expect(result[0].title).toBe("Untitled Chat");
  });

  it("skips non-user/assistant roles and blank content in array mode", () => {
    const data = [
      {
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "   " },
          { role: "assistant", content: "kept" },
        ],
      },
    ];

    const result = parseOpenWebUI(data);
    expect(result[0].skippedMessageCount).toBe(2);
    expect(result[0].messages).toEqual([{ role: "assistant", content: "kept" }]);
  });
});

// ===== parseGeneric (pure) =====
describe("parseGeneric", () => {
  it("parses messages with role+content", () => {
    const data = [{ title: "Gen", messages: [{ role: "user", content: "Test" }] }];

    const result = parseGeneric(data);

    expect(result[0].title).toBe("Gen");
    expect(result[0].messages).toEqual([{ role: "user", content: "Test" }]);
  });

  it("skips non-object elements and malformed messages shapes instead of throwing (WR-02)", () => {
    const malformed = parseGeneric([
      null,
      { messages: {} },
      { messages: [null, { role: "user", content: "kept" }] },
    ]);

    expect(malformed).toHaveLength(3);
    expect(malformed[0].messages).toEqual([]);
    expect(malformed[1].messages).toEqual([]);
    expect(malformed[2].messages).toEqual([{ role: "user", content: "kept" }]);
    expect(malformed[2].skippedMessageCount).toBe(1);
  });

  it("coerces non-string titles, trims and caps at 200 characters (WR-03)", () => {
    const result = parseGeneric([
      { title: 42, messages: [] },
      { title: { nested: true }, messages: [] },
      { title: "z".repeat(250), messages: [] },
    ]);

    expect(result[0].title).toBe("Imported Chat 1");
    expect(result[1].title).toBe("Imported Chat 2");
    expect(result[2].title).toHaveLength(200);
  });

  it("falls back to 'user' role when role is non-string (WR-04 tolerance)", () => {
    const data = [{ messages: [{ content: "No role" }] }];

    const result = parseGeneric(data);

    expect(result[0].messages).toEqual([{ role: "user", content: "No role" }]);
  });

  it("keeps array order, skips other roles and non-string content with counts", () => {
    const data = [
      {
        messages: [
          { role: "assistant", content: "first" },
          { role: "tool", content: "dropped-role" },
          { content: "second" },
          { role: "user", content: 42 },
          { role: "user", content: "third" },
        ],
      },
    ];

    const result = parseGeneric(data);

    expect(result[0].messages).toEqual([
      { role: "assistant", content: "first" },
      { role: "user", content: "second" },
      { role: "user", content: "third" },
    ]);
    expect(result[0].skippedMessageCount).toBe(2);
  });
});

// ===== parseSimmetric (pure) =====
describe("parseSimmetric", () => {
  it("preserves message order and the system role", () => {
    const data = [
      {
        title: "  Round Trip  ",
        folderName: "Work",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:05:00.000Z",
        messages: [
          { role: "system", content: "You are helpful", timestamp: "2026-01-01T00:00:01.000Z", model: null },
          { role: "user", content: "Hello", timestamp: "2026-01-01T00:00:02.000Z", model: null },
          { role: "assistant", content: "Hi there", timestamp: "2026-01-01T00:00:03.000Z", model: "gpt-4o" },
        ],
      },
    ];

    const result = parseSimmetric(data);

    expect(result).toHaveLength(1);
    expect(result[0].title).toBe("Round Trip");
    expect(result[0].folderName).toBe("Work");
    expect(result[0].createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(result[0].updatedAt).toBe("2026-01-01T00:05:00.000Z");
    expect(result[0].messages).toEqual([
      { role: "system", content: "You are helpful", timestamp: "2026-01-01T00:00:01.000Z", model: null },
      { role: "user", content: "Hello", timestamp: "2026-01-01T00:00:02.000Z", model: null },
      { role: "assistant", content: "Hi there", timestamp: "2026-01-01T00:00:03.000Z", model: "gpt-4o" },
    ]);
    expect(result[0].skippedMessageCount).toBe(0);
  });

  it("caps titles at 200 characters and falls back to 'Untitled Chat'", () => {
    const result = parseSimmetric([
      { title: "x".repeat(250), messages: [] },
      { title: "   ", messages: [] },
    ]);

    expect(result[0].title).toHaveLength(200);
    expect(result[1].title).toBe("Untitled Chat");
  });

  it("skips non-object chat elements and malformed messages shapes instead of throwing (WR-02)", () => {
    const malformed = parseSimmetric([null, { messages: {} }, { messages: [null] }]);

    expect(malformed).toHaveLength(3);
    expect(malformed.every((chat) => chat.messages.length === 0)).toBe(true);
    expect(malformed[2].skippedMessageCount).toBe(1);
  });

  it("counts unsupported roles and non-string/empty content in skippedMessageCount", () => {
    const result = parseSimmetric([
      {
        messages: [
          { role: "tool", content: "nope" },
          { role: "user", content: 42 },
          { role: "user", content: "   " },
          { role: "user", content: "kept" },
        ],
      },
    ]);

    expect(result[0].skippedMessageCount).toBe(3);
    expect(result[0].messages).toEqual([
      { role: "user", content: "kept", model: null },
    ]);
  });
});

// ===== generateImportPreview (async) =====
describe("generateImportPreview", () => {
  it("returns error for unrecognized format", async () => {
    const result = await generateImportPreview([{ unknown: "shape" }]);
    expect(result).toHaveProperty("error");
    const error = (result as { error: string }).error;
    expect(error).toContain("Unrecognized import format");
    expect(error).toContain("Simmetric export");
    expect(error).toContain("ChatGPT, Claude, Open WebUI, and generic JSON");
  });

  it("returns format, chats and no warnings for a clean ChatGPT import", async () => {
    const data = [
      {
        mapping: {
          n1: {
            parent: null,
            children: [],
            message: { author: { role: "user" }, content: { parts: ["hi"] } },
          },
        },
      },
    ];
    const result = await generateImportPreview(data);

    expect(result).toHaveProperty("format");
    const r = result as { format: string; chats: { title: string; messageCount: number }[]; warnings: { type: string; count: number }[] };
    expect(r.format).toBe("chatgpt");
    expect(r.chats.length).toBe(1);
    expect(r.warnings).toEqual([]);
  });

  it("previews a single ChatGPT conversation object (CR-01: wrapped once)", async () => {
    const single = {
      title: "Lone Chat",
      current_node: "n1",
      mapping: {
        n1: {
          id: "n1",
          parent: null,
          children: [],
          message: { author: { role: "user" }, content: { parts: ["Hello"] } },
        },
      },
    };

    const result = await generateImportPreview(single);
    const r = result as { format: string; chats: { title: string; messageCount: number }[]; warnings: unknown[] };

    expect(r.format).toBe("chatgpt");
    expect(r.chats).toEqual([{ title: "Lone Chat", messageCount: 1 }]);
    expect(r.warnings).toEqual([]);
  });

  it("lists only non-empty chats and emits non-zero warnings in deterministic order", async () => {
    const data = [
      {
        title: "Kept",
        mapping: {
          n1: {
            parent: null,
            children: ["n2"],
            message: { author: { role: "user" }, content: { parts: ["text", { image_url: "http://..." }] } },
          },
          n2: {
            parent: "n1",
            children: [],
            message: { author: { role: "system" }, content: { parts: ["sys"] } },
          },
        },
      },
      {
        title: "Empty",
        mapping: {
          e1: {
            parent: null,
            children: [],
            message: { author: { role: "system" }, content: { parts: ["only system"] } },
          },
        },
      },
    ];
    const result = await generateImportPreview(data);
    const r = result as { format: string; chats: { title: string; messageCount: number }[]; warnings: { type: string; count: number }[] };

    expect(r.chats).toEqual([{ title: "Kept", messageCount: 1 }]);
    expect(r.warnings).toEqual([
      { type: "attachments_skipped", count: 1 },
      { type: "messages_skipped", count: 2 },
      { type: "chats_skipped", count: 1 },
    ]);
  });

  it("omits zero-count warning entries", async () => {
    const data = [
      {
        mapping: {
          n1: {
            parent: null,
            children: [],
            message: { author: { role: "user" }, content: { parts: ["text", { image_url: "http://..." }] } },
          },
        },
      },
    ];
    const result = await generateImportPreview(data);
    const r = result as { warnings: { type: string; count: number }[] };
    expect(r.warnings).toEqual([{ type: "attachments_skipped", count: 1 }]);
  });

  it("normalizes non-string titles consistently in preview and confirm (WR-03)", async () => {
    const data = [{ title: 42, messages: [{ role: "user", content: "hi" }] }];

    const preview = await generateImportPreview(data);
    expect((preview as { chats: { title: string }[] }).chats).toEqual([
      { title: "Imported Chat 1", messageCount: 1 },
    ]);

    mockPrisma.$transaction.mockResolvedValue([]);
    const imported = await importChats("ws-1", "user-1", data, "generic");
    expect(imported).toEqual({ imported: 1, skipped: 0 });
    expect(createdChatData().name).toBe("Imported Chat 1");
  });

  it("previews malformed chat elements without throwing and counts them as skipped (WR-02)", async () => {
    const data = {
      chats: [
        { title: "Good", messages: [{ role: "user", content: "hi" }] },
        null,
        { title: "Bad", messages: {} },
      ],
    };

    const result = await generateImportPreview(data);
    const r = result as {
      format: string;
      chats: { title: string; messageCount: number }[];
      warnings: { type: string; count: number }[];
    };

    expect(r.format).toBe("simmetric");
    expect(r.chats).toEqual([{ title: "Good", messageCount: 1 }]);
    expect(r.warnings).toEqual([{ type: "chats_skipped", count: 2 }]);
  });

  it("returns a simmetric preview (async, accepts options) with 0 chats for { chats: [] }", async () => {
    const data = {
      chats: [
        {
          title: "Exported",
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "hello" },
          ],
        },
      ],
    };
    const result = await generateImportPreview(data, { userRoles: ["user"] });
    const r = result as { format: string; chats: { title: string; messageCount: number }[] };
    expect(r.format).toBe("simmetric");
    expect(r.chats).toEqual([{ title: "Exported", messageCount: 2 }]);

    const empty = await generateImportPreview({ chats: [] }, { userRoles: [] });
    const e = empty as { format: string; chats: unknown[] };
    expect(e.format).toBe("simmetric");
    expect(e.chats).toEqual([]);
  });
});

// ===== DLP import gate (D-05) =====
describe("DLP import gate", () => {
  const dlpChat = {
    chats: [
      {
        title: "Conversation",
        messages: [
          { role: "user", content: "email me at secret@example.com" },
          { role: "assistant", content: "card 4111-1111-1111-1111" },
        ],
      },
    ],
  };

  const mockScan = (): void => {
    scanContentAsyncMock.mockImplementation(async (text: string) => {
      let redactedText = text;
      const matches: { type: string }[] = [];
      if (text.includes("secret@example.com")) {
        matches.push({ type: "email" }, { type: "email" });
        redactedText = redactedText.replace("secret@example.com", "[REDACTED]");
      }
      if (text.includes("4111-1111-1111-1111")) {
        matches.push({ type: "credit_card" });
        redactedText = redactedText.replace("4111-1111-1111-1111", "[REDACTED]");
      }
      return { hasMatch: matches.length > 0, matches, redactedText };
    });
  };

  it("enabled + no bypass: preview emits one aggregate dlp_redacted warning", async () => {
    configureDlp({ enabled: true });
    mockScan();

    const result = await generateImportPreview(dlpChat, { userRoles: ["user"] });
    const r = result as { warnings: { type: string; count: number }[] };

    expect(r.warnings).toEqual([{ type: "dlp_redacted", count: 3 }]);
    expect(scanContentAsyncMock).toHaveBeenCalledTimes(2);
  });

  it("preview warning carries no matched text, content or DLP type names", async () => {
    configureDlp({ enabled: true });
    mockScan();

    const result = await generateImportPreview(dlpChat, { userRoles: ["user"] });
    const json = JSON.stringify(result);

    expect(json).not.toContain("secret@example.com");
    expect(json).not.toContain("4111-1111-1111-1111");
    expect(json).not.toContain("email");
    expect(json).not.toContain("credit_card");
    expect(json).toContain("dlp_redacted");
  });

  it("confirm redacts stored content and logs sorted counts-only matchCounts", async () => {
    configureDlp({ enabled: true });
    mockScan();
    mockPrisma.$transaction.mockResolvedValue([]);

    const result = await importChats("ws-9", "user-9", dlpChat, "simmetric", { userRoles: ["user"] });

    expect(result).toEqual({ imported: 1, skipped: 0 });
    const msgs = createdMessageData();
    expect(msgs[0].content).toBe("email me at [REDACTED]");
    expect(msgs[1].content).toBe("card [REDACTED]");

    expect(logEventMock).toHaveBeenCalledTimes(1);
    expect(logEventMock).toHaveBeenCalledWith("dlp", "ws-9", "dlp.import_redacted", "user-9", {
      matchCounts: [
        { type: "credit_card", count: 1 },
        { type: "email", count: 2 },
      ],
    });
    const metadata = logEventMock.mock.calls[0][4];
    expect(JSON.stringify(metadata)).not.toContain("secret@example.com");
  });

  it("bypass role stores verbatim with no warning and no audit", async () => {
    configureDlp({ enabled: true, bypassRoles: ["dlp-bypass"] });
    mockScan();

    const preview = await generateImportPreview(dlpChat, { userRoles: ["dlp-bypass"] });
    expect((preview as { warnings: unknown[] }).warnings).toEqual([]);
    expect(scanContentAsyncMock).not.toHaveBeenCalled();

    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats("ws-9", "user-9", dlpChat, "simmetric", { userRoles: ["dlp-bypass"] });

    expect(createdMessageData()[0].content).toBe("email me at secret@example.com");
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("fails safe to scanning when DLP_ENABLED cannot be read (preview and confirm resolve, not reject) — 291-08", async () => {
    configureDlp({ enabled: true });
    mockScan();
    getSettingMock.mockRejectedValueOnce(new Error("config read failed"));

    const preview = await generateImportPreview(dlpChat, { userRoles: ["user"] });
    const r = preview as { warnings: { type: string; count: number }[] };
    expect(r.warnings).toEqual([{ type: "dlp_redacted", count: 3 }]);
    expect(scanContentAsyncMock).toHaveBeenCalledTimes(2);

    configureDlp({ enabled: true });
    mockScan();
    getSettingMock.mockRejectedValueOnce(new Error("config read failed"));
    mockPrisma.$transaction.mockResolvedValue([]);
    await expect(
      importChats("ws-9", "user-9", dlpChat, "simmetric", { userRoles: ["user"] }),
    ).resolves.toEqual({ imported: 1, skipped: 0 });
    const msgs = createdMessageData();
    expect(msgs[0].content).toBe("email me at [REDACTED]");
    expect(msgs[1].content).toBe("card [REDACTED]");
    expect(scanContentAsyncMock).toHaveBeenCalledTimes(4);
    expect(logEventMock).toHaveBeenCalledWith("dlp", "ws-9", "dlp.import_redacted", "user-9", {
      matchCounts: [
        { type: "credit_card", count: 1 },
        { type: "email", count: 2 },
      ],
    });

    // The resolver logs the read failure metadata-only: code + class, never
    // the config value or error message.
    const dlpReadWarns = loggerWarnMock.mock.calls.filter(([, meta]) =>
      JSON.stringify(meta).includes("code=dlp.enabled_read"),
    );
    expect(dlpReadWarns).toHaveLength(2);
    expect(JSON.stringify(dlpReadWarns)).not.toContain("config read failed");
  });

  it("DLP disabled stores verbatim with no warning and no audit", async () => {
    configureDlp({ enabled: false });
    mockScan();

    const preview = await generateImportPreview(dlpChat, { userRoles: ["user"] });
    expect((preview as { warnings: unknown[] }).warnings).toEqual([]);
    expect(scanContentAsyncMock).not.toHaveBeenCalled();

    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats("ws-9", "user-9", dlpChat, "simmetric", { userRoles: ["user"] });

    expect(createdMessageData()[0].content).toBe("email me at secret@example.com");
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("no matches emits no warning and no audit", async () => {
    configureDlp({ enabled: true });

    const preview = await generateImportPreview(dlpChat, { userRoles: ["user"] });
    expect((preview as { warnings: unknown[] }).warnings).toEqual([]);
    expect(scanContentAsyncMock).toHaveBeenCalledTimes(2);

    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats("ws-9", "user-9", dlpChat, "simmetric", { userRoles: ["user"] });

    expect(createdMessageData()[0].content).toBe("email me at secret@example.com");
    expect(logEventMock).not.toHaveBeenCalled();
  });

  it("preview and confirm produce identical redaction counts", async () => {
    configureDlp({ enabled: true });
    mockScan();

    const preview = await generateImportPreview(dlpChat, { userRoles: ["user"] });
    const previewTotal = (preview as { warnings: { type: string; count: number }[] }).warnings.find(
      (w) => w.type === "dlp_redacted",
    )?.count;
    expect(previewTotal).toBe(3);

    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats("ws-9", "user-9", dlpChat, "simmetric", { userRoles: ["user"] });

    const matchCounts = logEventMock.mock.calls[0][4].matchCounts as { type: string; count: number }[];
    const confirmTotal = matchCounts.reduce((sum, entry) => sum + entry.count, 0);
    expect(confirmTotal).toBe(previewTotal);
    expect(scanContentAsyncMock).toHaveBeenCalledTimes(4);
  });

  it("logs counts only for chats whose transaction succeeds", async () => {
    configureDlp({ enabled: true });
    mockScan();
    mockPrisma.$transaction
      .mockRejectedValueOnce(new Error("DB error"))
      .mockResolvedValueOnce([]);

    const data = {
      chats: [
        { title: "Fails", messages: [{ role: "user", content: "secret@example.com" }] },
        { title: "Succeeds", messages: [{ role: "user", content: "4111-1111-1111-1111" }] },
      ],
    };

    const result = await importChats("ws-9", "user-9", data, "simmetric", { userRoles: ["user"] });

    expect(result).toEqual({ imported: 1, skipped: 1 });
    expect(logEventMock).toHaveBeenCalledWith("dlp", "ws-9", "dlp.import_redacted", "user-9", {
      matchCounts: [{ type: "credit_card", count: 1 }],
    });
  });
});

// ===== importChats (mocked prisma + uuid) =====
describe("importChats", () => {
  it("skips chats with empty messages (imported=0, skipped=1)", async () => {
    const data = [{ mapping: {} }]; // parseChatGPT yields 0 messages
    const result = await importChats("ws-1", "user-1", data, "chatgpt");

    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(1);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("happy path: creates Chat + ChatMessage records in a transaction (imported=1)", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = [
      {
        title: "Imported",
        messages: [{ role: "user", content: "Hello" }],
      },
    ];

    const result = await importChats("ws-1", "user-1", data, "generic");

    expect(result.imported).toBe(1);
    expect(result.skipped).toBe(0);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    // The transaction receives an array of Prisma promises
    const txArgs = mockPrisma.$transaction.mock.calls[0][0];
    expect(Array.isArray(txArgs)).toBe(true);
    expect(txArgs.length).toBe(2); // 1 chat.create + 1 chatMessage.create
    // Phase 274 (D-03): the imported chat is stamped with the importing user.
    const chatCreateArg = mockPrisma.chat.create.mock.calls[0][0];
    expect(chatCreateArg.data.createdBy).toBe("user-1");
  });

  it("imports a single ChatGPT conversation object (CR-01: wrapped once)", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const single = {
      title: "Lone Chat",
      current_node: "n1",
      mapping: {
        n1: {
          id: "n1",
          parent: null,
          children: [],
          message: { author: { role: "user" }, content: { parts: ["Hello"] } },
        },
      },
    };

    const result = await importChats("ws-1", "user-1", single, "chatgpt");

    expect(result).toEqual({ imported: 1, skipped: 0 });
    expect(createdChatData().name).toBe("Lone Chat");
    expect(createdMessageData()[0].content).toBe("Hello");
  });

  it("increments skipped on transaction failure (imported=0, skipped=1)", async () => {
    mockPrisma.$transaction.mockRejectedValue(new Error("DB error"));
    const data = [{ messages: [{ role: "user", content: "x" }] }];

    const result = await importChats("ws-1", "user-1", data, "generic");

    expect(result.imported).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it("logs per-chat failures with index and error name only, never title/content (WR-05)", async () => {
    mockPrisma.$transaction.mockRejectedValue(new Error("DB error"));
    const data = [
      { title: "Secret title", messages: [{ role: "user", content: "secret body" }] },
    ];

    const result = await importChats("ws-1", "user-1", data, "generic");

    expect(result).toEqual({ imported: 0, skipped: 1 });
    expect(loggerWarnMock).toHaveBeenCalledTimes(1);
    expect(loggerWarnMock).toHaveBeenCalledWith("[chat-import] chat failed to import", {
      chatIndex: 0,
      error: "Error",
    });
    const serialized = JSON.stringify(loggerWarnMock.mock.calls);
    expect(serialized).not.toContain("Secret title");
    expect(serialized).not.toContain("secret body");
  });

  it("imports a simmetric round-trip with fresh ids and ordered message createdAt", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = {
      chats: [
        {
          id: "exported-chat-id",
          title: "Round trip",
          messages: [
            { role: "system", content: "sys" },
            { role: "user", content: "first" },
            { role: "assistant", content: "second" },
          ],
        },
      ],
    };

    const result = await importChats("ws-1", "user-1", data, "simmetric", { userRoles: [] });

    expect(result).toEqual({ imported: 1, skipped: 0 });
    const chatData = mockPrisma.chat.create.mock.calls[0][0].data;
    expect(chatData.id).not.toBe("exported-chat-id");
    expect(chatData.createdBy).toBe("user-1");
    expect(chatData.name).toBe("Round trip");

    const messageData = mockPrisma.chatMessage.create.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: { id: string; role: string; content: string; createdAt: Date } }).data,
    );
    expect(messageData).toHaveLength(3);
    expect(messageData[0].role).toBe("system");
    expect(messageData[0].id).not.toBe(messageData[1].id);
    expect(messageData[1].id).not.toBe(messageData[2].id);
    expect(messageData[0].createdAt.getTime()).toBeLessThan(messageData[1].createdAt.getTime());
    expect(messageData[1].createdAt.getTime()).toBeLessThan(messageData[2].createdAt.getTime());
    expect(messageData.map((m) => m.content)).toEqual(["sys", "first", "second"]);
  });

  it("maps folderName to an existing live folder in the target workspace (exact, case-sensitive, first wins)", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    mockPrisma.chatFolder.findMany.mockResolvedValue([
      { id: "folder-1", name: "Work" },
      { id: "folder-2", name: "Work" },
      { id: "folder-3", name: "work" },
    ]);
    const data = {
      chats: [{ title: "In folder", folderName: "Work", messages: [{ role: "user", content: "x" }] }],
    };

    await importChats("ws-1", "user-1", data, "simmetric", { userRoles: [] });

    expect(mockPrisma.chatFolder.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1", deletedAt: null },
      select: { id: true, name: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(createdChatData().folderId).toBe("folder-1");
  });

  it("maps unknown and wrongly-cased folderName to null", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    mockPrisma.chatFolder.findMany.mockResolvedValue([{ id: "folder-1", name: "Work" }]);

    await importChats(
      "ws-1",
      "user-1",
      { chats: [{ title: "A", folderName: "work", messages: [{ role: "user", content: "x" }] }] },
      "simmetric",
    );

    expect(createdChatData().folderId).toBeNull();
  });

  it("maps a folderName absent from the target workspace to null", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    mockPrisma.chatFolder.findMany.mockResolvedValue([{ id: "folder-1", name: "Other" }]);

    await importChats(
      "ws-1",
      "user-1",
      { chats: [{ title: "A", folderName: "Home", messages: [{ role: "user", content: "x" }] }] },
      "simmetric",
    );

    expect(createdChatData().folderId).toBeNull();
  });

  it("writes metadata.modelUsed when model is a non-empty string and null otherwise (audit fix)", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = {
      chats: [
        {
          title: "Models",
          messages: [
            { role: "assistant", content: "a", model: "gpt-4o" },
            { role: "assistant", content: "b", model: "" },
            { role: "assistant", content: "c" },
          ],
        },
      ],
    };

    await importChats("ws-1", "user-1", data, "simmetric");

    const msgs = createdMessageData();
    expect(JSON.parse(msgs[0].metadata as string)).toEqual({ modelUsed: "gpt-4o" });
    expect(msgs[1].metadata).toBeNull();
    expect(msgs[2].metadata).toBeNull();
  });

  it("yields strictly increasing createdAt for equal, missing, invalid and out-of-order timestamps", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = {
      chats: [
        {
          title: "Ordered",
          createdAt: "2026-01-01T00:00:00.000Z",
          messages: [
            { role: "user", content: "valid-first", timestamp: "2026-01-01T00:00:10.000Z" },
            { role: "assistant", content: "backward", timestamp: "2026-01-01T00:00:02.000Z" },
            { role: "user", content: "equal", timestamp: "2026-01-01T00:00:10.000Z" },
            { role: "assistant", content: "invalid", timestamp: "not-a-date" },
            { role: "user", content: "missing" },
          ],
        },
      ],
    };

    await importChats("ws-1", "user-1", data, "simmetric");

    const times = createdMessageData().map((m) => (m.createdAt as Date).getTime());
    expect(times[0]).toBe(Date.parse("2026-01-01T00:00:10.000Z"));
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThan(times[i - 1]);
    }
    expect(times.every((t) => Number.isFinite(t))).toBe(true);
  });

  it("preserves valid strictly increasing message timestamps", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = {
      chats: [
        {
          title: "Preserve",
          createdAt: "2026-01-01T00:00:00.000Z",
          messages: [
            { role: "user", content: "a", timestamp: "2026-01-01T00:00:01.000Z" },
            { role: "assistant", content: "b", timestamp: "2026-01-01T00:00:02.000Z" },
          ],
        },
      ],
    };

    await importChats("ws-1", "user-1", data, "simmetric");

    const times = createdMessageData().map((m) => (m.createdAt as Date).toISOString());
    expect(times).toEqual(["2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z"]);
  });

  it("preserves valid chat createdAt/updatedAt and falls back deterministically otherwise", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats(
      "ws-1",
      "user-1",
      {
        chats: [
          {
            title: "Dated",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T01:00:00.000Z",
            messages: [{ role: "user", content: "x" }],
          },
        ],
      },
      "simmetric",
    );

    const chat = createdChatData();
    expect((chat.createdAt as Date).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect((chat.updatedAt as Date).toISOString()).toBe("2026-01-01T01:00:00.000Z");

    mockPrisma.chat.create.mockClear();
    mockPrisma.chatMessage.create.mockClear();
    const before = Date.now();
    await importChats(
      "ws-1",
      "user-1",
      {
        chats: [
          {
            title: "Invalid",
            createdAt: "not-a-date",
            updatedAt: "also-bad",
            messages: [{ role: "user", content: "x" }],
          },
        ],
      },
      "simmetric",
    );

    const chat2 = createdChatData();
    expect((chat2.createdAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((chat2.updatedAt as Date).getTime()).toBe((chat2.createdAt as Date).getTime());
  });

  it("never reuses exported ids and re-imports as distinct chats", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = {
      chats: [
        {
          id: "exported-chat-id",
          title: "Repeat",
          messages: [
            { id: "exported-message-id", role: "user", content: "hello" },
            { id: "exported-message-id-2", role: "assistant", content: "hi" },
          ],
        },
      ],
    };

    const first = await importChats("ws-1", "user-1", data, "simmetric");
    const firstChatId = mockPrisma.chat.create.mock.calls[0][0].data.id;
    const firstMessageIds = mockPrisma.chatMessage.create.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: { id: string } }).data.id,
    );

    mockPrisma.chat.create.mockClear();
    mockPrisma.chatMessage.create.mockClear();

    const second = await importChats("ws-1", "user-1", data, "simmetric");
    const secondChatId = mockPrisma.chat.create.mock.calls[0][0].data.id;
    const secondMessageIds = mockPrisma.chatMessage.create.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: { id: string } }).data.id,
    );

    expect(first).toEqual({ imported: 1, skipped: 0 });
    expect(second).toEqual({ imported: 1, skipped: 0 });
    expect(firstChatId).not.toBe("exported-chat-id");
    expect(secondChatId).not.toBe("exported-chat-id");
    expect(firstChatId).not.toBe(secondChatId);
    expect([...firstMessageIds, ...secondMessageIds]).not.toContain("exported-message-id");
    expect(new Set([...firstMessageIds, ...secondMessageIds]).size).toBe(4);
  });

  it("caps titles at 200 characters for any format", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats(
      "ws-1",
      "user-1",
      [{ title: "y".repeat(300), messages: [{ role: "user", content: "x" }] }],
      "generic",
    );

    expect((createdChatData().name as string).length).toBeLessThanOrEqual(200);
  });

  it("skips empty simmetric chats and returns zeros for chats: []", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);

    const withEmpty = await importChats(
      "ws-1",
      "user-1",
      { chats: [{ title: "Empty", messages: [] }] },
      "simmetric",
    );
    expect(withEmpty).toEqual({ imported: 0, skipped: 1 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();

    const emptyExport = await importChats("ws-1", "user-1", { chats: [] }, "simmetric");
    expect(emptyExport).toEqual({ imported: 0, skipped: 0 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("indexes every committed imported message id through the shared helper", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    const data = {
      chats: [
        {
          title: "Indexed",
          messages: [
            { role: "user", content: "first imported" },
            { role: "assistant", content: "second imported" },
          ],
        },
      ],
    };

    const result = await importChats("ws-1", "user-1", data, "simmetric");
    expect(result).toEqual({ imported: 1, skipped: 0 });

    const messageIds = mockPrisma.chatMessage.create.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: { id: string } }).data.id,
    );
    expect(messageIds).toHaveLength(2);
    expect(indexChatMessageVectorMock).toHaveBeenCalledTimes(2);
    expect(indexChatMessageVectorMock.mock.calls).toEqual(messageIds.map((id) => [id]));
  });

  it("does not index messages when the chat transaction rejects", async () => {
    mockPrisma.$transaction.mockRejectedValueOnce(new Error("DB error"));
    const rejected = await importChats(
      "ws-1",
      "user-1",
      { chats: [{ title: "Rejected", messages: [{ role: "user", content: "x" }] }] },
      "simmetric",
    );
    expect(rejected).toEqual({ imported: 0, skipped: 1 });
    expect(indexChatMessageVectorMock).not.toHaveBeenCalled();
  });

  it("does not index messages for a skipped empty chat", async () => {
    const skipped = await importChats(
      "ws-1",
      "user-1",
      { chats: [{ title: "Empty", messages: [] }] },
      "simmetric",
    );
    expect(skipped).toEqual({ imported: 0, skipped: 1 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(indexChatMessageVectorMock).not.toHaveBeenCalled();
  });

  it("drops unsupported role and invalid content messages at import", async () => {
    mockPrisma.$transaction.mockResolvedValue([]);
    await importChats(
      "ws-1",
      "user-1",
      {
        chats: [
          {
            title: "Mixed",
            messages: [
              { role: "tool", content: "dropped" },
              { role: "user", content: "   " },
              { role: "assistant", content: "kept" },
            ],
          },
        ],
      },
      "simmetric",
    );

    const msgs = createdMessageData();
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe("kept");
  });
});

// ===== source pins =====
describe("chatImportService source pins", () => {
  it("never creates folders during import", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../services/chatImportService.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/chatFolder\.create/);
  });
});
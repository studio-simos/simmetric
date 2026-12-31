// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-01/D-03/D-12) — chat secret vault + local destination
 * predicate unit battery (Postgres-free; prisma mocked lazily, real
 * encryptionService with the test key, logger mocked).
 */
import "./helpers/setupEnv";

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};
// Getter: hoisted service imports read `logger` lazily, after this const is
// initialized (an eager `{ logger: mockLogger }` factory would hit the TDZ).
jest.mock("../utils/logger", () => ({
  get logger() {
    return mockLogger;
  },
}));

const mockResolveTurnProviderConfig = jest.fn();
jest.mock("../agent/modelChain", () => ({
  resolveTurnProviderConfig: (...args: unknown[]) =>
    mockResolveTurnProviderConfig(...args),
}));

const mockResolveOllamaUrl = jest.fn((url: string) => url);
jest.mock("../services/providerService", () => ({
  resolveOllamaUrl: (...args: unknown[]) =>
    mockResolveOllamaUrl(...(args as [string])),
  effectiveProviderType: jest.fn((t: string) => t),
}));

const mockGetEnv = jest.fn(() => ({}));
jest.mock("../config/env", () => ({ getEnv: () => mockGetEnv() }));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async () => ({ value: "" })),
}));

// Prisma mock — lazy holder (jest.mock factories are hoisted above const
// initializers; the factory must not dereference the holder eagerly).
interface MockTx {
  chatSecret: { deleteMany: jest.Mock; create: jest.Mock };
}
interface MockPrismaShape {
  $transaction: jest.Mock;
  chatSecret: { findMany: jest.Mock; deleteMany: jest.Mock; create: jest.Mock };
  workspaceAgentConfig: { findUnique: jest.Mock };
}
const order: string[] = [];
const txHolder: { tx?: MockTx } = {};
const prismaHolder: { prisma?: MockPrismaShape } = {};
function buildMockPrisma(): MockPrismaShape {
  const tx: MockTx = {
    chatSecret: {
      deleteMany: jest.fn(async () => {
        order.push("deleteMany");
        return { count: 1 };
      }),
      create: jest.fn(async () => {
        order.push("create");
        return {};
      }),
    },
  };
  txHolder.tx = tx;
  return {
    $transaction: jest.fn(async (cb: (t: MockTx) => Promise<unknown>) => cb(tx)),
    chatSecret: { findMany: jest.fn(), deleteMany: jest.fn(), create: jest.fn() },
    workspaceAgentConfig: { findUnique: jest.fn() },
  };
}
prismaHolder.prisma = buildMockPrisma();
jest.mock("../utils/prisma", () => ({
  __esModule: true,
  get default() {
    return prismaHolder.prisma;
  },
}));

import * as encryptionService from "../services/encryptionService";
import {
  writeChatSecrets,
  listChatSecretsByMessages,
  findChatSecretRows,
  resolveChatSecretValues,
  deleteChatSecretsForMessage,
} from "../services/chatSecretService";
import { isChatDestinationLocal } from "../services/chatDestinationService";
import {
  formatChatSecretPlaceholder,
  createSecretAllocator,
  maskChatSecrets,
} from "../services/chatMaskingService";
import {
  DLP_PATTERNS,
  scanWithPatterns,
  type ScanPattern,
} from "../services/dlpFilter";

const SCOPE = { organizationId: "org-1", workspaceId: "ws-1", chatId: "chat-1" };

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  mockResolveOllamaUrl.mockImplementation((url: string) => url);
  mockGetEnv.mockReturnValue({});
  const p = prismaHolder.prisma!;
  p.chatSecret.findMany.mockResolvedValue([]);
  p.chatSecret.deleteMany.mockResolvedValue({ count: 0 });
  p.chatSecret.create.mockResolvedValue({});
  p.workspaceAgentConfig.findUnique.mockResolvedValue(null);
  txHolder.tx!.chatSecret.deleteMany.mockClear();
  txHolder.tx!.chatSecret.create.mockClear();
});

// ─── Vault: writeChatSecrets ─────────────────────────────────────────────────

describe("chatSecretService — writeChatSecrets", () => {
  it("encrypts each original (stored value is ciphertext and decrypts back)", async () => {
    const original = "sk-live-supersecret-value-0123456789abcdef";
    const count = await writeChatSecrets("msg-1", SCOPE, [
      { placeholder: "[SECRET_1]", patternType: "api_key", original, occurrences: 2 },
    ]);

    expect(count).toBe(1);
    const p = prismaHolder.prisma!;
    const tx = txHolder.tx!;
    expect(p.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: "msg-1" },
    });
    expect(order).toEqual(["deleteMany", "create"]);
    const data = (tx.chatSecret.create.mock.calls[0]![0] as { data: Record<string, unknown> })
      .data;
    expect(data).toMatchObject({
      organizationId: "org-1",
      workspaceId: "ws-1",
      chatId: "chat-1",
      messageId: "msg-1",
      placeholder: "[SECRET_1]",
      patternType: "api_key",
      occurrences: 2,
    });
    expect(typeof data.originalEncrypted).toBe("string");
    expect(data.originalEncrypted).not.toBe(original);
    expect(data.originalEncrypted).not.toContain(original);
    expect(encryptionService.decrypt(data.originalEncrypted as string)).toBe(original);

    // No log line ever carries the plaintext (or its ciphertext).
    for (const level of [mockLogger.info, mockLogger.warn, mockLogger.error, mockLogger.debug]) {
      const calls = JSON.stringify(level.mock.calls);
      expect(calls).not.toContain(original);
      expect(calls).not.toContain(String(data.originalEncrypted));
    }
  });

  it("is idempotent per message (deleteMany then create inside one transaction each rewrite)", async () => {
    const entries = [
      { placeholder: "[SECRET_1]", patternType: "api_key", original: "value-1", occurrences: 1 },
    ];
    await writeChatSecrets("msg-1", SCOPE, entries);
    await writeChatSecrets("msg-1", SCOPE, entries);

    const p = prismaHolder.prisma!;
    const tx = txHolder.tx!;
    expect(p.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.chatSecret.deleteMany).toHaveBeenCalledTimes(2);
    expect(tx.chatSecret.deleteMany).toHaveBeenNthCalledWith(1, { where: { messageId: "msg-1" } });
    expect(tx.chatSecret.deleteMany).toHaveBeenNthCalledWith(2, { where: { messageId: "msg-1" } });
    expect(tx.chatSecret.create).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["deleteMany", "create", "deleteMany", "create"]);
  });

  it("returns 0 and touches no DB for an empty entry list", async () => {
    const count = await writeChatSecrets("msg-1", SCOPE, []);
    const p = prismaHolder.prisma!;
    expect(count).toBe(0);
    expect(p.$transaction).not.toHaveBeenCalled();
    expect(p.chatSecret.deleteMany).not.toHaveBeenCalled();
    expect(p.chatSecret.create).not.toHaveBeenCalled();
  });
});

// ─── Vault: listChatSecretsByMessages ────────────────────────────────────────

describe("chatSecretService — listChatSecretsByMessages", () => {
  it("groups by messageId and selects token/type only", async () => {
    const p = prismaHolder.prisma!;
    p.chatSecret.findMany.mockResolvedValue([
      { messageId: "m1", placeholder: "[SECRET_1]", patternType: "api_key" },
      { messageId: "m1", placeholder: "[SECRET_2]", patternType: "email" },
      { messageId: "m2", placeholder: "[SECRET_1]", patternType: "iban" },
    ]);

    const grouped = await listChatSecretsByMessages(["m1", "m2"], SCOPE);
    expect(grouped.get("m1")).toEqual([
      { placeholder: "[SECRET_1]", patternType: "api_key" },
      { placeholder: "[SECRET_2]", patternType: "email" },
    ]);
    expect(grouped.get("m2")).toEqual([
      { placeholder: "[SECRET_1]", patternType: "iban" },
    ]);

    const args = p.chatSecret.findMany.mock.calls[0]![0] as {
      where: unknown;
      select: Record<string, unknown>;
      orderBy: unknown;
    };
    expect(args.where).toEqual({
      messageId: { in: ["m1", "m2"] },
      organizationId: "org-1",
      workspaceId: "ws-1",
      chatId: "chat-1",
    });
    expect(args.select).toEqual({
      messageId: true,
      placeholder: true,
      patternType: true,
    });
    expect(args.select).not.toHaveProperty("originalEncrypted");
    expect(args.orderBy).toEqual({ placeholder: "asc" });
  });

  it("returns an empty Map and does not query for empty input", async () => {
    const p = prismaHolder.prisma!;
    const grouped = await listChatSecretsByMessages([], SCOPE);
    expect(grouped.size).toBe(0);
    expect(p.chatSecret.findMany).not.toHaveBeenCalled();
  });
});

// ─── Vault: findChatSecretRows ────────────────────────────────────────────────

describe("chatSecretService — findChatSecretRows", () => {
  it("scopes by exact messageId, placeholder list and org/workspace/chat (WR-06)", async () => {
    const p = prismaHolder.prisma!;
    p.chatSecret.findMany.mockResolvedValue([]);
    await findChatSecretRows("msg-1", ["[SECRET_1]", "[SECRET_2]"], SCOPE);
    const args = p.chatSecret.findMany.mock.calls[0]![0] as {
      where: unknown;
      select: unknown;
    };
    expect(args.where).toEqual({
      messageId: "msg-1",
      placeholder: { in: ["[SECRET_1]", "[SECRET_2]"] },
      organizationId: "org-1",
      workspaceId: "ws-1",
      chatId: "chat-1",
    });
    expect(args.select).toEqual({
      placeholder: true,
      patternType: true,
      originalEncrypted: true,
      occurrences: true,
    });
  });

  it("returns [] without querying for an empty placeholder list", async () => {
    const p = prismaHolder.prisma!;
    const rows = await findChatSecretRows("msg-1", [], SCOPE);
    expect(rows).toEqual([]);
    expect(p.chatSecret.findMany).not.toHaveBeenCalled();
  });
});

// ─── Vault: resolveChatSecretValues ───────────────────────────────────────────

function vaultRow(
  placeholder: string,
  original: string,
  patternType = "api_key",
  occurrences = 1,
) {
  return {
    placeholder,
    patternType,
    originalEncrypted: encryptionService.encrypt(original),
    occurrences,
  };
}

describe("chatSecretService — resolveChatSecretValues", () => {
  it("returns all values in the request placeholder order", async () => {
    const p = prismaHolder.prisma!;
    p.chatSecret.findMany.mockResolvedValue([
      vaultRow("[SECRET_1]", "val-one"),
      vaultRow("[SECRET_2]", "val-two", "email", 3),
    ]);

    const resolved = await resolveChatSecretValues(
      "msg-1",
      ["[SECRET_2]", "[SECRET_1]"],
      SCOPE,
    );
    expect(resolved).toEqual([
      { placeholder: "[SECRET_2]", value: "val-two", patternType: "email", occurrences: 3 },
      { placeholder: "[SECRET_1]", value: "val-one", patternType: "api_key", occurrences: 1 },
    ]);
    const args = p.chatSecret.findMany.mock.calls[0]![0] as { where: unknown };
    expect(args.where).toEqual({
      messageId: "msg-1",
      placeholder: { in: ["[SECRET_2]", "[SECRET_1]"] },
      organizationId: "org-1",
      workspaceId: "ws-1",
      chatId: "chat-1",
    });
  });

  it("returns null on one missing placeholder with no partial values", async () => {
    const p = prismaHolder.prisma!;
    p.chatSecret.findMany.mockResolvedValue([vaultRow("[SECRET_1]", "val-one")]);
    await expect(
      resolveChatSecretValues("msg-1", ["[SECRET_1]", "[SECRET_2]"], SCOPE),
    ).resolves.toBeNull();
  });

  it("returns null on an extra/mismatched row", async () => {
    const p = prismaHolder.prisma!;
    p.chatSecret.findMany.mockResolvedValue([
      vaultRow("[SECRET_1]", "val-one"),
      vaultRow("[SECRET_2]", "val-two"),
    ]);
    await expect(
      resolveChatSecretValues("msg-1", ["[SECRET_1]"], SCOPE),
    ).resolves.toBeNull();
  });

  it("returns null and logs only the placeholder on decrypt failure", async () => {
    const p = prismaHolder.prisma!;
    const ciphertext = "not-a-valid-ciphertext";
    p.chatSecret.findMany.mockResolvedValue([
      vaultRow("[SECRET_1]", "plain-one"),
      {
        placeholder: "[SECRET_2]",
        patternType: "email",
        originalEncrypted: ciphertext,
        occurrences: 1,
      },
    ]);

    const resolved = await resolveChatSecretValues(
      "msg-1",
      ["[SECRET_1]", "[SECRET_2]"],
      SCOPE,
    );
    expect(resolved).toBeNull();
    expect(mockLogger.error).toHaveBeenCalled();
    const logged = JSON.stringify(mockLogger.error.mock.calls);
    expect(logged).toContain("[SECRET_2]");
    expect(logged).toContain("msg-1");
    expect(logged).not.toContain(ciphertext);
    expect(logged).not.toContain("plain-one");
  });
});

// ─── Vault: deleteChatSecretsForMessage ───────────────────────────────────────

describe("chatSecretService — deleteChatSecretsForMessage", () => {
  it("deletes by messageId and returns the count", async () => {
    const p = prismaHolder.prisma!;
    p.chatSecret.deleteMany.mockResolvedValue({ count: 3 });
    await expect(deleteChatSecretsForMessage("msg-1")).resolves.toBe(3);
    expect(p.chatSecret.deleteMany).toHaveBeenCalledWith({
      where: { messageId: "msg-1" },
    });
  });
});

// ─── Destination predicate (D-01) ─────────────────────────────────────────────

function providerConfig(overrides: Record<string, unknown> = {}) {
  return {
    type: "ollama",
    baseUrl: "http://localhost:11434",
    apiKey: null,
    model: "llama3",
    temperature: 0.7,
    ...overrides,
  };
}

const CHAT = { workspaceId: "ws-1", providerId: "p-chat", model: "m-chat" };

describe("chatDestinationService — isChatDestinationLocal", () => {
  it("returns true for local ollama + local URL + non-:cloud model", async () => {
    mockResolveTurnProviderConfig.mockResolvedValue({ config: providerConfig() });
    await expect(isChatDestinationLocal(CHAT, "user-1")).resolves.toBe(true);

    const p = prismaHolder.prisma!;
    expect(p.workspaceAgentConfig.findUnique).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1" },
    });
    const chainArgs = mockResolveTurnProviderConfig.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(chainArgs).toMatchObject({
      providerId: "p-chat",
      model: "m-chat",
      principalUserId: "user-1",
      strictModelResolution: true,
      agentConfig: null,
      temperature: 0.7,
    });
    expect(chainArgs.env).toEqual({});
  });

  it("forwards the workspace agent config row and its temperature", async () => {
    const p = prismaHolder.prisma!;
    p.workspaceAgentConfig.findUnique.mockResolvedValue({
      providerId: "p-ws",
      model: "m-ws",
      temperature: 0.2,
    });
    mockResolveTurnProviderConfig.mockResolvedValue({ config: providerConfig() });

    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(true);
    const chainArgs = mockResolveTurnProviderConfig.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(chainArgs.agentConfig).toEqual({ providerId: "p-ws", model: "m-ws" });
    expect(chainArgs.temperature).toBe(0.2);
  });

  it("selection override beats chat.providerId/model", async () => {
    mockResolveTurnProviderConfig.mockResolvedValue({ config: providerConfig() });
    await isChatDestinationLocal(CHAT, "user-1", {
      providerId: "p-sel",
      model: "m-sel",
    });
    const chainArgs = mockResolveTurnProviderConfig.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(chainArgs.providerId).toBe("p-sel");
    expect(chainArgs.model).toBe("m-sel");
  });

  it("returns false for a non-ollama provider type", async () => {
    mockResolveTurnProviderConfig.mockResolvedValue({
      config: providerConfig({ type: "openai", baseUrl: "https://api.openai.com/v1" }),
    });
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(false);
    expect(mockResolveOllamaUrl).not.toHaveBeenCalled();
  });

  it("returns false for a :cloud model", async () => {
    mockResolveTurnProviderConfig.mockResolvedValue({
      config: providerConfig({ model: "llama3:cloud" }),
    });
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(false);
  });

  it("returns false for a non-local base URL", async () => {
    mockResolveTurnProviderConfig.mockResolvedValue({
      config: providerConfig({ baseUrl: "https://api.example.com" }),
    });
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(false);
  });

  it("returns false when turn resolution yields a null config", async () => {
    mockResolveTurnProviderConfig.mockResolvedValue({
      config: null,
      missingExplicitModel: "m-chat",
    });
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(false);
  });

  it("returns false and warns with workspaceId and boundary only when resolution throws", async () => {
    mockResolveTurnProviderConfig.mockRejectedValue(new Error("chain boom"));
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(false);
    expect(mockLogger.warn).toHaveBeenCalled();
    const logged = JSON.stringify(mockLogger.warn.mock.calls);
    expect(logged).toContain("ws-1");
    expect(logged).toContain("chat_destination.resolve");
    expect(logged).not.toContain("chain boom");
  });

  it("classifies the resolveOllamaUrl-resolved base URL, not the raw placeholder", async () => {
    mockResolveOllamaUrl.mockReturnValue("http://127.0.0.1:11434");
    mockResolveTurnProviderConfig.mockResolvedValue({
      config: providerConfig({ baseUrl: "http://ollama:11434" }),
    });
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(true);
    expect(mockResolveOllamaUrl).toHaveBeenCalledWith("http://ollama:11434");

    jest.clearAllMocks();
    mockResolveOllamaUrl.mockReturnValue("https://api.ollama.com");
    mockResolveTurnProviderConfig.mockResolvedValue({
      config: providerConfig({ baseUrl: "http://ollama:11434" }),
    });
    await expect(isChatDestinationLocal(CHAT)).resolves.toBe(false);
  });
});

// ─── Phase 281: secret allocator + single-pass masking (D-02/D-04) ────────────

function builtinScanPatterns(): ScanPattern[] {
  return DLP_PATTERNS.filter((pattern) => pattern.enabled !== false).map(
    (pattern) => ({
      type: pattern.type,
      regex: new RegExp(pattern.regex.source, pattern.regex.flags),
    }),
  );
}

describe("chatMaskingService — placeholder allocator", () => {
  it("formats [SECRET_N] tokens", () => {
    expect(formatChatSecretPlaceholder(1)).toBe("[SECRET_1]");
    expect(formatChatSecretPlaceholder(42)).toBe("[SECRET_42]");
  });

  it("skips numbers whose literal token already appears in reserved user text", () => {
    const patterns = builtinScanPatterns();
    const allocator = createSecretAllocator({
      patterns,
      reservedText: "my own [SECRET_1] token",
    });
    const allocation = allocator.next("email", "user@example.com");
    expect(allocation).toEqual({ placeholder: "[SECRET_2]", occurrences: 1 });
    expect(allocator.entries()).toEqual([
      {
        placeholder: "[SECRET_2]",
        patternType: "email",
        original: "user@example.com",
        occurrences: 1,
      },
    ]);
  });

  it("skips candidates that match any active pattern and fails closed after the budget", () => {
    const placeholderBlocker: ScanPattern = {
      type: "placeholder_blocker",
      regex: /\[SECRET_\d+\]/g,
    };
    const patterns = [placeholderBlocker];
    const allocator = createSecretAllocator({ patterns });
    const allocation = allocator.next("email", "user@example.com");
    expect(allocation).toBeNull();
    expect(allocator.isExhausted()).toBe(true);
    expect(allocator.entries()).toEqual([]);
  });
});

describe("chatMaskingService — maskChatSecrets", () => {
  it("numbers matches by first appearance and records originals in memory", () => {
    const patterns = builtinScanPatterns();
    const allocator = createSecretAllocator({ patterns });
    const apiKey = "sk-" + "A".repeat(32);
    const text = `mail user@example.com key ${apiKey} end`;
    const result = maskChatSecrets(text, patterns, allocator, {
      allowVault: true,
    });

    expect(result.maskedText).toBe(
      "mail [SECRET_1] key [SECRET_2] end",
    );
    expect(result.entries).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        original: "user@example.com",
        occurrences: 1,
      },
      {
        placeholder: "[SECRET_2]",
        patternType: "api_key",
        original: apiKey,
        occurrences: 1,
      },
    ]);
    expect(result.matches).toHaveLength(2);
    expect(result.counts).toEqual([
      { type: "api_key", count: 1 },
      { type: "email", count: 1 },
    ]);
  });

  it("numbers placeholders by first appearance in the text, not pattern-list order (D-04)", () => {
    const patterns: ScanPattern[] = [
      { type: "aaa", regex: /AAA/g },
      { type: "bbb", regex: /BBB/g },
    ];
    const allocator = createSecretAllocator({ patterns });
    const result = maskChatSecrets("BBB then AAA", patterns, allocator, {
      allowVault: true,
    });

    expect(result.maskedText).toBe("[SECRET_1] then [SECRET_2]");
    expect(result.entries).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "bbb",
        original: "BBB",
        occurrences: 1,
      },
      {
        placeholder: "[SECRET_2]",
        patternType: "aaa",
        original: "AAA",
        occurrences: 1,
      },
    ]);
  });

  it("reuses one placeholder with occurrences=2 for identical repeated values", () => {
    const patterns = builtinScanPatterns();
    const allocator = createSecretAllocator({ patterns });
    const result = maskChatSecrets(
      "first user@example.com then user@example.com",
      patterns,
      allocator,
      { allowVault: true },
    );
    expect(result.maskedText).toBe("first [SECRET_1] then [SECRET_1]");
    expect(result.entries).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        original: "user@example.com",
        occurrences: 2,
      },
    ]);
    expect(result.counts).toEqual([{ type: "email", count: 2 }]);
  });

  it("fails closed to [REDACTED] with no entries when allocation is exhausted", () => {
    const placeholderBlocker: ScanPattern = {
      type: "placeholder_blocker",
      regex: /\[SECRET_\d+\]/g,
    };
    const email: ScanPattern = {
      type: "email",
      regex:
        /(?<![\p{L}\p{N}_])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}(?![\p{L}\p{N}_])/gu,
    };
    const patterns = [email, placeholderBlocker];
    const allocator = createSecretAllocator({ patterns });
    const result = maskChatSecrets("user@example.com", patterns, allocator, {
      allowVault: true,
    });
    expect(result.maskedText).toBe("[REDACTED]");
    expect(result.maskedText).not.toContain("[SECRET_");
    expect(result.entries).toEqual([]);
    expect(result.matches).toEqual([{ type: "email", index: 0, length: 16 }]);
  });

  it("produces output that is idempotent under the same active pattern set", () => {
    const patterns = builtinScanPatterns();
    const allocator = createSecretAllocator({ patterns });
    const apiKey = "sk-" + "B".repeat(40);
    const result = maskChatSecrets(
      `user@example.com and ${apiKey} and 4111111111111111`,
      patterns,
      allocator,
      { allowVault: true },
    );
    expect(result.entries).toHaveLength(3);
    const rescan = scanWithPatterns(result.maskedText, patterns);
    expect(rescan.hasMatch).toBe(false);
    expect(rescan.matches).toEqual([]);
  });

  it("allowVault=false emits [REDACTED] and records no entries", () => {
    const patterns = builtinScanPatterns();
    const allocator = createSecretAllocator({ patterns });
    const result = maskChatSecrets(
      "mail user@example.com key sk-" + "C".repeat(32),
      patterns,
      allocator,
      { allowVault: false },
    );
    expect(result.maskedText).toBe("mail [REDACTED] key [REDACTED]");
    expect(result.entries).toEqual([]);
    expect(result.matches).toHaveLength(2);
  });

  it("inserts replacement tokens literally when the original contains $& or $1", () => {
    const dollarPattern: ScanPattern = {
      type: "dollar_token",
      regex: /\$[&1]/g,
    };
    const patterns = [dollarPattern];
    const allocator = createSecretAllocator({ patterns });
    const result = maskChatSecrets("before $& mid $1 after", patterns, allocator, {
      allowVault: true,
    });
    expect(result.maskedText).toBe("before [SECRET_1] mid [SECRET_2] after");
    expect(result.entries.map((entry) => entry.original)).toEqual(["$&", "$1"]);
  });

  it("leaves document [CLASS_N] tokens untouched and never allocates a class token", () => {
    const patterns = builtinScanPatterns();
    const allocator = createSecretAllocator({ patterns });
    const result = maskChatSecrets(
      "[PERSON_1] mail user@example.com",
      patterns,
      allocator,
      { allowVault: true },
    );
    expect(result.maskedText).toBe("[PERSON_1] mail [SECRET_1]");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]!.placeholder).toMatch(/^\[SECRET_[1-9][0-9]{0,4}\]$/);
    expect(result.entries[0]!.placeholder).not.toMatch(/^\[PERSON_/);
  });
});

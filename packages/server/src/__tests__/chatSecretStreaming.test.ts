// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-09) — pattern-aware streaming holdback unit battery
 * (Postgres-free; logger and dlpPatternService mocked lazily).
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockGetActiveCompiledPatterns = jest.fn();
const mockLogDbFallback = jest.fn();
jest.mock("../services/dlpPatternService", () => ({
  __esModule: true,
  getActiveCompiledPatterns: (...args: unknown[]) =>
    mockGetActiveCompiledPatterns(...args),
  logDbFallback: (...args: unknown[]) => mockLogDbFallback(...args),
}));

// Route-level SSE harness mocks (Phase 281 plan 04 Task 2). The pure unit
// battery above never imports these modules; the route describes at the
// bottom of this file exercise the real streaming chat route end-to-end.
jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));
jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  getFeatureLimit: jest.fn(() => Infinity),
}));
jest.mock("../agent/orchestrator", () => ({
  runAgent: jest.fn(),
  runAgentStreaming: jest.fn(),
}));
jest.mock("../agent/builtinSkills", () => ({}));
jest.mock("../services/templateService", () => ({
  seedTemplates: jest.fn(),
  resolveSystemPrompt: jest.fn(),
  resolveSkills: jest.fn(),
  getTemplateForWorkspace: jest.fn(),
}));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
}));
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return { ...actual, isChatDestinationLocal: jest.fn() };
});
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/wikiLinkService", () => ({
  resolveWikilinks: jest.fn().mockResolvedValue([]),
  extractWikilinkSlugs: jest.fn().mockReturnValue([]),
}));
jest.mock("../services/widgetAnalyticsService", () => ({ recordWidgetEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/postProcessingService", () => ({
  generateAutoTitle: jest.fn().mockResolvedValue(undefined),
  generateTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
  generateBatchedTitleTagsAndFollowUps: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../routes/push", () => {
  const express = jest.requireActual("express");
  return { __esModule: true, default: express.Router(), sendPushNotification: jest.fn().mockResolvedValue(undefined) };
});

let jwtUser: Record<string, unknown> = { roles: [] };
let apiKeyUser: Record<string, unknown> = { roles: [] };
jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) { _res.status(401).json({ error: "Authentication required" }); return; }
    req.userId = "admin-001";
    req.user = jwtUser;
    next();
  },
  apiKeyMiddleware: (req: any, _res: any, next: any) => {
    req.userId = "service-account-001";
    req.user = apiKeyUser;
    next();
  },
}));
jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: () => (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
  resolveWorkspaceRole: jest.fn().mockResolvedValue("editor"),
}));

import { EventEmitter } from "events";
import http from "http";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { runAgentStreaming } from "../agent/orchestrator";
import { logEvent } from "../services/eventLogService";
import { getSetting } from "../services/systemConfigService";
import { handleChatStream } from "../routes/chat";
import { isChatDestinationLocal } from "../services/chatDestinationService";
import { decrypt as decryptValue } from "../services/encryptionService";
import { registerFilter } from "../filters/filterRegistry";
import dlpPlugin from "../filters/plugins/dlp";
import { logger } from "../utils/logger";
import { generateTestToken } from "./helpers/mockAuth";
import {
  createSecretAllocator,
  createStreamingSecretScanner,
  maskChatSecrets,
  type StreamingSecretScanner,
} from "../services/chatMaskingService";
import {
  DLP_PATTERNS,
  resolveActiveScanPatterns,
  type ScanPattern,
} from "../services/dlpFilter";

const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
};

function builtinScanPatterns(): ScanPattern[] {
  return DLP_PATTERNS.filter((pattern) => pattern.enabled !== false).map(
    (pattern) => ({
      type: pattern.type,
      regex: new RegExp(pattern.regex.source, pattern.regex.flags),
    }),
  );
}

function runStream(
  scanner: StreamingSecretScanner,
  chunks: string[],
): { output: string; safePrefixes: string[] } {
  const safePrefixes: string[] = [];
  let output = "";
  for (const chunk of chunks) {
    const result = scanner.push(chunk);
    safePrefixes.push(result.safePrefix);
    output += result.safePrefix;
  }
  const flushed = scanner.flush();
  output += flushed.text;
  return { output, safePrefixes };
}

function expectNoFragments(safePrefixes: string[], secret: string): void {
  for (const prefix of safePrefixes) {
    expect(prefix).not.toContain(secret);
    for (let start = 0; start + 4 <= secret.length; start++) {
      expect(prefix).not.toContain(secret.slice(start, start + 4));
    }
  }
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("chatSecretStreaming — built-in holdback", () => {
  const apiKey = "sk-" + "Q7w8E9r0T1y2U3i4O5p6A7s8D9f0G1h2";
  const fullText = `prefix ${apiKey} suffix`;

  it("api_key split at every single-character boundary yields exactly one placeholder", () => {
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: true,
    });
    const chunks = Array.from(fullText);
    const { output, safePrefixes } = runStream(scanner, chunks);

    expectNoFragments(safePrefixes, apiKey);
    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("sk-");
    }
    expect(output).toBe("prefix [SECRET_1] suffix");
    expect(scanner.entries()).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "api_key",
        original: apiKey,
        occurrences: 1,
      },
    ]);
  });

  it("api_key split across every two-chunk boundary never leaks a raw fragment", () => {
    for (let split = 0; split <= fullText.length; split++) {
      const scanner = createStreamingSecretScanner({
        patterns: builtinScanPatterns(),
        allowVault: true,
      });
      const { output, safePrefixes } = runStream(scanner, [
        fullText.slice(0, split),
        fullText.slice(split),
      ]);
      expectNoFragments(safePrefixes, apiKey);
      expect(output).toBe("prefix [SECRET_1] suffix");
    }
  });

  it("100-char api_key longer than the legacy 64-char holdback never leaks its tail", () => {
    const longKey = ("sk-" + "Ab1".repeat(34)).slice(0, 103);
    const text = `token ${longKey} done`;
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: true,
    });
    const chunks = text.match(/.{1,7}/g) ?? [text];
    const { output, safePrefixes } = runStream(scanner, chunks);

    expectNoFragments(safePrefixes, longKey);
    expect(output).toBe("token [SECRET_1] done");
    expect(output).not.toContain(longKey.slice(-20));
    expect(scanner.entries()).toHaveLength(1);
  });

  it("email split across token boundaries is held until terminated", () => {
    const email = "alice.smith+tag@example-domain.co.uk";
    const text = `contact ${email} please`;
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: true,
    });
    const { output, safePrefixes } = runStream(scanner, text.split(""));

    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("@");
    }
    expectNoFragments(safePrefixes, email);
    expect(output).toBe("contact [SECRET_1] please");
    expect(scanner.entries()).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        original: email,
        occurrences: 1,
      },
    ]);
  });

  it("multi-line private key fed line-by-line emits one placeholder and no raw fragment", () => {
    const body =
      "MIIEpAIBAAKCAQEA7bq98cXr2Yz4Wn6Vp0Ls3Jt8Gh1Kd5Ef9Mn2Qr7St4Uv6Wx8Yz0Ab3Cd5Ef7Gh9Ij1Kl3Mn5Op7Qr9St1";
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`;
    const lines = pem.split(/(?<=\n)/);
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: true,
    });
    const { output, safePrefixes } = runStream(scanner, lines);

    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("BEGIN");
      expect(prefix).not.toContain("PRIVATE KEY");
      expect(prefix).not.toContain("END");
      expect(prefix).not.toContain(body.slice(0, 12));
    }
    expect(output).toBe("[SECRET_1]");
    expect(scanner.entries()).toHaveLength(1);
    expect(scanner.entries()[0]).toMatchObject({
      placeholder: "[SECRET_1]",
      patternType: "private_key",
      original: pem,
    });
  });

  it("multi-line private key with allowVault=false yields [REDACTED] and no entries", () => {
    const pem =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7bq98cXr2Yz4Wn6Vp0Ls3Jt8Gh1Kd5Ef9Mn2Qr7St4\n-----END RSA PRIVATE KEY-----";
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: false,
    });
    const { output, safePrefixes } = runStream(scanner, pem.split(/(?<=\n)/));

    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("BEGIN");
      expect(prefix).not.toContain("PRIVATE KEY");
    }
    expect(output).toBe("[REDACTED]");
    expect(scanner.entries()).toEqual([]);
  });

  it("unterminated private-key block is masked at flush, never emitted raw", () => {
    const body = "MIIEpAIBAAKCAQEA7bq98cXr2Yz4Wn6Vp0Ls3Jt8Gh1Kd5Ef9Mn2Qr7St4";
    const unterminated = `-----BEGIN RSA PRIVATE KEY-----\n${body}`;
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: true,
    });
    const { output, safePrefixes } = runStream(scanner, [
      "-----BEGIN RSA PRIVATE KEY-----\n",
      `${body}`,
    ]);

    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("BEGIN");
      expect(prefix).not.toContain(body.slice(0, 12));
    }
    expect(output).toBe("[SECRET_1]");
    expect(scanner.entries()).toHaveLength(1);
    expect(scanner.entries()[0]).toMatchObject({
      patternType: "private_key",
      original: unterminated,
    });
  });

  it("unterminated private-key block at flush respects allowVault=false", () => {
    const body = "MIIEpAIBAAKCAQEA7bq98cXr2Yz4Wn6Vp0Ls3Jt8Gh1Kd5Ef9Mn2Qr7St4";
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: false,
    });
    const { output } = runStream(scanner, [
      "-----BEGIN RSA PRIVATE KEY-----\n",
      body,
    ]);
    expect(output).not.toContain("BEGIN");
    expect(output).not.toContain(body.slice(0, 12));
    expect(output).toContain("[REDACTED]");
    expect(scanner.entries()).toEqual([]);
  });
});

describe("chatSecretStreaming — boundary-aware builtin holdback (WR-07)", () => {
  function patternOf(type: string): ScanPattern {
    const raw = DLP_PATTERNS.find((pattern) => pattern.type === type);
    if (!raw) throw new Error(`missing builtin pattern ${type}`);
    return { type: raw.type, regex: new RegExp(raw.regex.source, raw.regex.flags) };
  }

  function expectRawNoEntries(patterns: ScanPattern[], chunks: string[], raw: string): void {
    const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
    const { output, safePrefixes } = runStream(scanner, chunks);
    expect(output).toBe(raw);
    expect(scanner.entries()).toEqual([]);
    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("[SECRET_");
    }
  }

  it("does not fabricate an api_key match when 'sk-' starts inside a word", () => {
    const tail = "A".repeat(32);
    expectRawNoEntries([patternOf("api_key")], ["task-", tail, " end"], `task-${tail} end`);
  });

  it("does not fabricate a credit_card match after a preceding letter", () => {
    const text = "abc4111111111111111 end";
    expectRawNoEntries(
      [patternOf("credit_card")],
      ["abc", "4111111111111111", " end"],
      text,
    );
  });

  it("does not fabricate an ssn match after a preceding letter", () => {
    const text = "a123-45-6789 end";
    expectRawNoEntries([patternOf("ssn")], ["a", "123-45-6789", " end"], text);
  });

  it("does not fabricate a codice_fiscale match after a lowercase letter", () => {
    const text = "aABCDEF12G34H567 end";
    expectRawNoEntries(
      [patternOf("it_codice_fiscale")],
      ["a", "ABCDEF12G34H567", " end"],
      text,
    );
  });

  it("does not fabricate an iban match after a lowercase letter", () => {
    const text = "aAB1234567890123456 end";
    expectRawNoEntries(
      [patternOf("iban")],
      ["a", "AB1234567890123456", " end"],
      text,
    );
  });

  it("does not fabricate an eu_phone match after a preceding letter", () => {
    const text = "a1234567890 end";
    expectRawNoEntries(
      [patternOf("eu_phone")],
      ["a", "1234567890", " end"],
      text,
    );
  });

  it("does not fabricate an it_vat_iva match when the label starts inside a word", () => {
    const text = "aPartita IVA 12345678901 end";
    expectRawNoEntries(
      [patternOf("it_vat_iva")],
      ["a", "Partita IVA 12345678901", " end"],
      text,
    );
  });

  it("keeps the blocking predecessor when a partial prefix is split mid-prefix (WR-09)", () => {
    const tail = "A".repeat(32);
    expectRawNoEntries([patternOf("api_key")], ["tas", `k-${tail} end`], `task-${tail} end`);
    expectRawNoEntries(
      [patternOf("aws_key")],
      ["aA", `KIA${"A".repeat(16)} end`],
      `aAKIA${"A".repeat(16)} end`,
    );
    expectRawNoEntries(
      [patternOf("it_vat_iva")],
      ["aP", "artita IVA 12345678901 end"],
      "aPartita IVA 12345678901 end",
    );
    expectRawNoEntries(
      [patternOf("iban")],
      ["aA", "B1234567890123456 end"],
      "aAB1234567890123456 end",
    );
  });

  it("recognizes an astral Unicode letter as a credit_card lookbehind blocker (WR-09)", () => {
    const text = "\u{10400}4111111111111111 end";
    expectRawNoEntries(
      [patternOf("credit_card")],
      ["\u{10400}4111111111111111", " end"],
      text,
    );
  });

  it("matches full-text masking at every split point and per character for every builtin (WR-09)", () => {
    const samples: Array<{ type: string; text: string }> = [
      { type: "email", text: "x alice.smith@example.com y" },
      { type: "credit_card", text: "x 4111111111111111 y" },
      { type: "api_key", text: "x sk-" + "A".repeat(32) + " y" },
      { type: "ssn", text: "x 123-45-6789 y" },
      { type: "aws_key", text: "x AKIA" + "A".repeat(16) + " y" },
      {
        type: "private_key",
        text: "x -----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY----- y",
      },
      { type: "it_vat_iva", text: "x Partita IVA 12345678901 y" },
      { type: "it_codice_fiscale", text: "x ABCDEF12G34H567 y" },
      { type: "iban", text: "x AB1234567890123456 y" },
      { type: "eu_phone", text: "x 1234567890 y" },
    ];
    for (const { type, text } of samples) {
      const patterns = [patternOf(type)];
      const full = maskChatSecrets(text, patterns, createSecretAllocator({ patterns }), {
        allowVault: true,
      });
      for (let split = 0; split <= text.length; split++) {
        const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
        const { output } = runStream(scanner, [text.slice(0, split), text.slice(split)]);
        expect({ type, split, output }).toEqual({ type, split, output: full.maskedText });
      }
      const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
      expect({ type, output: runStream(perChar, Array.from(text)).output }).toEqual({
        type,
        output: full.maskedText,
      });
    }
  });

  it("does not fabricate a match when a word character terminates the value (WR-13)", () => {
    const samples: Array<{ type: string; text: string }> = [
      { type: "credit_card", text: "4111111111111111a" },
      { type: "credit_card", text: "4111111111111111\u{10400}" },
      { type: "api_key", text: "sk-" + "A".repeat(32) + "_" },
      { type: "aws_key", text: "x AKIA" + "A".repeat(16) + "y" },
      { type: "ssn", text: "123-45-6789a" },
      { type: "eu_phone", text: "1234567890a" },
      { type: "iban", text: "AB1234567890123456a" },
      { type: "it_vat_iva", text: "Partita IVA 12345678901a" },
      { type: "it_codice_fiscale", text: "ABCDEF12G34H567a" },
    ];
    for (const { type, text } of samples) {
      const patterns = [patternOf(type)];
      const full = maskChatSecrets(text, patterns, createSecretAllocator({ patterns }), {
        allowVault: true,
      });
      // Single push must agree with full-text masking (no fabricated secret).
      const single = createStreamingSecretScanner({ patterns, allowVault: true });
      const singleRun = runStream(single, [text]);
      expect({ type, single: singleRun.output, entries: single.entries() }).toEqual({
        type,
        single: full.maskedText,
        entries: [],
      });
      // Every split point must also agree with full-text masking.
      for (let split = 0; split <= text.length; split++) {
        const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
        const { output } = runStream(scanner, [text.slice(0, split), text.slice(split)]);
        expect({ type, split, output, entries: scanner.entries() }).toEqual({
          type,
          split,
          output: full.maskedText,
          entries: full.entries,
        });
      }
      // Per-character streaming must agree too.
      const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
      const perCharOut = runStream(perChar, Array.from(text));
      expect({ type, output: perCharOut.output, entries: perChar.entries() }).toEqual({
        type,
        output: full.maskedText,
        entries: full.entries,
      });
    }
  });
});

describe("chatSecretStreaming — boundary context under mixed holds (WR-14)", () => {
  const patterns: ScanPattern[] = [
    { type: "api_key", regex: /\b(sk-[a-zA-Z0-9]{32,})\b/g },
    { type: "custom_bounded", regex: /ZZ[0-9]{1}/g, replacement: "[REDACTED]" },
  ];
  const text = "task-" + "A".repeat(32) + " end";

  function fullMask(raw: string) {
    return maskChatSecrets(raw, patterns, createSecretAllocator({ patterns }), {
      allowVault: true,
    });
  }

  it("keeps the predecessor when a bounded custom pattern cuts the buffer early", () => {
    const full = fullMask(text);
    expect(full.maskedText).toBe(text);
    expect(full.entries).toEqual([]);

    // Exact reviewer reproduction: chunks ["task-A", "A"*31 + " end"].
    const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
    const { output } = runStream(scanner, ["task-A", "A".repeat(31) + " end"]);
    expect(output).toBe(text);
    expect(scanner.entries()).toEqual([]);

    // Single push and every split point must agree with full-text masking.
    const single = createStreamingSecretScanner({ patterns, allowVault: true });
    expect(runStream(single, [text]).output).toBe(text);
    expect(single.entries()).toEqual([]);
    for (let split = 0; split <= text.length; split++) {
      const splitScanner = createStreamingSecretScanner({ patterns, allowVault: true });
      const { output: splitOut } = runStream(splitScanner, [
        text.slice(0, split),
        text.slice(split),
      ]);
      expect({ split, out: splitOut, entries: splitScanner.entries() }).toEqual({
        split,
        out: text,
        entries: [],
      });
    }
    const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
    expect(runStream(perChar, Array.from(text)).output).toBe(text);
    expect(perChar.entries()).toEqual([]);
  });

  it("still masks a real secret when the bounded custom pattern is active", () => {
    const raw = "task sk-" + "A".repeat(32) + " end";
    const full = fullMask(raw);
    expect(full.maskedText).toBe("task [SECRET_1] end");
    for (let split = 0; split <= raw.length; split++) {
      const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
      const { output } = runStream(scanner, [raw.slice(0, split), raw.slice(split)]);
      expect({ split, output }).toEqual({ split, output: full.maskedText });
    }
  });
});

describe("chatSecretStreaming — custom pattern holdback", () => {
  it("holds a literal-prefix custom pattern from the prefix until complete", () => {
    const patterns: ScanPattern[] = [
      { type: "custom_token", regex: /TOKEN-[A-Z]+/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("before TOKEN-");
    expect(p1.safePrefix).toBe("before ");
    expect(p1.remaining).toBe("TOKEN-");

    const p2 = scanner.push("ABC");
    expect(p2.safePrefix).toBe("");
    expect(p2.remaining).toBe("TOKEN-ABC");

    const p3 = scanner.push(" after");
    expect(p3.safePrefix).toBe("[SECRET_1] after");
    expect(p3.remaining).toBe("");

    const flushed = scanner.flush();
    expect(flushed.text).toBe("");
    expect(flushed.entries).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "custom_token",
        original: "TOKEN-ABC",
        occurrences: 1,
      },
    ]);
  });

  it("holds every unresolved prefix occurrence, not only the last (CR-01)", () => {
    const patterns: ScanPattern[] = [
      { type: "aws_custom", regex: /AKIA[A-Z0-9]+:/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("AKIA123AKIA456X");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("AKIA123AKIA456X");

    const p2 = scanner.push(":foo");
    expect(p2.safePrefix).toBe("[SECRET_1]foo");
    expect(p2.remaining).toBe("");
    expect(scanner.entries()).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "aws_custom",
        original: "AKIA123AKIA456X:",
        occurrences: 1,
      },
    ]);
  });

  it("holds an earlier prefix occurrence when a later one already terminates (CR-01)", () => {
    const patterns: ScanPattern[] = [
      { type: "password_token", regex: /password=[^\s]+!/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("password=abcpassword=defX");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("password=abcpassword=defX");

    const p2 = scanner.push("!");
    expect(p2.safePrefix).toBe("");
    expect(p2.remaining).toBe("password=abcpassword=defX!");

    const flushed = scanner.flush();
    expect(flushed.text).toBe("[SECRET_1]");
    expect(scanner.entries()[0]?.original).toBe("password=abcpassword=defX!");
  });

  it("fails closed for a lookbehind custom pattern instead of using a zero-width bound (CR-02)", () => {
    const patterns: ScanPattern[] = [
      { type: "lookbehind_custom", regex: /(?<=foo)bar/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("foo");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("foo");

    const p2 = scanner.push("bar");
    expect(p2.safePrefix).toBe("");
    expect(p2.remaining).toBe("foobar");

    const flushed = scanner.flush();
    expect(flushed.text).toBe("foo[SECRET_1]");
    expect(scanner.entries()[0]?.original).toBe("bar");
  });

  it("holds a lookahead custom pattern until its lookahead context is present (CR-02)", () => {
    const patterns: ScanPattern[] = [
      { type: "lookahead_custom", regex: /bar(?=baz)/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("bar");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("bar");

    const p2 = scanner.push("baz");
    expect(p2.safePrefix).toBe("[SECRET_1]baz");
    expect(p2.remaining).toBe("");
    expect(scanner.entries()[0]?.original).toBe("bar");
  });

  it("falls back to the custom profile when a builtin source carries an unsupported flag (CR-03)", () => {
    const patterns: ScanPattern[] = [
      { type: "api_key_ci", regex: /\b(sk-[a-zA-Z0-9]{32,})\b/gi },
    ];
    const secret = "SK-" + "A".repeat(32);
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const { output, safePrefixes } = runStream(scanner, (secret + " done").split(""));
    expectNoFragments(safePrefixes, secret);
    expect(output).toBe("[SECRET_1] done");
    expect(scanner.entries()[0]?.original).toBe(secret);
  });

  it("holds overlapping literal-prefix occurrences so no fragment leaks raw (CR-04)", () => {
    const patterns: ScanPattern[] = [
      { type: "aws_digit", regex: /AKIA[0-9]+:/g },
    ];
    const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
    const { output, safePrefixes } = runStream(scanner, ["AKIA", "KIA12", ":", " tail"]);

    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("AKIA");
      expect(prefix).not.toContain("KIA12");
    }
    expect(output).toBe("AKI[SECRET_1] tail");
    expect(scanner.entries()).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "aws_digit",
        original: "AKIA12:",
        occurrences: 1,
      },
    ]);

    const aaPatterns: ScanPattern[] = [{ type: "aa", regex: /aa[0-9]+:/g }];
    const aaScanner = createStreamingSecretScanner({ patterns: aaPatterns, allowVault: true });
    expect(runStream(aaScanner, ["aaa12:"]).output).toBe("a[SECRET_1]");
  });

  it("rejects a builtin source clone whose semantic flags differ (missing u for \\p{...}) (CR-05)", () => {
    const emailRaw = DLP_PATTERNS.find((pattern) => pattern.type === "email")!;
    const patterns: ScanPattern[] = [
      { type: "email_no_u", regex: new RegExp(emailRaw.regex.source, "g") },
    ];
    const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
    const { output, safePrefixes } = runStream(scanner, ["p@{", "L}.LL", " done"]);
    // Falling back to the custom profile fails closed: nothing is emitted raw
    // and the flush mask catches every match the non-u regex produces.
    expect(output).toBe("[SECRET_1] done");
    expect(scanner.entries().map((entry) => entry.original)).toEqual(["p@{L}.LL"]);
    for (const prefix of safePrefixes) {
      expect(prefix).not.toContain("p@{");
    }
  });

  it("masks every occurrence and never loops when a custom regex lacks g (CR-06)", () => {
    const patterns: ScanPattern[] = [
      { type: "custom_nog", regex: /aa[0-9]+:/u, replacement: "[REDACTED]" },
    ];
    const text = "first aa12: then aa34: end";
    const full = maskChatSecrets(text, patterns, null, { allowVault: false });
    expect(full.maskedText).toBe("first [REDACTED] then [REDACTED] end");

    const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
    const { output } = runStream(scanner, [text]);
    expect(output).toBe("first [SECRET_1] then [SECRET_2] end");
    expect(scanner.entries()).toHaveLength(2);
  });

  it("releases a provably terminated prefix candidate so the stream continues (WR-08)", () => {
    const patterns: ScanPattern[] = [
      { type: "aws_custom", regex: /AKIA[A-Z0-9]+:/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    // `a` can never be consumed by [A-Z0-9]+ nor by the ':' terminator, so the
    // candidate at 0 is dead and the text after it must not stall until flush.
    const p1 = scanner.push("before AKIA12a");
    expect(p1.safePrefix).toBe("before AKIA12a");
    expect(p1.remaining).toBe("");

    const p2 = scanner.push(" after");
    expect(p2.safePrefix).toBe(" after");
    expect(p2.remaining).toBe("");
    expect(scanner.entries()).toEqual([]);
  });

  it("releases a terminated custom candidate for a negated-class pattern (WR-08)", () => {
    const patterns: ScanPattern[] = [
      { type: "password_token", regex: /password=[^\s]+!/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("password=abc def");
    expect(p1.safePrefix).toBe("password=abc def");
    expect(p1.remaining).toBe("");
    expect(scanner.entries()).toEqual([]);
  });

  it("still holds a completable custom prefix until a terminating character arrives", () => {
    const patterns: ScanPattern[] = [
      { type: "aws_custom", regex: /AKIA[A-Z0-9]+:/g },
    ];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("AKIA12");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("AKIA12");
    const p2 = scanner.push(": done");
    expect(p2.safePrefix).toBe("[SECRET_1] done");
    expect(scanner.entries()[0]?.original).toBe("AKIA12:");
  });

  it("fails closed for an unbounded custom pattern with no derivable prefix", () => {
    // /Q[A-Z]+/ has only one leading literal (no >=2 literal prefix) and an
    // unbounded quantifier — the scanner must hold the whole pending buffer
    // until flush. The chosen pattern does not match [SECRET_N] tokens, so
    // the vault placeholder remains allocatable.
    const patterns: ScanPattern[] = [{ type: "q_token", regex: /Q[A-Z]+/g }];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("hello QABC def");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("hello QABC def");

    const p2 = scanner.push(" QXYZ");
    expect(p2.safePrefix).toBe("");
    expect(p2.remaining).toBe("hello QABC def QXYZ");

    const flushed = scanner.flush();
    expect(flushed.text).toBe("hello [SECRET_1] def [SECRET_2]");
    expect(scanner.entries()).toHaveLength(2);

    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(mockLogger.warn.mock.calls);
    expect(logged).toContain("q_token");
    expect(logged).not.toContain("hello");
    expect(logged).not.toContain("QABC");
    expect(logged).not.toContain("QXYZ");
  });

  it("holds a bounded custom pattern by its derived maximum width", () => {
    const patterns: ScanPattern[] = [{ type: "z_pair", regex: /Z{2}/g }];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("before ZZ");
    expect(p1.safePrefix).toBe("before ");
    expect(p1.remaining).toBe("ZZ");

    const flushed = scanner.flush();
    expect(flushed.text).toBe("[SECRET_1]");
    expect(scanner.entries()[0]?.original).toBe("ZZ");
  });
});

describe("chatSecretStreaming — custom named capture groups (CR-07)", () => {
  const patterns: ScanPattern[] = [
    { type: "custom_named", regex: /TOKEN-(?<rest>[A-Z]+)/g, replacement: "[REDACTED]" },
  ];
  const secret = "TOKEN-ABC";
  const text = `hello ${secret} rest`;

  it("masks the match in full-text with allowVault on and off", () => {
    const vaulted = maskChatSecrets(
      text,
      patterns,
      createSecretAllocator({ patterns }),
      { allowVault: true },
    );
    expect(vaulted.maskedText).toBe("hello [SECRET_1] rest");
    expect(vaulted.entries.map((entry) => entry.original)).toEqual([secret]);

    const redacted = maskChatSecrets(text, patterns, null, { allowVault: false });
    expect(redacted.maskedText).toBe("hello [REDACTED] rest");
    expect(redacted.entries).toEqual([]);
  });

  it("masks when the match arrives after an emitted prefix", () => {
    // Exact reviewer reproduction: "hello " is emitted before the secret chunk.
    const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
    const first = scanner.push("hello ");
    expect(first.safePrefix).toBe("hello ");

    const { output, safePrefixes } = runStream(scanner, [`${secret} rest`]);
    expect(first.safePrefix + output).toBe("hello [SECRET_1] rest");
    expect(scanner.entries().map((entry) => entry.original)).toEqual([secret]);
    expect(first.safePrefix).not.toContain(secret);
    for (const prefix of safePrefixes) expect(prefix).not.toContain(secret);
  });

  it("never emits a raw fragment with allowVault=false", () => {
    const scanner = createStreamingSecretScanner({ patterns, allowVault: false });
    const first = scanner.push("hello ");
    const { output, safePrefixes } = runStream(scanner, [`${secret} rest`]);
    expect(first.safePrefix + output).toBe("hello [REDACTED] rest");
    expect(scanner.entries()).toEqual([]);
    for (const prefix of [first.safePrefix, ...safePrefixes]) {
      expect(prefix).not.toContain(secret);
      expect(prefix).not.toContain("TOKEN-");
    }
  });

  it("matches full-text masking at every split point", () => {
    const full = maskChatSecrets(text, patterns, createSecretAllocator({ patterns }), {
      allowVault: true,
    });
    expect(full.maskedText).toBe("hello [SECRET_1] rest");
    for (let split = 0; split <= text.length; split++) {
      const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
      const { output, safePrefixes } = runStream(scanner, [
        text.slice(0, split),
        text.slice(split),
      ]);
      expect({
        split,
        output,
        entries: scanner.entries().map((entry) => entry.original),
      }).toEqual({
        split,
        output: full.maskedText,
        entries: [secret],
      });
      for (const prefix of safePrefixes) expect(prefix).not.toContain(secret);
    }
  });
});

describe("chatSecretStreaming — unpaired high surrogate holds complete matches (CR-08)", () => {
  function patternOf(type: string): ScanPattern {
    const raw = DLP_PATTERNS.find((pattern) => pattern.type === type);
    if (!raw) throw new Error(`missing builtin pattern ${type}`);
    return { type: raw.type, regex: new RegExp(raw.regex.source, raw.regex.flags) };
  }

  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----";
  const samples: Array<{ type: string; secret: string }> = [
    { type: "api_key", secret: "sk-" + "A".repeat(32) },
    { type: "email", secret: "alice.smith@example.com" },
    { type: "credit_card", secret: "4111111111111111" },
    { type: "ssn", secret: "123-45-6789" },
    { type: "aws_key", secret: "AKIA" + "A".repeat(16) },
    { type: "private_key", secret: pem },
    { type: "it_vat_iva", secret: "Partita IVA 12345678901" },
    { type: "it_codice_fiscale", secret: "ABCDEF12G34H567Z" },
    { type: "iban", secret: "AB1234567890123456" },
    { type: "eu_phone", secret: "1234567890" },
  ];

  it("masks every builtin for trailing and mid-buffer unpaired high surrogates", () => {
    for (const { type, secret } of samples) {
      const patterns = [patternOf(type)];
      for (const [label, raw, suffix] of [
        ["trailing", `${secret}\uD800`, ""],
        ["middle", `${secret}\uD800 tail`, " tail"],
      ] as const) {
        const full = maskChatSecrets(
          raw,
          patterns,
          createSecretAllocator({ patterns }),
          { allowVault: true },
        );
        expect({ type, label, full: full.maskedText }).toEqual({
          type,
          label,
          full: `[SECRET_1]\uD800${suffix}`,
        });

        const single = createStreamingSecretScanner({ patterns, allowVault: true });
        const singleRun = runStream(single, [raw]);
        expect({
          type,
          label,
          mode: "single",
          output: singleRun.output,
          entries: single.entries(),
        }).toEqual({
          type,
          label,
          mode: "single",
          output: full.maskedText,
          entries: full.entries,
        });

        for (let split = 0; split <= raw.length; split++) {
          const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
          const { output } = runStream(scanner, [
            raw.slice(0, split),
            raw.slice(split),
          ]);
          expect({ type, label, split, output, entries: scanner.entries() }).toEqual({
            type,
            label,
            split,
            output: full.maskedText,
            entries: full.entries,
          });
        }

        const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
        const perCharRun = runStream(perChar, Array.from(raw));
        expect({
          type,
          label,
          mode: "perChar",
          output: perCharRun.output,
          entries: perChar.entries(),
        }).toEqual({
          type,
          label,
          mode: "perChar",
          output: full.maskedText,
          entries: full.entries,
        });
      }
    }
  });

  it("holds a bounded custom match when an unpaired high surrogate follows it", () => {
    const patterns: ScanPattern[] = [
      { type: "custom_bounded", regex: /ZZ[0-9]{1}/g, replacement: "[REDACTED]" },
    ];
    const raw = "ZZ1\uD83Dab";
    const full = maskChatSecrets(
      raw,
      patterns,
      createSecretAllocator({ patterns }),
      { allowVault: true },
    );
    expect(full.maskedText).toBe("[SECRET_1]\uD83Dab");

    const single = createStreamingSecretScanner({ patterns, allowVault: true });
    expect(runStream(single, [raw]).output).toBe(full.maskedText);
    expect(single.entries()).toEqual(full.entries);

    for (let split = 0; split <= raw.length; split++) {
      const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
      const { output } = runStream(scanner, [
        raw.slice(0, split),
        raw.slice(split),
      ]);
      expect({ split, output, entries: scanner.entries() }).toEqual({
        split,
        output: full.maskedText,
        entries: full.entries,
      });
    }

    const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
    expect(runStream(perChar, Array.from(raw)).output).toBe(full.maskedText);

    const redacted = createStreamingSecretScanner({ patterns, allowVault: false });
    const redactedRun = runStream(redacted, [raw]);
    expect(redactedRun.output).toBe("[REDACTED]\uD83Dab");
    expect(redacted.entries()).toEqual([]);
  });

  it("holds a literal custom match when a bounded hold cuts at an unpaired high surrogate", () => {
    // The bounded pattern's max-width hold lands exactly at the end of the
    // literal match; UTF-16 back-off must not drop the boundary inside it.
    const patterns: ScanPattern[] = [
      { type: "custom_literal", regex: /TOKEN-[A-Z]+/g, replacement: "[REDACTED]" },
      { type: "custom_bounded", regex: /ZZ[0-9]{1}/g, replacement: "[REDACTED]" },
    ];
    const raw = "TOKEN-ABC\uD83Dab";
    const full = maskChatSecrets(
      raw,
      patterns,
      createSecretAllocator({ patterns }),
      { allowVault: true },
    );
    expect(full.maskedText).toBe("[SECRET_1]\uD83Dab");
    expect(full.entries.map((entry) => entry.original)).toEqual(["TOKEN-ABC"]);

    const single = createStreamingSecretScanner({ patterns, allowVault: true });
    expect(runStream(single, [raw]).output).toBe(full.maskedText);
    expect(single.entries()).toEqual(full.entries);

    for (let split = 0; split <= raw.length; split++) {
      const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
      const { output } = runStream(scanner, [
        raw.slice(0, split),
        raw.slice(split),
      ]);
      expect({ split, output, entries: scanner.entries() }).toEqual({
        split,
        output: full.maskedText,
        entries: full.entries,
      });
    }

    const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
    expect(runStream(perChar, Array.from(raw)).output).toBe(full.maskedText);
  });
});

describe("chatSecretStreaming — thinking arm, determinism and UTF-16", () => {
  it("thinking-style scanner with allowVault=false returns [REDACTED] and no entries", () => {
    const apiKey = "sk-" + "Q7w8E9r0T1y2U3i4O5p6A7s8D9f0G1h2";
    const text = `thinking: mail user@example.com key ${apiKey} done`;
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: false,
    });
    const { output } = runStream(scanner, text.split(""));

    expect(output).not.toContain("user@example.com");
    expect(output).not.toContain(apiKey);
    expect(output).not.toContain("[SECRET_");
    expect(output).toContain("[REDACTED]");
    expect(scanner.entries()).toEqual([]);
  });

  it("numbers repeatedly across chunks deterministically with one entry per distinct value", () => {
    const scanner = createStreamingSecretScanner({
      patterns: builtinScanPatterns(),
      allowVault: true,
    });
    const { output } = runStream(scanner, [
      "one user@example.com ",
      "two user@example.com ",
      "three bob@test.org",
    ]);

    expect(output).toBe(
      "one [SECRET_1] two [SECRET_1] three [SECRET_2]",
    );
    expect(scanner.entries()).toEqual([
      {
        placeholder: "[SECRET_1]",
        patternType: "email",
        original: "user@example.com",
        occurrences: 2,
      },
      {
        placeholder: "[SECRET_2]",
        patternType: "email",
        original: "bob@test.org",
        occurrences: 1,
      },
    ]);
  });

  it("numbers by first appearance identically to full-text for reversed pattern-list order (D-04)", () => {
    const patterns: ScanPattern[] = [
      { type: "aaa", regex: /AAA/g },
      { type: "bbb", regex: /BBB/g },
    ];
    const raw = "BBB then AAA";
    const full = maskChatSecrets(
      raw,
      patterns,
      createSecretAllocator({ patterns }),
      { allowVault: true },
    );
    expect(full.maskedText).toBe("[SECRET_1] then [SECRET_2]");
    expect(full.entries.map((entry) => entry.placeholder)).toEqual([
      "[SECRET_1]",
      "[SECRET_2]",
    ]);

    for (let split = 0; split <= raw.length; split++) {
      const scanner = createStreamingSecretScanner({ patterns, allowVault: true });
      const { output } = runStream(scanner, [raw.slice(0, split), raw.slice(split)]);
      expect({ split, output, entries: scanner.entries() }).toEqual({
        split,
        output: full.maskedText,
        entries: full.entries,
      });
    }

    const perChar = createStreamingSecretScanner({ patterns, allowVault: true });
    const perCharRun = runStream(perChar, Array.from(raw));
    expect(perCharRun.output).toBe(full.maskedText);
    expect(perChar.entries()).toEqual(full.entries);
  });

  it("never splits a surrogate pair across safePrefix and remaining", () => {
    const patterns: ScanPattern[] = [{ type: "z_pair", regex: /Z{2}/g }];
    const scanner = createStreamingSecretScanner({
      patterns,
      allowVault: true,
    });

    const p1 = scanner.push("😀Z");
    expect(p1.safePrefix).toBe("");
    expect(p1.remaining).toBe("😀Z");
    expect(p1.safePrefix).not.toMatch(/[\uD800-\uDBFF]$/);

    const p2 = scanner.push("Z");
    expect(p2.safePrefix).toBe("😀");
    expect(p2.remaining).toBe("ZZ");
    expect(p2.safePrefix).not.toMatch(/[\uD800-\uDBFF]$/);

    const flushed = scanner.flush();
    expect(flushed.text).toBe("[SECRET_1]");
    expect(scanner.entries()[0]?.original).toBe("ZZ");
  });
});

describe("resolveActiveScanPatterns — shared active pattern loader", () => {
  it("returns the compiled DB patterns when the service resolves", async () => {
    const compiled: ScanPattern[] = [
      { type: "custom_code", regex: /PROJECT_[A-Z]+/g, replacement: "[REDACTED]" },
    ];
    mockGetActiveCompiledPatterns.mockResolvedValue(compiled);
    await expect(resolveActiveScanPatterns("org-1")).resolves.toBe(compiled);
    expect(mockGetActiveCompiledPatterns).toHaveBeenCalledWith("org-1");
  });

  it("falls back to built-in non-disabled patterns when the service rejects", async () => {
    mockGetActiveCompiledPatterns.mockRejectedValue(
      new Error("Connection refused"),
    );
    const patterns = await resolveActiveScanPatterns("org-1");
    const types = patterns.map((pattern) => pattern.type);
    expect(types).toContain("email");
    expect(types).toContain("api_key");
    expect(types).toContain("private_key");
    expect(types).not.toContain("eu_phone");
    expect(patterns).toHaveLength(DLP_PATTERNS.filter((p) => p.enabled !== false).length);
    expect(mockLogDbFallback).toHaveBeenCalledTimes(1);
  });
});

// ─── Route-level SSE tests (Phase 281 plan 04 Task 2) ────────────────────────

const app = createApp();
const WORKSPACE_ID = "00000000-0000-0000-0000-000000000020";
const ORG_ID = "00000000-0000-0000-0000-000000000000";
const CHAT_ID = "123e4567-e89b-42d3-a456-426614174000";
const USER_MSG_ID = "user-msg-1";
const ASSISTANT_MSG_ID = "assistant-msg-1";
const SENTINEL = "SENT-SECRET-7f3a@example.invalid";
const CLEAN_USER = "hello";
const LONG_KEY = ("sk-" + "Ab1".repeat(34)).slice(0, 103);
const PEM_BODY =
  "MIIEpAIBAAKCAQEA7bq98cXr2Yz4Wn6Vp0Ls3Jt8Gh1Kd5Ef9Mn2Qr7St4Uv6Wx8Yz0Ab3Cd5Ef7Gh9Ij1Kl5Mn5Op7Qr9St1";

function routeParseSse(raw: string): Array<{ event: string; data: unknown }> {
  return raw
    .split("\n\n")
    .map((frame) => {
      const eventLine = frame.split("\n").find((line) => line.startsWith("event: "));
      const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
      if (!eventLine || !dataLine) return null;
      return {
        event: eventLine.slice("event: ".length),
        data: JSON.parse(dataLine.slice("data: ".length)) as unknown,
      };
    })
    .filter((frame): frame is { event: string; data: unknown } => frame !== null);
}

function routePostSSE(
  path: string,
  token: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            Authorization: `Bearer ${token}`,
            ...headers,
          },
        },
        (res) => {
          res.setEncoding("utf8");
          let data = "";
          res.on("data", (chunk) => { data += chunk; });
          res.on("end", () => { server.close(); resolve(data); });
        },
      );
      req.on("error", (err) => { server.close(); reject(err); });
      req.write(payload);
      req.end();
    });
    server.on("error", reject);
  });
}

function routePostWidgetSSE(body: Record<string, unknown>): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/internal/widget/chat/stream",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            "X-Api-Key": "sk-test-widget",
            "X-Widget-Id": "widget-001",
          },
        },
        (res) => {
          res.setEncoding("utf8");
          let data = "";
          res.on("data", (chunk) => { data += chunk; });
          res.on("end", () => { server.close(); resolve(data); });
        },
      );
      req.on("error", (err) => { server.close(); reject(err); });
      req.write(payload);
      req.end();
    });
    server.on("error", reject);
  });
}

function seedStreamPrisma(chatOverrides: Record<string, unknown> = {}) {
  const chat = {
    id: CHAT_ID,
    workspaceId: WORKSPACE_ID,
    organizationId: ORG_ID,
    providerId: null,
    model: "",
    name: "New Chat",
    createdBy: "admin-001",
    deletedAt: null,
    ...chatOverrides,
  };
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chat);
  (prisma.chat.create as jest.Mock).mockResolvedValue(chat);
  (prisma.chat.update as jest.Mock).mockResolvedValue(chat);
  (prisma.chatMessage.create as jest.Mock).mockImplementation(
    async ({ data }: { data: { role: string } }) => ({
      id: data.role === "user" ? USER_MSG_ID : ASSISTANT_MSG_ID,
    }),
  );
  (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    userId: "widget-org-owner",
  });
  (prisma.workspace.findUnique as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    project: { createdBy: "widget-org-owner" },
  });
  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
  });
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({
    tokenQuotaLimit: null,
    tokenQuotaUnlimited: true,
    storageQuotaGb: null,
    storageQuotaUnlimited: true,
  });
  (prisma.quotaReset.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({
    _sum: { totalTokens: 0 },
  });
  (prisma.widget.findFirst as jest.Mock).mockResolvedValue({
    id: "widget-001",
    isActive: true,
    deletedAt: null,
    workspaces: [{ workspaceId: WORKSPACE_ID }],
  });
  return chat;
}

function setStreamSettings(values: Record<string, string>) {
  (getSetting as jest.Mock).mockImplementation(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : values[key] ?? "false",
  }));
}

function mockAgentStream(options: {
  tokens: string[];
  thinking?: string[];
  throwAfter?: Error;
}) {
  (runAgentStreaming as jest.Mock).mockImplementation(
    async (
      _p: unknown,
      onToken: (t: string) => void,
      _status?: unknown,
      _signal?: unknown,
      _event?: unknown,
      _plan?: unknown,
      onThinking?: (t: string) => void,
    ) => {
      for (const token of options.tokens) onToken(token);
      for (const thought of options.thinking ?? []) onThinking?.(thought);
      if (options.throwAfter) throw options.throwAfter;
      return {
        response: options.tokens.join(""),
        sources: [],
        toolCalls: [],
        iterations: 1,
        tokenUsage: null,
        resolvedModel: "gemma:latest",
        providerType: "ollama",
        cost: null,
      };
    },
  );
}

function frameText(
  frame: { event: string; data: unknown },
): string {
  if (frame.event === "token") return typeof frame.data === "string" ? frame.data : String(frame.data);
  if (frame.event === "thinking") {
    return String((frame.data as { content?: string }).content ?? "");
  }
  return "";
}

function tokenTextOf(frames: Array<{ event: string; data: unknown }>): string {
  return frames.filter((f) => f.event === "token").map(frameText).join("");
}

function thinkingTextOf(frames: Array<{ event: string; data: unknown }>): string {
  return frames.filter((f) => f.event === "thinking").map(frameText).join("");
}

function expectNoFragmentsInEmittedFrames(
  frames: Array<{ event: string; data: unknown }>,
  fragments: string[],
): void {
  for (const frame of frames) {
    if (frame.event !== "token" && frame.event !== "thinking") continue;
    const text = frameText(frame);
    for (const fragment of fragments) {
      expect(text).not.toContain(fragment);
    }
  }
}

function storedRows() {
  return (prisma.chatMessage.create as jest.Mock).mock.calls.map(
    (call) =>
      (call[0] as {
        data: { role: string; content: string; metadata?: string | null };
      }).data,
  );
}

function storedVaultRows() {
  return (prisma.chatSecret.create as jest.Mock).mock.calls.map(
    (call) => (call[0] as {
      data: {
        messageId: string;
        placeholder: string;
        patternType: string;
        originalEncrypted: string;
      };
    }).data,
  );
}

function fakeStreamExchange(body: Record<string, unknown>) {
  const req = new EventEmitter() as any;
  req.body = body;
  req.headers = {};
  req.userId = "admin-001";
  req.user = jwtUser;
  req.organizationId = ORG_ID;
  const writes: string[] = [];
  const res = new EventEmitter() as any;
  res.setHeader = jest.fn();
  res.flushHeaders = jest.fn();
  res.write = jest.fn((chunk: string) => {
    writes.push(chunk);
    return true;
  });
  res.end = jest.fn();
  res.writableEnded = false;
  return { req, res, writes };
}

describe("chatSecretStreaming — route-level SSE contract (Phase 281 plan 04 Task 2)", () => {
  const token = generateTestToken("admin-001");

  beforeAll(() => {
    registerFilter(dlpPlugin);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jwtUser = { id: "admin-001", roles: [{ role: { name: "member", permissions: [] } }] };
    apiKeyUser = { id: "service-account-001", roles: [{ role: { name: "widget_service", permissions: [] } }] };
    mockGetActiveCompiledPatterns.mockResolvedValue(builtinScanPatterns());
    (isChatDestinationLocal as jest.Mock).mockResolvedValue(true);
    setStreamSettings({ DLP_ENABLED: "true" });
    seedStreamPrisma();
  });

  it("email split across every token boundary leaks no fragment and emits the placeholder", async () => {
    const rawMessage = `Contact ${SENTINEL} now`;
    const rawAnswer = `Reply about ${SENTINEL} end.`;
    // The user row consumes [SECRET_1]; the streaming content scanner reserves
    // the processed user message (message + "\n" + processedMessage), so the
    // assistant's first secret is numbered [SECRET_2].
    const maskedAnswer = rawAnswer.replace(SENTINEL, "[SECRET_2]");
    mockAgentStream({ tokens: Array.from(rawAnswer) });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: rawMessage,
    });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, [
      "SENT-SECRET",
      "7f3a@example",
      "@example.invalid",
      "example.invalid",
    ]);
    expect(raw).not.toContain(SENTINEL);
    expect(tokenTextOf(frames)).toBe(maskedAnswer);

    const done = frames.find((f) => f.event === "done");
    expect(done).toBeDefined();
    expect((done!.data as { userMessage?: { id: string; content: string } }).userMessage).toEqual({
      id: USER_MSG_ID,
      content: "Contact [SECRET_1] now",
    });
    expect(JSON.stringify(done!.data)).not.toContain(SENTINEL);

    const rows = storedRows();
    expect(rows.find((r) => r.role === "user")!.content).toBe("Contact [SECRET_1] now");
    expect(rows.find((r) => r.role === "assistant")!.content).toBe(maskedAnswer);
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
  });

  it("a >64-char api_key split across every token boundary never leaks its tail", async () => {
    const rawAnswer = `Token ${LONG_KEY} done.`;
    mockAgentStream({ tokens: Array.from(rawAnswer) });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: CLEAN_USER,
    });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, [
      "sk-",
      "Ab1Ab1Ab1",
      LONG_KEY.slice(-20),
    ]);
    expect(raw).not.toContain(LONG_KEY);
    expect(tokenTextOf(frames)).toBe("Token [SECRET_1] done.");

    const rows = storedRows();
    expect(rows.find((r) => r.role === "assistant")!.content).toBe("Token [SECRET_1] done.");
    const vault = storedVaultRows();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
      patternType: "api_key",
    });
    expect(vault[0]!.originalEncrypted).not.toContain(LONG_KEY);
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(LONG_KEY);
  });

  it("multi-line private key fed line-by-line leaks no raw fragment and is masked", async () => {
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${PEM_BODY}\n-----END RSA PRIVATE KEY-----`;
    const rawAnswer = `Header\n${pem}\nFooter`;
    const tokens = rawAnswer.split(/(?<=\n)/);
    mockAgentStream({ tokens });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: CLEAN_USER,
    });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, [
      "BEGIN",
      "PRIVATE KEY",
      PEM_BODY.slice(0, 18),
    ]);
    expect(raw).not.toContain(PEM_BODY.slice(0, 18));
    expect(tokenTextOf(frames)).toBe("Header\n[SECRET_1]\nFooter");

    const rows = storedRows();
    expect(rows.find((r) => r.role === "assistant")!.content).toBe("Header\n[SECRET_1]\nFooter");
    const vault = storedVaultRows();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
      patternType: "private_key",
    });
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(pem);
  });

  it("an unterminated private key is masked at flush and never emitted raw", async () => {
    const unterminated = `-----BEGIN RSA PRIVATE KEY-----\n${PEM_BODY}\ntail-without-end`;
    const tokens = [
      "Header\n-----BEGIN RSA PRIVATE KEY-----\n",
      PEM_BODY.slice(0, 20),
      PEM_BODY.slice(20),
      "\ntail-without-end",
    ];
    mockAgentStream({ tokens });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: CLEAN_USER,
    });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, [
      "BEGIN",
      "PRIVATE KEY",
      PEM_BODY.slice(0, 18),
      "tail-without-end",
    ]);
    expect(raw).not.toContain(PEM_BODY.slice(0, 18));
    expect(tokenTextOf(frames)).toBe("Header\n[SECRET_1]");

    const rows = storedRows();
    expect(rows.find((r) => r.role === "assistant")!.content).toBe("Header\n[SECRET_1]");
    const vault = storedVaultRows();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
      patternType: "private_key",
    });
    expect(decryptValue(vault[0]!.originalEncrypted)).toContain("-----BEGIN RSA PRIVATE KEY-----");
  });

  it("a custom DB pattern split across tokens is held until complete", async () => {
    mockGetActiveCompiledPatterns.mockResolvedValue([
      ...builtinScanPatterns(),
      { type: "custom_token", regex: /TOKEN-[A-Z]+/g },
    ]);
    mockAgentStream({ tokens: ["before TOKEN-", "ABC", " after"] });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: CLEAN_USER,
    });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, ["TOKEN-", "ABC"]);
    expect(tokenTextOf(frames)).toBe("before [SECRET_1] after");

    const rows = storedRows();
    expect(rows.find((r) => r.role === "assistant")!.content).toBe("before [SECRET_1] after");
    const vault = storedVaultRows();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
      patternType: "custom_token",
    });
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe("TOKEN-ABC");
  });

  it("thinking output is [REDACTED] and produces zero vault entries", async () => {
    mockAgentStream({
      tokens: ["Clean answer."],
      thinking: ["thinking about user@", "example.invalid ok"],
    });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: CLEAN_USER,
      include_thinking: true,
    });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, [
      "user@",
      "@example.invalid",
      "example.invalid",
      "[SECRET_",
    ]);
    expect(thinkingTextOf(frames)).toContain("[REDACTED]");
    expect(thinkingTextOf(frames)).not.toContain("user@example.invalid");
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const rows = storedRows();
    expect(rows.find((r) => r.role === "assistant")!.content).toBe("Clean answer.");
  });

  it("vault rows are written only after message ids exist and encrypt the original value", async () => {
    const rawMessage = `My secret is ${SENTINEL}`;
    mockAgentStream({ tokens: [`Reply to ${SENTINEL} end.`] });

    await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: rawMessage,
    });

    const rows = storedRows();
    const userRow = rows.find((r) => r.role === "user")!;
    const assistantRow = rows.find((r) => r.role === "assistant")!;
    expect(userRow.content).toBe("My secret is [SECRET_1]");
    expect(assistantRow.content).toBe("Reply to [SECRET_2] end.");
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);

    const vault = storedVaultRows();
    expect(vault).toHaveLength(2);
    const userVault = vault.find((v) => v.messageId === USER_MSG_ID)!;
    const assistantVault = vault.find((v) => v.messageId === ASSISTANT_MSG_ID)!;
    expect(userVault).toMatchObject({ placeholder: "[SECRET_1]", patternType: "email" });
    expect(assistantVault).toMatchObject({ placeholder: "[SECRET_2]", patternType: "email" });
    for (const row of [userVault, assistantVault]) {
      expect(row.originalEncrypted).not.toContain(SENTINEL);
      expect(decryptValue(row.originalEncrypted)).toBe(SENTINEL);
    }

    // Ordering: each vault write happens after the matching message row exists.
    const messageCreates = (prisma.chatMessage.create as jest.Mock).mock.calls.map(
      (call) => (call[0] as { data: { role: string } }).data.role,
    );
    const userCreateIdx = messageCreates.indexOf("user");
    const assistantCreateIdx = messageCreates.indexOf("assistant");
    const userCreateOrder = (prisma.chatMessage.create as jest.Mock).mock.invocationCallOrder[userCreateIdx]!;
    const assistantCreateOrder = (prisma.chatMessage.create as jest.Mock).mock.invocationCallOrder[assistantCreateIdx]!;
    const vaultCreates = (prisma.chatSecret.create as jest.Mock).mock.calls.map(
      (call) => (call[0] as { data: { messageId: string } }).data.messageId,
    );
    const userVaultIdx = vaultCreates.indexOf(USER_MSG_ID);
    const assistantVaultIdx = vaultCreates.indexOf(ASSISTANT_MSG_ID);
    const userVaultOrder = (prisma.chatSecret.create as jest.Mock).mock.invocationCallOrder[userVaultIdx]!;
    const assistantVaultOrder = (prisma.chatSecret.create as jest.Mock).mock.invocationCallOrder[assistantVaultIdx]!;
    expect(userVaultOrder).toBeGreaterThan(userCreateOrder);
    expect(assistantVaultOrder).toBeGreaterThan(assistantCreateOrder);
  });

  it("a runAgentStreaming rejection after partial tokens still persists the masked canonical and vault", async () => {
    mockAgentStream({
      tokens: [`Partial ${SENTINEL} tail`],
      throwAfter: new Error("stream interrupted"),
    });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: CLEAN_USER,
    });
    expect(raw).not.toContain(SENTINEL);
    expect(raw).toContain("event: error");

    const rows = storedRows();
    const assistantRow = rows.find((r) => r.role === "assistant")!;
    expect(assistantRow).toBeDefined();
    expect(assistantRow.content).toBe("Partial [SECRET_1] tail");

    const vault = storedVaultRows();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
    });
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(SENTINEL);
  });

  it("audit fix: req 'close' (request stream end) does not abort the run or suppress SSE writes", async () => {
    let exchange: ReturnType<typeof fakeStreamExchange> | null = null;
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken("Hello");
        exchange!.req.emit("close");
        return {
          response: "Hello",
          sources: [],
          toolCalls: [],
          iterations: 1,
          tokenUsage: null,
          resolvedModel: "gemma:latest",
          providerType: "ollama",
          cost: null,
        };
      },
    );
    exchange = fakeStreamExchange({ message: CLEAN_USER });

    await handleChatStream(exchange.req, exchange.res, WORKSPACE_ID);

    expect(exchange.writes.join("")).toContain("event: done");
  });

  it("a client disconnect after partial tokens still persists the masked canonical and vault", async () => {
    let exchange: ReturnType<typeof fakeStreamExchange> | null = null;
    (runAgentStreaming as jest.Mock).mockImplementation(
      async (_p: unknown, onToken: (t: string) => void) => {
        onToken(`Partial ${SENTINEL} tail`);
        // Audit fix: client disconnect is the RESPONSE 'close' (req 'close'
        // fires when the request body stream ends, Node >= 16).
        exchange!.res.emit("close");
        return {
          response: "x",
          sources: [],
          toolCalls: [],
          iterations: 1,
          tokenUsage: null,
          resolvedModel: "gemma:latest",
          providerType: "ollama",
          cost: null,
        };
      },
    );
    exchange = fakeStreamExchange({ message: CLEAN_USER });

    await handleChatStream(exchange.req, exchange.res, WORKSPACE_ID);

    const rows = storedRows();
    const assistantRow = rows.find((r) => r.role === "assistant")!;
    expect(assistantRow).toBeDefined();
    expect(assistantRow.content).toBe("Partial [SECRET_1] tail");
    expect(JSON.stringify(rows)).not.toContain(SENTINEL);
    expect(JSON.stringify(exchange.writes)).not.toContain(SENTINEL);

    const vault = storedVaultRows();
    expect(vault).toHaveLength(1);
    expect(vault[0]).toMatchObject({
      messageId: ASSISTANT_MSG_ID,
      placeholder: "[SECRET_1]",
    });
    expect(decryptValue(vault[0]!.originalEncrypted)).toBe(SENTINEL);
  });

  it("records the effective per-request selection alongside vault rows (WR-12)", async () => {
    mockAgentStream({ tokens: [`Answer ${SENTINEL} end.`] });
    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: `Question ${SENTINEL} end.`,
      chatId: CHAT_ID,
      providerId: "11111111-1111-4111-8111-111111111111",
      model: "llama3",
    });
    expect(routeParseSse(raw).some((frame) => frame.event === "done")).toBe(true);
    expect(isChatDestinationLocal).toHaveBeenCalledWith(
      expect.objectContaining({ id: CHAT_ID }),
      "admin-001",
      {
        providerId: "11111111-1111-4111-8111-111111111111",
        model: "llama3",
      },
    );
    const rows = storedRows();
    const userMetadata = JSON.parse(
      rows.find((row) => row.role === "user")!.metadata ?? "{}",
    );
    const assistantMetadata = JSON.parse(
      rows.find((row) => row.role === "assistant")!.metadata ?? "{}",
    );
    expect(userMetadata.secretDestination).toEqual({
      providerId: "11111111-1111-4111-8111-111111111111",
      model: "llama3",
    });
    expect(assistantMetadata.secretDestination).toEqual({
      providerId: "11111111-1111-4111-8111-111111111111",
      model: "llama3",
    });
  });

  it("done payload carries the masked userMessage and omits it on regeneration", async () => {
    mockAgentStream({ tokens: ["Clean answer."] });
    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: `Contatta ${SENTINEL} ora`,
    });
    const frames = routeParseSse(raw);
    const done = frames.find((f) => f.event === "done")!;
    expect((done.data as { userMessage?: { id: string; content: string } }).userMessage).toEqual({
      id: USER_MSG_ID,
      content: "Contatta [SECRET_1] ora",
    });
    expect(JSON.stringify(done.data)).not.toContain(SENTINEL);

    // Regeneration: no new user row, no additive userMessage field.
    jest.clearAllMocks();
    mockGetActiveCompiledPatterns.mockResolvedValue(builtinScanPatterns());
    (isChatDestinationLocal as jest.Mock).mockResolvedValue(true);
    setStreamSettings({ DLP_ENABLED: "true" });
    seedStreamPrisma();
    mockAgentStream({ tokens: ["Regenerated answer."] });

    const regenRaw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: "retry message",
      chatId: CHAT_ID,
      isRegeneration: true,
    });
    const regenFrames = routeParseSse(regenRaw);
    const regenDone = regenFrames.find((f) => f.event === "done")!;
    expect(regenDone.data).not.toHaveProperty("userMessage");
    expect(storedRows().some((r) => r.role === "user")).toBe(false);
  });

  it.each([
    ["cloud destination", { destinationLocal: false, chat: {} }],
    ["non-owner chat", { destinationLocal: true, chat: { createdBy: "other-user" } }],
    ["legacy createdBy null", { destinationLocal: true, chat: { createdBy: null } }],
  ] as const)(
    "ineligible streaming turn (%s) emits [REDACTED] with zero vault rows",
    async (_label, scenario) => {
      (isChatDestinationLocal as jest.Mock).mockResolvedValue(scenario.destinationLocal);
      seedStreamPrisma(scenario.chat);
      const rawAnswer = `Answer ${SENTINEL} end.`;
      mockAgentStream({ tokens: [rawAnswer] });

      const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
        message: `Question ${SENTINEL} end.`,
        chatId: CHAT_ID,
      });
      const frames = routeParseSse(raw);

      expectNoFragmentsInEmittedFrames(frames, [
        "SENT-SECRET",
        "example.invalid",
        "[SECRET_",
      ]);
      expect(raw).not.toContain(SENTINEL);
      expect(tokenTextOf(frames)).toBe("Answer [REDACTED] end.");
      expect(prisma.chatSecret.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      const rows = storedRows();
      expect(rows.find((r) => r.role === "user")!.content).toBe("Question [REDACTED] end.");
      expect(rows.find((r) => r.role === "assistant")!.content).toBe("Answer [REDACTED] end.");
    },
  );

  it("widget streaming turn emits [REDACTED] with zero vault rows", async () => {
    mockAgentStream({ tokens: [`Answer ${SENTINEL} end.`] });

    const raw = await routePostWidgetSSE({ message: `Question ${SENTINEL} end.` });
    const frames = routeParseSse(raw);

    expectNoFragmentsInEmittedFrames(frames, [
      "SENT-SECRET",
      "example.invalid",
      "[SECRET_",
    ]);
    expect(raw).not.toContain(SENTINEL);
    expect(tokenTextOf(frames)).toBe("Answer [REDACTED] end.");
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("DLP-disabled stream passes raw text through with zero scan/vault writes", async () => {
    setStreamSettings({ DLP_ENABLED: "false" });
    const rawAnswer = `Answer ${SENTINEL} end.`;
    mockAgentStream({ tokens: [rawAnswer] });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: `Question ${SENTINEL} end.`,
    });
    const frames = routeParseSse(raw);

    expect(tokenTextOf(frames)).toBe(rawAnswer);
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const outputMatches = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.output_match",
    );
    expect(outputMatches).toHaveLength(0);
  });

  it("DLP bypass-role stream passes raw text through with zero scan/vault writes", async () => {
    setStreamSettings({ DLP_ENABLED: "true", DLP_BYPASS_ROLES: '["admin"]' });
    jwtUser = { id: "admin-001", roles: [{ role: { name: "admin", permissions: [] } }] };
    const rawAnswer = `Answer ${SENTINEL} end.`;
    mockAgentStream({ tokens: [rawAnswer] });

    const raw = await routePostSSE(`/api/workspaces/${WORKSPACE_ID}/chat/stream`, token, {
      message: `Question ${SENTINEL} end.`,
    });
    const frames = routeParseSse(raw);
    await new Promise((r) => setTimeout(r, 0));

    expect(tokenTextOf(frames)).toBe(rawAnswer);
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const outputMatches = (logEvent as jest.Mock).mock.calls.filter(
      (c) => c[0] === "dlp" && c[2] === "dlp.output_match",
    );
    expect(outputMatches).toHaveLength(0);
    const bypass = (logEvent as jest.Mock).mock.calls.filter((c) => c[2] === "dlp.bypassed");
    expect(bypass).toHaveLength(1);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-09) — pattern-aware streaming holdback unit battery
 * (Postgres-free; logger and dlpPatternService mocked lazily).
 */
import "./helpers/setupEnv";

const mockLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};
jest.mock("../utils/logger", () => ({
  get logger() {
    return mockLogger;
  },
}));

const mockGetActiveCompiledPatterns = jest.fn();
const mockLogDbFallback = jest.fn();
jest.mock("../services/dlpPatternService", () => ({
  __esModule: true,
  getActiveCompiledPatterns: (...args: unknown[]) =>
    mockGetActiveCompiledPatterns(...args),
  logDbFallback: (...args: unknown[]) => mockLogDbFallback(...args),
}));

import {
  createStreamingSecretScanner,
  type StreamingSecretScanner,
} from "../services/chatMaskingService";
import {
  DLP_PATTERNS,
  resolveActiveScanPatterns,
  type ScanPattern,
} from "../services/dlpFilter";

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

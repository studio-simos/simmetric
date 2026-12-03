// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck

// Phase 235 (HARD-01) — pgpass stack-up regression gate (static pin, idiom
// analyticsScopeGrepGate.test.ts 214 / sweepTokenGate 226-234: file-reader
// with self-test). The A/B docker evidence (235-RESEARCH.md) proved the
// stack-up crash class: an env-mock that REPLACES getEnv() wholesale without
// DATABASE_URL sends `utils/prisma createAdapter()` a connection string of
// `undefined` → pg consults pgpass at SASL → after the jest env teardown the
// sandboxed require returns undefined → `pgPass is not a function` →
// ERR_UNHANDLED_ERROR → the jest worker dies. The root-fix pairs (a) the
// requireActual-partial env-mock WITH the DATABASE_URL param and (b) the
// prisma singleton mock, plus the declared pgpass stub belt.
//
// The gate pins, per suite in LEDGER_CHAIN_SUITES:
//   (a) src/__mocks__/pgpass.js exists and its surface is the pg-native
//       function shape (module.exports IS the callable; pgpass parity aliases
//       .pgPass/.default) — a TS `export default` object would reproduce the
//       very TypeError this belt exists to prevent (live-proven, full battery
//       at stack-up).
//   (b) jest.config.js moduleNameMapper carries the `^pgpass$` entry →
//       pointing at the stub file.
//   (c) each suite's jest.mock("../config/env") block contains DATABASE_URL —
//       the guard against re-introducing a wholesale env-mock literal that
//       drops the param (the exact regression that produced the crash).
//   (d) the self-test: a synthetic POSITIVE block (param present) passes the
//        extractor/scanner and a synthetic NEGATIVE block (literal mock
//        without the param) fails it — the gate can detect the regression.
//
// Suite list = the OBSERVED stack-up crashers (235-01 Task 3 discipline: the
// list extends ONLY on UP-run evidence, never speculatively — AC-1's equality
// "treatments applied = crashers observed"): the three deterministic toolCalls
// suites (openai/anthropic/ollama) + llmStreaming, the 4th crasher surfaced by
// the full-battery UP arm (treated with the same connectors canon). The
// `^pgpass$` belt in jest.config.js stays GLOBAL: any future suite that
// consults pgpass degrades to the clean DB-down posture instead of killing
// its worker (see __mocks__/pgpass.js header for the documented cause).

import fs from "fs";
import path from "path";
import { describe, it, expect } from "@jest/globals";

const SERVER_SRC = path.resolve(__dirname, "..");
const SERVER_ROOT = path.resolve(SERVER_SRC, "..");

const LEDGER_CHAIN_SUITES = [
  path.join(SERVER_SRC, "__tests__/openaiToolCalls.test.ts"),
  path.join(SERVER_SRC, "__tests__/anthropicToolCalls.test.ts"),
  path.join(SERVER_SRC, "__tests__/ollamaToolCalls.test.ts"),
  // 4th observed crasher (full-battery UP arm, 235-01 Task 3 evidence).
  path.join(SERVER_SRC, "__tests__/llmStreaming.test.ts"),
];

const MOCK_FILE = path.join(SERVER_SRC, "__mocks__/pgpass.js");
const JEST_CONFIG = path.join(SERVER_ROOT, "jest.config.js");

const ENV_MOCK_ANCHOR = 'jest.mock("../config/env"';

/** Extract the full `jest.mock("../config/env", ...)` call body — the text
 * from the anchor through the matching close of the call's opening paren
 * (depth-aware, so a factory arrow with nested objects is captured whole).
 * KNOWN BLIND SPOT (IN-04, review Phase 235): the scan does not skip string
 * literals or comments — a `)` inside either can truncate the block early.
 * Current gate contents keep parens balanced in comments (verified), and
 * realistic mutations fail loud (unbalanced `(` → null → gate red), but a
 * stray `)` after a `DATABASE_URL` occurrence could yield a
 * truncated-but-green read. A refactor that adds quote/comment-aware
 * scanning preserves the pin's guarantee. Returns null when the anchor is
 * absent. */
function extractEnvMockBlock(source: string): string | null {
  const anchorIdx = source.indexOf(ENV_MOCK_ANCHOR);
  if (anchorIdx === -1) return null;
  const openParen = source.indexOf("(", anchorIdx);
  if (openParen === -1) return null;
  let depth = 0;
  for (let i = openParen; i < source.length; i++) {
    const ch = source[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return source.slice(anchorIdx, i + 1);
    }
  }
  return null; // unbalanced — treat as a failure in the caller's expectations
}

const envMockBlockContainsDatabaseUrl = (source: string): boolean => {
  const block = extractEnvMockBlock(source);
  return block !== null && block.includes("DATABASE_URL");
};

describe("pgpassStackUpGate (Phase 235 HARD-01 static pin)", () => {
  it("(a) the declared pgpass stub exists with the pg-native function-shape surface", () => {
    expect(fs.existsSync(MOCK_FILE)).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require(MOCK_FILE);
    const stub = mod.default ?? mod;
    // pg runs `const pgPass = require('pgpass'); pgPass(connInfo, cb)` — the
    // MODULE ITSELF must be the callable (pgpass@1.0.5 module.exports shape).
    expect(typeof mod).toBe("function");
    expect(mod.pgPass).toBe(mod);
    expect(mod.default).toBe(mod);
    expect(stub.length).toBe(2); // (connInfo, cb)
    // The no-op contract: it invokes the callback with undefined (no
    // password) — the clean DB-down posture — and never throws.
    let handed: unknown = "unset";
    expect(() =>
      stub({ host: "localhost" }, (pass: unknown) => {
        handed = pass;
      })
    ).not.toThrow();
    expect(handed).toBeUndefined();
  });

  it("(b) jest.config.js moduleNameMapper carries the ^pgpass$ entry → the stub", () => {
    expect(fs.existsSync(JEST_CONFIG)).toBe(true);
    const config = fs.readFileSync(JEST_CONFIG, "utf8");
    const match = config.match(/"\^pgpass\$":\s*"([^"]+)"/);
    expect(match).not.toBeNull();
    expect(match![1]).toContain("__mocks__/pgpass.js");
  });

  it("(c) every ledger-chain suite's env-mock block carries DATABASE_URL (the anti-regression param)", () => {
    for (const suite of LEDGER_CHAIN_SUITES) {
      expect(fs.existsSync(suite)).toBe(true);
      const source = fs.readFileSync(suite, "utf8");
      expect(extractEnvMockBlock(source)).not.toBeNull();
      expect(envMockBlockContainsDatabaseUrl(source)).toBe(true);
    }
  });

  it("(d) self-test — the scanner flags a literal env-mock without DATABASE_URL and passes the param'd one", () => {
    // POSITIVE: the requireActual-partial with the param (the shipped form).
    const positive = `jest.mock("../config/env", () => {
  const actual = jest.requireActual("../config/env");
  return {
    __esModule: true,
    getEnv: () => ({ ...actual.getEnv(), LLM_PROVIDER: "ollama",
      DATABASE_URL: "postgresql://user:pass@localhost:5434/db" }),
    clearEnvCache: actual.clearEnvCache,
  };
});`;
    expect(envMockBlockContainsDatabaseUrl(positive)).toBe(true);

    // NEGATIVE: the pre-fix wholesale literal — the regression this gate
    // must keep red (the exact shape that crashed the workers at stack-up).
    const negative = `jest.mock("../config/env", () => ({
  getEnv: jest.fn().mockReturnValue({
    LLM_PROVIDER: "ollama",
    OPENAI_API_KEY: "sk-test",
  }),
}));`;
    expect(envMockBlockContainsDatabaseUrl(negative)).toBe(false);

    // Also: a suite with NO env mock at all is a gate failure, not a pass —
    // an absent anchor must never read as "compliant".
    expect(envMockBlockContainsDatabaseUrl("// no jest.mock here")).toBe(false);
  });
});
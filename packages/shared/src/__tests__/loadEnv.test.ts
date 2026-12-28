// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * loadRootEnv unit suite (root-only contract — Phase 177 cleanup).
 *
 * Precedents copied from repo suites:
 * - tmp-dir fixtures: collector parser.test.ts (fs.mkdtempSync(os.tmpdir()))
 * - process.env hermeticity: ollamaKeepAliveEnv.test.ts (save/delete/restore)
 *
 * Invariants pinned here (must_haves):
 * - 3-level precedence: process.env > root .env > (Zod downstream, out of
 *   scope here). The per-package legacy layer is GONE — no file outside the
 *   repo root is ever consulted.
 * - `KEY=` (empty value) counts as DEFINED; empty file → zero keys;
 *   root file absent → clean no-op.
 * - process.env is NEVER overridden; root keys only fill gaps.
 * - Tauri analog: no pnpm-workspace.yaml up-chain → rootPath null, graceful
 *   skip, no throw.
 * - dist/config depth resolves like src/config depth.
 * - resolveRootEnvPath: marker hit → <root>/.env; no marker → cwd-adjacent
 *   ../../.env fallback (diagnostics still printable).
 * - NEVER logs or returns env VALUES (security T-177-01).
 * - Browser barrel guard: frontend + widget Preact bundle never value-import
 *   the loader (node:fs must stay out of browser graphs).
 * - Phase 240 (D-04a): the frontend client graph never value-imports and never
 *   value-re-exports the bare `@simmetric-chat/shared` barrel; type-only
 *   imports and source subpaths are the allowed shapes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  loadRootEnv,
  findRepoRoot,
  resolveRootEnvPath,
} from "../config/loadEnv";

// ---- process.env hermeticity (whole-env snapshot; diff-restored) ----------
const ENV_SNAPSHOT = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_SNAPSHOT)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(ENV_SNAPSHOT)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// ---- console spies (loader logs via bare console) ---------------------------
let debugSpy: jest.SpyInstance;

beforeEach(() => {
  debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
});

afterEach(() => {
  debugSpy.mockRestore();
});

// ---- tmp fixtures (parser.test.ts mkdtempSync precedent) ------------------
let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loadenv-"));
  // Repo-root marker — present in the default fixture tree; the no-marker
  // tests build their own independent trees without tmpRoot.
  fs.writeFileSync(path.join(tmpRoot, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function writeRootEnv(content: string): string {
  const p = path.join(tmpRoot, ".env");
  fs.writeFileSync(p, content);
  return p;
}

/** The per-package dir callers pass as fromDir. */
function pkgConfigDir(): string {
  return path.join(tmpRoot, "packages/server/src/config");
}

// ===========================================================================
describe("precedence (LOCKED order)", () => {
  it("process.env wins over the root file and reports the key as skipped", () => {
    writeRootEnv("LD_SHD=from_root\n");
    process.env.LD_SHD = "from_process";
    const res = loadRootEnv(pkgConfigDir());
    expect(process.env.LD_SHD).toBe("from_process");
    expect(res.skipped).toContain("LD_SHD");
    expect(res.rootApplied).toEqual([]);
  });

  it("root file fills ONLY keys absent from process.env", () => {
    writeRootEnv("LD_DUP=from_root\nLD_FILL=from_root\n");
    process.env.LD_DUP = "preset";
    const res = loadRootEnv(pkgConfigDir());
    expect(process.env.LD_DUP).toBe("preset");
    expect(process.env.LD_FILL).toBe("from_root");
    expect(res.skipped).toEqual(["LD_DUP"]);
    expect(res.rootApplied).toEqual(["LD_FILL"]);
  });
});

// ===========================================================================
describe("existence semantics", () => {
  it("KEY= (empty value) counts as DEFINED — applies the empty string", () => {
    writeRootEnv("LD_EMPTY=\n");
    const res = loadRootEnv(pkgConfigDir());
    expect(process.env.LD_EMPTY).toBe("");
    expect(res.rootApplied).toContain("LD_EMPTY");
  });

  it("empty (zero-byte) root file applies zero keys", () => {
    writeRootEnv("");
    const res = loadRootEnv(pkgConfigDir());
    expect(res.rootApplied).toEqual([]);
    expect(res.skipped).toEqual([]);
  });

  it("root file absent → clean no-op without throw", () => {
    const res = loadRootEnv(pkgConfigDir());
    expect(res.rootApplied).toEqual([]);
    expect(res.skipped).toEqual([]);
    expect(res.rootPath).toBe(tmpRoot); // marker exists (root .env does not)
  });
});

// ===========================================================================
describe("marker-walk root discovery", () => {
  it("resolves the repo root from dist/config depth — Tauri sidecar analog", () => {
    writeRootEnv("LD_FROM_DIST=distworks\n");
    const fromDir = path.join(tmpRoot, "packages/server/dist/config");
    fs.mkdirSync(fromDir, { recursive: true });
    const res = loadRootEnv(fromDir);
    expect(res.rootPath).toBe(tmpRoot);
    expect(res.rootApplied).toContain("LD_FROM_DIST");
    expect(process.env.LD_FROM_DIST).toBe("distworks");
  });

  it("src/config depth resolves identically", () => {
    writeRootEnv("LD_FROM_SRC=srcworks\n");
    const res = loadRootEnv(pkgConfigDir());
    expect(res.rootPath).toBe(tmpRoot);
    expect(res.rootApplied).toContain("LD_FROM_SRC");
  });

  it("no pnpm-workspace.yaml up-chain → rootPath null, no root keys, no throw (Tauri packaged layout)", () => {
    const noMarkerRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loadenv-nomarker-"));
    try {
      // NOT a child of tmpRoot — an independent tree with no marker anywhere.
      const fromDir = path.join(noMarkerRoot, "packages/server/dist/config");
      fs.mkdirSync(fromDir, { recursive: true });
      const res = loadRootEnv(fromDir);
      expect(res.rootPath).toBeNull();
      expect(res.rootApplied).toEqual([]);
      expect(res.skipped).toEqual([]);
    } finally {
      fs.rmSync(noMarkerRoot, { recursive: true, force: true });
    }
  });

  it("explicit envRoot option overrides the marker walk", () => {
    const altRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loadenv-altroot-"));
    try {
      fs.writeFileSync(path.join(altRoot, ".env"), "LD_ALTSRC=alt\n");
      const noMarker = fs.mkdtempSync(path.join(os.tmpdir(), "loadenv-noalt-"));
      const fromDir = path.join(noMarker, "x/y/z");
      fs.mkdirSync(fromDir, { recursive: true });
      const res = loadRootEnv(fromDir, { envRoot: altRoot });
      expect(res.rootPath).toBe(altRoot);
      expect(res.rootApplied).toEqual(["LD_ALTSRC"]);
      fs.rmSync(noMarker, { recursive: true, force: true });
    } finally {
      fs.rmSync(altRoot, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
describe("resolveRootEnvPath (diagnostics contract)", () => {
  it("marker hit → <repo-root>/.env", () => {
    expect(resolveRootEnvPath(pkgConfigDir())).toBe(path.join(tmpRoot, ".env"));
  });

  it("no marker → cwd-adjacent ../../.env fallback (still printable)", () => {
    const noMarkerRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loadenv-nopath-"));
    try {
      const fromDir = path.join(noMarkerRoot, "packages/server/src/config");
      expect(resolveRootEnvPath(fromDir)).toBe(
        path.join(noMarkerRoot, "packages/server/.env"), // cwd-adjacent fallback shape (../../.env from src/config) — diagnostics path only, never loaded
      );
    } finally {
      fs.rmSync(noMarkerRoot, { recursive: true, force: true });
    }
  });

  it("findRepoRoot mirrors the marker walk", () => {
    expect(findRepoRoot(pkgConfigDir())).toBe(tmpRoot);
    expect(findRepoRoot(path.join(os.tmpdir()))).toBeNull();
  });
});

// ===========================================================================
describe("no-op contract", () => {
  it("keys already in process.env are never overwritten and land in skipped", () => {
    writeRootEnv("LD_NOOP=from_root\nLD_NEW=from_root\n");
    process.env.LD_NOOP = "preset";
    const res = loadRootEnv(pkgConfigDir());
    expect(process.env.LD_NOOP).toBe("preset");
    expect(process.env.LD_NEW).toBe("from_root");
    expect(res.skipped).toContain("LD_NOOP");
    expect(res.rootApplied).toEqual(["LD_NEW"]);
  });

  it("stray per-package .env files are NEVER consulted (legacy layer removed)", () => {
    // A leftover file at the OLD per-package location must be ignored —
    // the loader no longer accepts a pkgEnvPath at all.
    writeRootEnv("LD_ROOTKEY=from_root\n");
    const pkgDir = path.join(tmpRoot, "packages/server");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, ".env"), "LD_STRAY=from_stray_pkg\n");
    const res = loadRootEnv(path.join(pkgDir, "src/config"));
    expect(process.env.LD_STRAY).toBeUndefined();
    expect(process.env.LD_ROOTKEY).toBe("from_root");
    expect(res.rootApplied).toContain("LD_ROOTKEY");
  });
});

// ===========================================================================
describe("no-value disclosure (T-177-01)", () => {
  it("no console.debug output or result metadata ever contains a fixture VALUE substring", () => {
    const SECRET = "SUPERSECRETVALUE-zz9xk2";
    writeRootEnv("LD_SECRET_VAR=" + SECRET + "\n");
    const res = loadRootEnv(pkgConfigDir());
    const allOutput = debugSpy.mock.calls
      .map((c) => c.map(String).join(" "))
      .join("\n");
    expect(allOutput).not.toContain(SECRET);
    // Metadata carries NAMES, never values:
    expect(JSON.stringify(res)).not.toContain(SECRET);
    expect(res.rootApplied).toContain("LD_SECRET_VAR");
  });
});

// ===========================================================================
describe("parser grammar", () => {
  it("normalizes CRLF line endings", () => {
    writeRootEnv("LD_CRLF_A=1\r\nLD_CRLF_B=2\r\n");
    loadRootEnv(pkgConfigDir());
    expect(process.env.LD_CRLF_A).toBe("1");
    expect(process.env.LD_CRLF_B).toBe("2");
  });

  it("strips matching single/double quotes (inner whitespace preserved)", () => {
    writeRootEnv('LD_Q1="hello world"\nLD_Q2=\'single quoted\'\nLD_Q3="unmatched\n');
    loadRootEnv(pkgConfigDir());
    expect(process.env.LD_Q1).toBe("hello world");
    expect(process.env.LD_Q2).toBe("single quoted");
    expect(process.env.LD_Q3).toBe('"unmatched'); // mismatched pair kept literal
  });

  it("skips # comment lines and empty lines", () => {
    writeRootEnv("# LD_COMMENT=hidden\n\n   \nLD_OK=1\n# LD_ANOTHER=2\n");
    loadRootEnv(pkgConfigDir());
    expect(process.env.LD_COMMENT).toBeUndefined();
    expect(process.env.LD_ANOTHER).toBeUndefined();
    expect(process.env.LD_OK).toBe("1");
  });

  it("strips the optional export prefix", () => {
    writeRootEnv("export LD_EXPORTED=1\nexport LD_BROKEN\nLD_PLAIN=2\n");
    loadRootEnv(pkgConfigDir());
    expect(process.env.LD_EXPORTED).toBe("1");
    expect(process.env.LD_BROKEN).toBeUndefined(); // no '=' → line skipped
    expect(process.env.LD_PLAIN).toBe("2");
  });
});

// ===========================================================================
// ---- browser-barrel guard helpers -----------------------------------------
//
// D-04a (Phase 240): the import shape IS the policy, so the guard makes it
// reviewable. Two checks live in the describe below:
//   1. no Node-only loader marker may appear in either browser root;
//   2. no value import / value re-export of the bare shared barrel may appear
//      in the frontend client graph.
// The barrel guard reads comment-stripped source text with a small file-local
// scanner instead of the classic TypeScript compiler API (removed in
// TypeScript 7), so the suite also runs under the native TypeScript 7 package.

/** Walk up from this test file to the pnpm workspace root. */
function repoRoot(): string {
  let dir = path.resolve(__dirname);
  while (!fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("repo root not found");
    dir = parent;
  }
  return dir;
}

function walkSourceFiles(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) files.push(full);
    }
  }
  return files;
}

/**
 * Test files run in Node under Vitest and never enter the client bundle.
 * `src/test/airgap.test.ts` and `src/test/app-version.test.ts` import
 * `node:fs` legitimately; they are exempt from the NODE-MARKER rule only.
 */
function isTestPath(root: string, file: string): boolean {
  const relative = path.relative(root, file).split(path.sep).join("/");
  const base = path.basename(file);
  return /\.(test|spec)\.[^/]+$/.test(base) || relative.includes("/src/test/");
}

const BARREL_SPECIFIER = "@simmetric-chat/shared";

/** True when a `/` at slashIdx begins a regex literal rather than a division. */
function isRegexStart(src: string, slashIdx: number): boolean {
  // JSX closing tags (`</div>`) are not regex literals.
  if (src[slashIdx - 1] === "<") return false;
  let i = slashIdx - 1;
  while (i >= 0 && /\s/.test(src[i] ?? "")) i--;
  if (i < 0) return true;
  const ch = src[i] ?? "";
  if ("(,=:[!&|?{};+-*%<>~^".includes(ch)) return true;
  if (/[A-Za-z0-9_$]/.test(ch)) {
    let start = i;
    while (start >= 0 && /[A-Za-z0-9_$]/.test(src[start] ?? "")) start--;
    const word = src.slice(start + 1, i + 1);
    return [
      "return",
      "case",
      "typeof",
      "instanceof",
      "in",
      "of",
      "new",
      "delete",
      "void",
      "throw",
      "do",
      "else",
      "yield",
      "await",
    ].includes(word);
  }
  return false;
}

/** Index just past the regex literal starting at slashIdx. */
function skipRegexLiteral(src: string, slashIdx: number): number {
  let inClass = false;
  for (let i = slashIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n") return slashIdx + 1;
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "]") {
      inClass = false;
      continue;
    }
    if (ch === "/" && !inClass) {
      let j = i + 1;
      while (j < src.length && /[a-z]/i.test(src[j] ?? "")) j++;
      return j;
    }
  }
  return src.length;
}

/** Index just past a single- or double-quoted string literal at quoteIdx. */
function skipQuoted(src: string, quoteIdx: number, quote: string): number {
  for (let i = quoteIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n") return i;
  }
  return src.length;
}

/** Index of the `}` matching the `{` at openIdx, skipping nested literals. */
function skipBalancedBraces(src: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      i = skipQuoted(src, i, ch) - 1;
      continue;
    }
    if (ch === "`") {
      i = skipTemplateLiteral(src, i) - 1;
      continue;
    }
    if (ch === "/" && isRegexStart(src, i)) {
      i = skipRegexLiteral(src, i) - 1;
      continue;
    }
    if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return src.length - 1;
}

/** Index just past the template literal starting at backtickIdx. */
function skipTemplateLiteral(src: string, backtickIdx: number): number {
  let i = backtickIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && src[i + 1] === "{") {
      i = skipBalancedBraces(src, i + 1) + 1;
      continue;
    }
    i++;
  }
  return src.length;
}

/** Blank line and block comments while preserving strings, regexes and newlines. */
function stripComments(source: string): string {
  const out = source.split("");
  let state = "code";
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === "code") {
      if (ch === "/" && next === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "line";
        i++;
      } else if (ch === "/" && next === "*") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "block";
        i++;
      } else if (ch === "/" && isRegexStart(source, i)) {
        i = skipRegexLiteral(source, i) - 1;
      } else if (ch === "'" || ch === '"') {
        state = ch;
      } else if (ch === "`") {
        i = skipTemplateLiteral(source, i) - 1;
      }
    } else if (state === "line") {
      if (ch === "\n") state = "code";
      else out[i] = " ";
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "code";
        i++;
      } else if (ch !== "\n") {
        out[i] = " ";
      }
    } else {
      // Inside a string literal delimited by `state`.
      if (ch === "\\") {
        i++;
      } else if (ch === state) {
        state = "code";
      } else if (ch === "\n" && state !== "`") {
        state = "code";
      }
    }
  }
  return out.join("");
}

/** Blank literals so line-start keyword scans never fire inside them. */
function maskLiterals(source: string): string {
  const out = source.split("");
  let quote: string | null = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i] ?? "";
    if (quote) {
      if (ch === "\\") {
        out[i] = " ";
        if (i + 1 < source.length) {
          out[i + 1] = source[i + 1] === "\n" ? "\n" : " ";
          i++;
        }
      } else if (ch === quote) {
        out[i] = " ";
        quote = null;
      } else if (ch === "\n") {
        quote = null;
      } else {
        out[i] = " ";
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out[i] = " ";
      continue;
    }
    if (ch === "`") {
      const end = skipTemplateLiteral(source, i);
      for (let k = i; k < end; k++) {
        if (source[k] !== "\n") out[k] = " ";
      }
      i = end - 1;
      continue;
    }
    if (ch === "/" && isRegexStart(source, i)) {
      const end = skipRegexLiteral(source, i);
      for (let k = i; k < end; k++) {
        if (source[k] !== "\n") out[k] = " ";
      }
      i = end - 1;
    }
  }
  return out.join("");
}

interface TopLevelDeclaration {
  start: number;
  keyword: "import" | "export";
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

/** Find import/export keywords anchored at top-level line starts. */
function findTopLevelDeclarations(src: string): TopLevelDeclaration[] {
  const masked = maskLiterals(src);
  const found: TopLevelDeclaration[] = [];
  const re = /^[ \t]*(import|export)\b/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(masked)) !== null) {
    const keyword = match[1] as "import" | "export";
    found.push({ start: match.index + match[0].length - keyword.length, keyword });
  }
  return found;
}

function skipWhitespace(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && /\s/.test(src[i] ?? "")) i++;
  return i;
}

/** Locate the `from "specifier"` tail of an import/export declaration. */
function findFromSpecifier(
  src: string,
  start: number,
): { fromIndex: number; specifier: string } | null {
  let braceDepth = 0;
  let parenDepth = 0;
  let i = start;
  while (i < src.length) {
    const ch = src[i] ?? "";
    if (ch === "'" || ch === '"') {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === "`") {
      i = skipTemplateLiteral(src, i);
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      i++;
      continue;
    }
    if (braceDepth === 0 && parenDepth === 0) {
      if (ch === ";") return null;
      if (ch === "\n") {
        // Multi-line declarations may put `from` on a later line.
        let next = i + 1;
        while (next < src.length && /\s/.test(src[next] ?? "")) next++;
        if (!/^from\b/.test(src.slice(next, next + 5))) return null;
        i = next;
        continue;
      }
      if (
        ch === "f" &&
        src.startsWith("from", i) &&
        !isWordChar(src[i - 1]) &&
        !isWordChar(src[i + 4])
      ) {
        const j = skipWhitespace(src, i + 4);
        const quote = src[j];
        if (quote !== "'" && quote !== '"') return null;
        const end = skipQuoted(src, j, quote);
        return {
          fromIndex: i,
          specifier: src.slice(j + 1, end - 1),
        };
      }
    }
    i++;
  }
  return null;
}

/** True when every binding in a named clause is `type`-prefixed. */
function namedItemsAllTypeOnly(inner: string): boolean {
  return inner
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .every((item) => /^type\s+\S/.test(item));
}

/** Match a bare `{ ... }` named-imports/exports clause. */
function namedOnlyClause(clause: string): RegExpMatchArray | null {
  return clause.match(/^\{([\s\S]*)\}$/);
}

/** Offenders from one file's top-level import/export declarations. */
function barrelValueOffenders(file: string, source: string): string[] {
  const stripped = stripComments(source);
  const offenders: string[] = [];

  for (const declaration of findTopLevelDeclarations(stripped)) {
    if (declaration.keyword === "import") {
      const clauseStart = skipWhitespace(stripped, declaration.start + "import".length);
      const first = stripped[clauseStart];
      if (first === "'" || first === '"') {
        const end = skipQuoted(stripped, clauseStart, first);
        if (stripped.slice(clauseStart + 1, end - 1) === BARREL_SPECIFIER) {
          offenders.push(`${file}: side-effect import of the barrel`);
        }
        continue;
      }
      const tail = findFromSpecifier(stripped, clauseStart);
      if (!tail || tail.specifier !== BARREL_SPECIFIER) continue;
      const clause = stripped.slice(clauseStart, tail.fromIndex).trim();
      if (/^type\b/.test(clause)) continue;
      const named = namedOnlyClause(clause);
      if (named && namedItemsAllTypeOnly(named[1] ?? "")) continue;
      offenders.push(`${file}: value import from the barrel`);
      continue;
    }

    let clauseStart = skipWhitespace(stripped, declaration.start + "export".length);
    let isTypeOnly = false;
    if (/^type\b/.test(stripped.slice(clauseStart))) {
      isTypeOnly = true;
      clauseStart = skipWhitespace(stripped, clauseStart + "type".length);
    }
    const head = stripped[clauseStart];
    if (head !== "*" && head !== "{") continue;
    const tail = findFromSpecifier(stripped, clauseStart);
    if (!tail || tail.specifier !== BARREL_SPECIFIER) continue;
    if (isTypeOnly) continue;
    const clause = stripped.slice(clauseStart, tail.fromIndex).trim();
    const named = namedOnlyClause(clause);
    if (named && namedItemsAllTypeOnly(named[1] ?? "")) continue;
    // A re-export carries a runtime binding exactly like a value import.
    offenders.push(`${file}: value re-export of the barrel`);
  }

  return offenders;
}

// ===========================================================================
describe("browser-barrel guard (research Pattern 3 / Pitfall 2)", () => {
  it("frontend and widget Preact bundle never reference the env loader", () => {
    const root = repoRoot();
    // Browser graphs only: frontend (whole src) + the widget IIFE sources.
    // packages/widget/src Node-service files (config/env.ts, routes, …) are
    // INTENDED consumers — they are not part of any browser bundle.
    const browserRoots = [
      path.join(root, "packages/frontend/src"),
      path.join(root, "packages/widget/src/widget"),
    ];
    const nodeMarker = /loadRootEnv|loadEnv|node:fs|node:fs\/promises/;
    const offenders: string[] = [];
    let scanned = 0;

    for (const browserRoot of browserRoots) {
      for (const file of walkSourceFiles(browserRoot)) {
        // Test files and src/test/** run in Node under Vitest; they are not
        // part of the client bundle (Node-marker rule only).
        if (isTestPath(root, file)) continue;
        scanned += 1;
        if (nodeMarker.test(fs.readFileSync(file, "utf-8"))) offenders.push(file);
      }
    }

    expect(offenders).toEqual([]);
    // Anti-vacuity: an empty walk (wrong root) must not pass.
    expect(scanned).toBeGreaterThan(0);
  });

  it("frontend sources never value-import or value-re-export the shared barrel", () => {
    const root = repoRoot();
    // Phase 240 boundary (D-04a, D-08): the frontend client graph only.
    // The widget IIFE is out of this phase's scope — packages/widget/src/widget
    // keeps two pre-existing barrel value imports (hooks/useWidgetConfig.ts:9,
    // hooks/useWidgetChat.ts:18) that predate this phase and would be a
    // separate migration. The marker scan above still covers the widget root.
    const frontendSrc = path.join(root, "packages/frontend/src");
    const offenders: string[] = [];
    let scanned = 0;

    for (const file of walkSourceFiles(frontendSrc)) {
      scanned += 1;
      offenders.push(...barrelValueOffenders(file, fs.readFileSync(file, "utf-8")));
    }

    expect(offenders).toEqual([]);
    // Anti-vacuity: the barrel rule must actually scan the client tree.
    expect(scanned).toBeGreaterThan(0);
  });
});
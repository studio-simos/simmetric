// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
// Phase 283 (RBAC-07, D-01..D-04) — static RBAC route inventory gate.
//
// Part A proves the audit mechanism end-to-end on all 19 v0.41 endpoints:
// manifest row -> route source chain -> handler markers -> evidence test title
// -> docs/RBAC_AUDIT.md section 2 parity. Part B pins the per-file route
// baseline and Part C self-tests the scanner with synthetic sources.
//
// The scanner is string-aware and comment-aware: comments are stripped before
// token checks (so prose cannot satisfy a guard), multi-line registrations
// parse whole via balanced parentheses, only `router.use` calls that precede a
// route guard it, and duplicate registrations stay an array (never a Set).

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { describe, it, expect } from "@jest/globals";

const SERVER_SRC = path.resolve(__dirname, "..");
const SERVER_TESTS = __dirname;
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const DOC_PATH = path.join(REPO_ROOT, "docs/RBAC_AUDIT.md");

export const GUARD_CLASSES = [
  "permission-middleware",
  "admin-middleware",
  "handler-permission",
  "handler-access",
  "self-service-auth",
  "enrollment-auth",
  "public-challenge",
];

export const AUTHENTICATED_GUARD_CLASSES = GUARD_CLASSES.filter(
  (guardClass) => guardClass !== "public-challenge",
);

export const LICENSE_NONE_RATIONALE = "core feature, not license-gated";

export const RBAC_MANIFEST = [
  {
    file: "routes/auth.ts",
    mount: "/api/auth",
    method: "GET",
    path: "/mfa/status",
    guardClass: "self-service-auth",
    middleware: ["mfaRateLimiter", "authMiddleware"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 401, error: "Missing or invalid authorization header" },
    evidence: [
      {
        file: "mfaRoutes.test.ts",
        test: "returns 401 without a session on all three routes",
        status: 401,
      },
    ],
  },
  {
    file: "routes/auth.ts",
    mount: "/api/auth",
    method: "POST",
    path: "/mfa/enroll/start",
    guardClass: "enrollment-auth",
    middleware: ["mfaRateLimiter", "enrollmentTokenOrSessionAuth"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 401, error: "Missing or invalid authorization header" },
    evidence: [
      {
        file: "mfaRoutes.test.ts",
        test: "returns 401 without a session on all three routes",
        status: 401,
      },
    ],
  },
  {
    file: "routes/auth.ts",
    mount: "/api/auth",
    method: "POST",
    path: "/mfa/enroll/confirm",
    guardClass: "enrollment-auth",
    middleware: ["mfaRateLimiter", "enrollmentTokenOrSessionAuth"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 401, error: "Missing or invalid authorization header" },
    evidence: [
      {
        file: "mfaRoutes.test.ts",
        test: "returns 401 without a session on all three routes",
        status: 401,
      },
    ],
  },
  {
    file: "routes/auth.ts",
    mount: "/api/auth",
    method: "POST",
    path: "/mfa/disable",
    guardClass: "self-service-auth",
    middleware: ["mfaRateLimiter", "authMiddleware"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 401, error: "Missing or invalid authorization header" },
    evidence: [
      {
        file: "mfaRoutes.test.ts",
        test: "returns 401 without a session on both routes",
        status: 401,
      },
    ],
  },
  {
    file: "routes/auth.ts",
    mount: "/api/auth",
    method: "POST",
    path: "/mfa/recovery-codes/regenerate",
    guardClass: "self-service-auth",
    middleware: ["mfaRateLimiter", "authMiddleware"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 401, error: "Missing or invalid authorization header" },
    evidence: [
      {
        file: "mfaRoutes.test.ts",
        test: "returns 401 without a session on both routes",
        status: 401,
      },
    ],
  },
  {
    file: "routes/auth.ts",
    mount: "/api/auth",
    method: "POST",
    path: "/mfa/verify",
    guardClass: "public-challenge",
    middleware: ["mfaRateLimiter"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 400, error: "Invalid request body" },
    evidence: [
      {
        file: "mfaRoutes.test.ts",
        test: "is public and rejects malformed bodies with 400 { error, details }",
        status: 400,
      },
    ],
  },
  {
    file: "routes/chatSearch.ts",
    mount: "/api/workspaces",
    method: "GET",
    path: "/:workspaceId/chats/search",
    guardClass: "handler-access",
    middleware: ["authMiddleware", "tenantContextMiddleware"],
    handlerMarkers: ["resolveAccessContext", "resolveChatWorkspaceRole", "chatAccessWhere"],
    license: "none",
    expectedDenial: { status: 404, error: "Workspace not found" },
    evidence: [
      {
        file: "chatSearch.routes.test.ts",
        test: "returns the non-enumerating 404 when role is null and visible chat count is 0",
        status: 404,
      },
      {
        file: "chatSearch.routes.test.ts",
        test: "returns 401 without an Authorization header",
        status: 401,
      },
    ],
  },
  {
    file: "routes/chatSecrets.ts",
    mount: "/api/workspaces",
    method: "POST",
    path: "/:workspaceId/chats/:chatId/messages/:messageId/reveal",
    guardClass: "handler-permission",
    middleware: ["authMiddleware", "tenantContextMiddleware"],
    handlerMarkers: ["hasDlpUnmaskPermission"],
    license: "none",
    expectedDenial: { status: 403, error: "secret_reveal_forbidden" },
    evidence: [
      {
        file: "chatSecretReveal.test.ts",
        test: "permission, non-owner, admin non-owner, NULL owner, DLP off and non-local destination all match byte-for-byte",
        status: 403,
      },
      {
        file: "chatSecretReveal.test.ts",
        test: "all not-found outcomes return the same byte-identical 404 body with zero audit rows",
        status: 404,
      },
      {
        file: "chatSecretReveal.test.ts",
        test: "returns 401 without an Authorization header",
        status: 401,
      },
    ],
  },
  {
    file: "routes/documents.ts",
    mount: "/api/documents",
    method: "GET",
    path: "/:documentId/acl",
    guardClass: "permission-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", 'requirePermission("document:read")'],
    permission: "document:read",
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Insufficient permissions" },
    evidence: [
      {
        file: "documentAclRoutes.test.ts",
        test: "requires authentication (401 without a token)",
        status: 401,
      },
      {
        file: "documentAclRoutes.test.ts",
        test: "rejects a caller without document:read with the legacy 403 body",
        status: 403,
      },
    ],
  },
  {
    file: "routes/documents.ts",
    mount: "/api/documents",
    method: "PUT",
    path: "/:documentId/acl",
    guardClass: "permission-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", 'requirePermission("document:write")'],
    permission: "document:write",
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Insufficient permissions" },
    evidence: [
      {
        file: "documentAclRoutes.test.ts",
        test: "requires authentication (401 without a token)",
        status: 401,
      },
      {
        file: "documentAclRoutes.test.ts",
        test: "rejects a caller without document:write with 403 and writes nothing",
        status: 403,
      },
    ],
  },
  {
    file: "routes/settings.ts",
    mount: "/api/system/settings",
    method: "PUT",
    path: "/admin-privacy",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "settings.test.ts",
        test: "no token gets 401",
        status: 401,
      },
      {
        file: "settings.test.ts",
        test: "non-admin gets 403 and nothing is written",
        status: 403,
      },
    ],
  },
  {
    file: "routes/settings.ts",
    mount: "/api/system/settings",
    method: "PUT",
    path: "/two-factor-policy",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "settings.test.ts",
        test: "no token gets 401",
        status: 401,
      },
      {
        file: "settings.test.ts",
        test: "non-admin gets 403 and nothing is written",
        status: 403,
      },
    ],
  },
  {
    file: "routes/settings.ts",
    mount: "/api/system/settings",
    method: "GET",
    path: "/dlp-model",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "settings.test.ts",
        test: "GET no token gets 401",
        status: 401,
      },
      {
        file: "settings.test.ts",
        test: "GET non-admin gets 403",
        status: 403,
      },
    ],
  },
  {
    file: "routes/settings.ts",
    mount: "/api/system/settings",
    method: "PUT",
    path: "/dlp-model",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "settings.test.ts",
        test: "no token PUT gets 401 and writes nothing",
        status: 401,
      },
      {
        file: "settings.test.ts",
        test: "non-admin PUT gets 403 and writes nothing",
        status: 403,
      },
    ],
  },
  {
    file: "routes/systemEnv.ts",
    mount: "/api/system",
    method: "GET",
    path: "/env",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "systemEnvRoutes.test.ts",
        test: "401 without authentication — detection and read are not consulted",
        status: 401,
      },
      {
        file: "systemEnvRoutes.test.ts",
        test: "403 for a non-admin — detection and read are not consulted",
        status: 403,
      },
    ],
  },
  {
    file: "routes/systemEnv.ts",
    mount: "/api/system",
    method: "PUT",
    path: "/env",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "systemEnvRoutes.test.ts",
        test: "401 without authentication — no write, no audit",
        status: 401,
      },
      {
        file: "systemEnvRoutes.test.ts",
        test: "403 for a non-admin — no write, no audit",
        status: 403,
      },
    ],
  },
  {
    file: "routes/systemEnv.ts",
    mount: "/api/system",
    method: "POST",
    path: "/restart",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "systemRestartRoutes.test.ts",
        test: "401 without authentication — no audit, no shutdown",
        status: 401,
      },
      {
        file: "systemRestartRoutes.test.ts",
        test: "403 for a non-admin — no audit, no shutdown",
        status: 403,
      },
    ],
  },
  {
    file: "routes/workspaces.ts",
    mount: "/api/workspaces",
    method: "POST",
    path: "/:workspaceId/break-glass",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "workspaceAccess.routes.test.ts",
        test: "no token → 401, no create and no audit",
        status: 401,
      },
      {
        file: "workspaceAccess.routes.test.ts",
        test: "non-admin token → 403, no create and no audit",
        status: 403,
      },
    ],
  },
  {
    file: "routes/workspaces.ts",
    mount: "/api/workspaces",
    method: "DELETE",
    path: "/:workspaceId/break-glass",
    guardClass: "admin-middleware",
    middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 403, error: "Admin access required" },
    evidence: [
      {
        file: "workspaceAccess.routes.test.ts",
        test: "no token → 401, no deleteMany and no audit",
        status: 401,
      },
      {
        file: "workspaceAccess.routes.test.ts",
        test: "non-admin → 403, no deleteMany and no audit",
        status: 403,
      },
    ],
  },
];

/** True when a `/` at slashIdx begins a regex literal rather than a division. */
function isRegexStart(src: string, slashIdx: number): boolean {
  let i = slashIdx - 1;
  while (i >= 0 && /\s/.test(src[i])) i--;
  if (i < 0) return true;
  const ch = src[i];
  if ("(,=:[!&|?{};+-*%<>~^".includes(ch)) return true;
  if (/[A-Za-z0-9_$]/.test(ch)) {
    let start = i;
    while (start >= 0 && /[A-Za-z0-9_$]/.test(src[start])) start--;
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

/** Index of the last character of the regex literal starting at slashIdx. */
function skipRegexLiteral(src: string, slashIdx: number): number {
  let inClass = false;
  for (let i = slashIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n") return slashIdx;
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
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      return j - 1;
    }
  }
  return slashIdx;
}

/** Remove line and block comments while preserving string and regex literals. */
export function stripComments(source: string): string {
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
        i = skipRegexLiteral(source, i);
      } else if (ch === "'" || ch === '"' || ch === "`") {
        state = ch;
      }
    } else if (state === "line") {
      if (ch === "\n") {
        state = "code";
      } else {
        out[i] = " ";
      }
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
      }
    }
  }
  return out.join("");
}

/** Index of the closing ')' matching the '(' at openIdx, string-aware. */
function findMatchingParen(src: string, openIdx: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && isRegexStart(src, i)) {
      i = skipRegexLiteral(src, i);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Every router.<method>(...) call, preserving duplicates as an array. */
export function extractRouteCalls(source: string) {
  const src = stripComments(source);
  const re = /\brouter\.(get|post|put|patch|delete)\s*\(/g;
  const calls: Array<{ method: string; path: string | null; callText: string; index: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(src)) !== null) {
    const openIdx = src.indexOf("(", match.index);
    const closeIdx = findMatchingParen(src, openIdx);
    if (closeIdx === -1) continue;
    const callText = src.slice(openIdx, closeIdx + 1);
    const pathMatch = callText.match(/^\(\s*(["'`])([^"'`]*)\1/);
    calls.push({
      method: match[1].toUpperCase(),
      path: pathMatch ? pathMatch[2] : null,
      callText,
      index: match.index,
    });
  }
  return calls;
}

/** Every router.use(...) call with its args text and source offset. */
export function extractUseCalls(source: string) {
  const src = stripComments(source);
  const re = /\brouter\.use\s*\(/g;
  const calls: Array<{ argsText: string; index: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(src)) !== null) {
    const openIdx = src.indexOf("(", match.index);
    const closeIdx = findMatchingParen(src, openIdx);
    if (closeIdx === -1) continue;
    calls.push({
      argsText: src.slice(openIdx + 1, closeIdx),
      index: match.index,
    });
  }
  return calls;
}

/** Split a registration call into its middleware chain text and handler text. */
export function splitChainAndHandler(callText: string) {
  const match = callText.match(/\basync\s*\(|\bfunction\b|=>|\(req\b/);
  const at = match ? match.index : callText.length;
  return {
    chainText: callText.slice(0, at),
    handlerText: callText.slice(at),
  };
}

/** Route chain plus the args of every router.use call that precedes the route. */
export function effectiveChain(
  route: { chainText?: string; callText?: string; index: number },
  useCalls: Array<{ argsText: string; index: number }>,
): string {
  const chain = route.chainText ?? splitChainAndHandler(route.callText ?? "").chainText;
  const preceding = useCalls
    .filter((useCall) => useCall.index < route.index)
    .map((useCall) => useCall.argsText);
  return [...preceding, chain].join(", ");
}

/** Extract "METHOD path" rows from docs/RBAC_AUDIT.md section 2. */
export function parseAuditSection2(docText: string): string[] {
  const lines = docText.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "## 2. New endpoints");
  if (start === -1) return [];
  const rows: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("## ")) break;
    const match = line.match(/^\|\s*\d+\s*\|\s*(GET|POST|PUT|PATCH|DELETE)\s*\|\s*`([^`]+)`\s*\|/);
    if (match) rows.push(`${match[1]} ${match[2]}`);
  }
  return rows;
}

function manifestRoute(entry) {
  const source = fs.readFileSync(path.join(SERVER_SRC, entry.file), "utf8");
  const calls = extractRouteCalls(source);
  const useCalls = extractUseCalls(source);
  const matches = calls.filter(
    (call) => call.method === entry.method && call.path === entry.path,
  );
  return { source, calls, useCalls, matches };
}

const MANIFEST_KEYS_BY_FILE = new Map<string, Set<string>>();
for (const entry of RBAC_MANIFEST) {
  const key = `${entry.method} ${entry.path}`;
  if (!MANIFEST_KEYS_BY_FILE.has(entry.file)) {
    MANIFEST_KEYS_BY_FILE.set(entry.file, new Set());
  }
  MANIFEST_KEYS_BY_FILE.get(entry.file).add(key);
}

/** Read a route file relative to SERVER_SRC and return its parsed registrations. */
export function scanRouteFile(relativeFile: string) {
  const source = fs.readFileSync(path.join(SERVER_SRC, relativeFile), "utf8");
  return extractRouteCalls(source);
}

/** Sorted "METHOD path" multiset for one file, excluding manifest routes. */
export function baselineKeys(relativeFile: string, routes): string[] {
  const manifestKeys = MANIFEST_KEYS_BY_FILE.get(relativeFile) ?? new Set();
  return routes
    .map((route) => `${route.method} ${route.path}`)
    .filter((key) => !manifestKeys.has(key))
    .sort();
}

/** Per-file baseline pin: count and SHA-256 of the sorted multiset. */
export function computeBaseline(relativeFile: string, routes) {
  const baseline = baselineKeys(relativeFile, routes);
  return {
    count: baseline.length,
    sha256: crypto.createHash("sha256").update(baseline.join("\n")).digest("hex"),
  };
}

/**
 * Compare scanned baselines against a pinned snapshot. Returns one mismatch
 * per file that was added, removed, or whose count/hash drifted, carrying the
 * current baseline list for diagnosis.
 */
export function compareBaseline(actual, snapshot) {
  const files = Array.from(new Set([...Object.keys(actual), ...Object.keys(snapshot)])).sort();
  const mismatches: Array<{
    file: string;
    expected: { count: number; sha256: string } | null;
    actual: { count: number; sha256: string } | null;
    currentBaseline: string[];
  }> = [];
  for (const file of files) {
    const actualEntry = actual[file] ?? null;
    const expectedEntry = snapshot[file] ?? null;
    if (
      !actualEntry ||
      !expectedEntry ||
      actualEntry.count !== expectedEntry.count ||
      actualEntry.sha256 !== expectedEntry.sha256
    ) {
      mismatches.push({
        file,
        expected: expectedEntry,
        actual: actualEntry
          ? { count: actualEntry.count, sha256: actualEntry.sha256 }
          : null,
        currentBaseline: actualEntry?.baseline ?? [],
      });
    }
  }
  return mismatches;
}

/** Guard-class violations for one manifest entry against its chain and handler text. */
export function guardClassViolations(entry, chain: string, handlerText: string): string[] {
  const violations: string[] = [];
  if (!GUARD_CLASSES.includes(entry.guardClass)) {
    violations.push(`unknown guard class ${entry.guardClass}`);
  }
  for (const token of entry.middleware ?? []) {
    if (!chain.includes(token)) violations.push(`missing middleware token ${token}`);
  }
  if (entry.guardClass === "permission-middleware") {
    if (!entry.permission) {
      violations.push("permission-middleware requires a permission field");
    } else if (!chain.includes(`requirePermission("${entry.permission}")`)) {
      violations.push(`missing requirePermission("${entry.permission}")`);
    }
  }
  if (entry.guardClass === "admin-middleware" && !chain.includes("requireAdmin")) {
    violations.push("missing requireAdmin");
  }
  if (entry.guardClass === "self-service-auth") {
    if (!chain.includes("authMiddleware")) violations.push("missing authMiddleware");
    if (chain.includes("requirePermission")) violations.push("forbidden requirePermission");
    if (chain.includes("requireAdmin")) violations.push("forbidden requireAdmin");
  }
  if (
    entry.guardClass === "enrollment-auth" &&
    !chain.includes("enrollmentTokenOrSessionAuth")
  ) {
    violations.push("missing enrollmentTokenOrSessionAuth");
  }
  if (entry.guardClass === "public-challenge") {
    for (const forbidden of [
      "authMiddleware",
      "enrollmentTokenOrSessionAuth",
      "requirePermission",
      "requireAdmin",
    ]) {
      if (chain.includes(forbidden)) violations.push(`forbidden ${forbidden}`);
    }
  }
  if (entry.guardClass === "handler-permission" || entry.guardClass === "handler-access") {
    if (!Array.isArray(entry.handlerMarkers) || entry.handlerMarkers.length === 0) {
      violations.push("handler class requires non-empty handlerMarkers");
    } else {
      for (const marker of entry.handlerMarkers) {
        if (!handlerText.includes(marker)) violations.push(`missing handler marker ${marker}`);
      }
    }
  }
  return violations;
}

/** Check synthetic or real source routes against a manifest. */
export function checkSourceRoutes(
  source: string,
  relativeFile: string,
  manifest = RBAC_MANIFEST,
): string[] {
  const calls = extractRouteCalls(source);
  const useCalls = extractUseCalls(source);
  const violations: string[] = [];
  for (const route of calls) {
    const entry = manifest.find(
      (candidate) =>
        candidate.file === relativeFile &&
        candidate.method === route.method &&
        candidate.path === route.path,
    );
    if (!entry) {
      violations.push(`undeclared route ${route.method} ${route.path}`);
      continue;
    }
    const { chainText, handlerText } = splitChainAndHandler(route.callText);
    const chain = effectiveChain({ ...route, chainText }, useCalls);
    for (const violation of guardClassViolations(entry, chain, handlerText)) {
      violations.push(`${route.method} ${route.path}: ${violation}`);
    }
  }
  return violations;
}

function listRouteFiles(): string[] {
  return fs
    .readdirSync(path.join(SERVER_SRC, "routes"))
    .filter((name) => name.endsWith(".ts"))
    .sort()
    .map((name) => `routes/${name}`);
}

function scanBaselineMap() {
  const actual: Record<string, { count: number; sha256: string; baseline: string[] }> = {};
  for (const file of listRouteFiles()) {
    const routes = scanRouteFile(file);
    actual[file] = { ...computeBaseline(file, routes), baseline: baselineKeys(file, routes) };
  }
  return actual;
}

/**
 * Per-file baseline snapshot excluding the 19 manifest routes. A route added,
 * removed or renamed in any routes/*.ts file changes that file's pin and fails
 * Part B until the manifest or snapshot is updated deliberately. Duplicates
 * stay in the multiset (routes/projects.ts has two duplicate pairs).
 */
export const BASELINE_SNAPSHOT: Record<string, { count: number; sha256: string }> = {
  "routes/agency.ts": { count: 10, sha256: "626400bb6bece1b2f255ba169d2d7b0a7625d8a5bbedf6ba4707e970915934c1" },
  "routes/analytics.ts": { count: 6, sha256: "1dd68d4acd9906e8f50ee530c555afd45a2b84bb081ed07aac19c808bda6ba0b" },
  "routes/apiKeys.ts": { count: 3, sha256: "211a849d65ad5ea21ce241c05d0a671a3bc0186d9cf9dea460acc1a5f5a0db7e" },
  "routes/archiveConfig.ts": { count: 3, sha256: "0a99f9d417d7a6fba851be0b9e09fc5db33722ba03c631d64fd62f9de46f1f04" },
  "routes/archiveExport.ts": { count: 1, sha256: "2d1c541588e3fa9065bda2aee99ce196f156005b4cb9dccef89a13b74794e9df" },
  "routes/archiveGraph.ts": { count: 1, sha256: "fd09d239ca83f8c6f381100038e9e629e3f557927621abfa4d541b59705ddf77" },
  "routes/archiveImport.ts": { count: 3, sha256: "523d74bb7f11fb9d4b48c31e0fe9179632ddbcc7a122773f68862665ff76e13b" },
  "routes/archiveIndex.ts": { count: 1, sha256: "14b1d4f56067cd7e41cc9cacdf3ed395a48da790b3f79a443c5bc08f54fef218" },
  "routes/archivePages.ts": { count: 5, sha256: "810a4a71985b197e9730698c29a42935e35d4096cdb4e5fb481ef42024c73b1e" },
  "routes/archiveSchemaTemplates.ts": { count: 4, sha256: "df22c91ea50e4ac8f4a5327f68ffd60afcdc2130651a47389ec99472356c7eb2" },
  "routes/archiveSearch.ts": { count: 1, sha256: "aba6488258a1218eaac06a8d31698b9d253dc759f8507f945eec98441bb50720" },
  "routes/archives.ts": { count: 7, sha256: "851e5a77025e7ed256433d3df493978fd5fc32e9e48a6f874cc43720cd068ef6" },
  "routes/auth.ts": { count: 13, sha256: "196789d1d5474b0bb12250ba44467e2d1f3e53e020e1a7ac7b7bc909113ad280" },
  "routes/authLdapComposite.ts": { count: 1, sha256: "72f4d4613a486bf82a424d94749b077e4185263e372e358864dc31150d1f626e" },
  "routes/chat.ts": { count: 3, sha256: "494562a6c172725cbcf7f11796038fc7874fb193dcaaa80e7d775bd2bd66483c" },
  "routes/chatAgentConfig.ts": { count: 2, sha256: "2c83c276a8e20e842b9a4cedd31820d26e795684ab10de2b263113bd7716e97d" },
  "routes/chatCost.ts": { count: 2, sha256: "2586d8fd3014bd0e08cca5cc0f905f1c767c3bc5d22a76c1472cbfdda98b58c0" },
  "routes/chatCrud.ts": { count: 9, sha256: "51e8ba1cfb85f50f44a4836a15a3eca7aed1adf4fbbce50c2739e5f50aa1f5c6" },
  "routes/chatExport.ts": { count: 2, sha256: "d95c9b32ca3f7e80c0fbfb8e83007a9cb0b47afac17b891cd625ce24c16b3287" },
  "routes/chatImport.ts": { count: 2, sha256: "41410099d69441c633e85f696becb426a400c04105c8715167734c4b5a17af06" },
  "routes/chatList.ts": { count: 2, sha256: "6fa9fcad993b50e25b9b669fb70fe5ab04f810971f2b7a59ba9e57a151d4bd4f" },
  "routes/chatPrivacyLedger.ts": { count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  "routes/chatRetention.ts": { count: 1, sha256: "d19a754f60ab02a146464e5db4411dc292cce20e4101741228d4cf917968f78a" },
  "routes/chatSearch.ts": { count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  "routes/chatSecrets.ts": { count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  "routes/chatTokens.ts": { count: 2, sha256: "3b1beb76609004fb91ba55d84ca7e8e1cf6963199eb210c381cbc6d05427654b" },
  "routes/connectorOAuthCallback.ts": { count: 1, sha256: "bac3ea6fe8ade94f3c1388085e2469ac5995760feabf29b5619372bbf259d63e" },
  "routes/connectors.ts": { count: 13, sha256: "26b698ecddd513572cae4daeee632f78bb82c8a26e2a8b57b4c375fe015a39a7" },
  "routes/dlpPatterns.ts": { count: 5, sha256: "8161e15a08e178cce686cab9886a83ea9513905105cd7e6445038270e0f1e36d" },
  "routes/documents.ts": { count: 11, sha256: "79356c97e37bd8f1af5813763ab13d420e2b22d870823151f74a0c1f6d156cb4" },
  "routes/e2eHelpers.ts": { count: 24, sha256: "925e828565175ba12b27c0eb40a8a6f0a7fccdb67a0715e3f21db4aba2ae10dd" },
  "routes/filters.ts": { count: 2, sha256: "a00dadf8049eddd1969f28622e8440c3bd35a19b81122c094d77c0137d714698" },
  "routes/health.ts": { count: 4, sha256: "775df0e265ee8eb934324661b9be7dd5b0444d88ac054d0d8fea741fd33a8191" },
  "routes/htmlSnippets.ts": { count: 4, sha256: "9b13649e7b7fbaa6cd69b2c94c9bd0e11ecd34b355821aa741c6f4682f730e29" },
  "routes/imageGallery.ts": { count: 3, sha256: "130c6cf6d1ca12223c555969d85d13fdf5db0dcfb11e8eb7f570360e630b5b36" },
  "routes/images.ts": { count: 4, sha256: "168c4fff53c8689993738e3cd356acb6b646d0f7b4fc0afae1d62292e9066e50" },
  "routes/internalWidget.ts": { count: 8, sha256: "72cb934ac9e6d5f3a21aeacba48e31f4f66b35efdbbc1e643bd9d614f749e783" },
  "routes/license.ts": { count: 5, sha256: "91113adf990a5653418ee183efc42ea3c38742bd5631a910918757dd83961f13" },
  "routes/marketplace.ts": { count: 7, sha256: "63d221e4996eabbe63d4fdfc1e92eaa3ad4ae17ec38fd27c7bcfe4eb0754b2c3" },
  "routes/mcp.ts": { count: 10, sha256: "f9a3bf58bf27fc5e795e68ca71fb58fdcd85c5d2e4ced8eb30b7a24cbd0c0e4c" },
  "routes/mcpOAuthCallback.ts": { count: 1, sha256: "bac3ea6fe8ade94f3c1388085e2469ac5995760feabf29b5619372bbf259d63e" },
  "routes/mcpPins.ts": { count: 3, sha256: "871b4a5f54bf9645e79896fd44f1bc23eb831fc3d8c6ed21f1e2115bf7b5c6ad" },
  "routes/memories.ts": { count: 7, sha256: "f1e7532a6642459357c940aee461b12803c3a2b4eafd609d6c2b920a324272e4" },
  "routes/oauthStartCapacity.ts": { count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  "routes/ocr.ts": { count: 7, sha256: "9bfd69a3c0803efdb446e6f68978292d521b178c7cd82b381c5d24237ee0d752" },
  "routes/pluginAssets.ts": { count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  "routes/plugins.ts": { count: 7, sha256: "0455aeb8da1736c9620d06af95025f9bc09d086e6a8729f9fcdfc3041706fda2" },
  "routes/privacyLedger.ts": { count: 2, sha256: "9eb6b278c8d70b14ca438457f19e50a8ddd8589301d77d61c83dd4bd0d4e9626" },
  "routes/projects.ts": { count: 11, sha256: "a2504321e9af31a3c04c6733c14dab1de893e6ff93c223ddbf56b14aa5854ab7" },
  "routes/providerPresets.ts": { count: 3, sha256: "a32601353fb5a8c48cd268223c96ae17b98d714b117d184e7cb8803965306f62" },
  "routes/providers.ts": { count: 20, sha256: "9fa96dbfb5eb95831568ffff109992d3ad159b89872510d644d69caf5616eaa4" },
  "routes/push.ts": { count: 4, sha256: "591d0e550a66083054416b85b782d9e8caf4330ab0a4ef68041c09448de365ff" },
  "routes/quota.ts": { count: 6, sha256: "f71e494c456eb7520498aa84218fee083ec10a5ef92f25ebfb36e706374c18d9" },
  "routes/roles.ts": { count: 11, sha256: "60682f1f8c583e9b345a15123fc2c7c4bd02f8ff8cbe36aaf87d3f8ac1751379" },
  "routes/settings.ts": { count: 9, sha256: "cbceceb1133829ff1c4c5fbece7b2e135e0b839e328239aadfd34d835e12747c" },
  "routes/skills.ts": { count: 1, sha256: "6104e4fb9f0ac2e2a09fc3399a2f25b6a9711eac2c82fdfd9f4c840d9c5c1168" },
  "routes/synthesis.ts": { count: 9, sha256: "d79f9c1b0a9a108f9542a57819a926d10baf6b1247f2b3746691a3f07eece364" },
  "routes/system.ts": { count: 11, sha256: "54f11fd4aa0f7b33ed4c7fe1accdcbdf6e06878fa5fdf7284a093cb2d37d5a01" },
  "routes/systemEnv.ts": { count: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
  "routes/templates.ts": { count: 5, sha256: "36a3f3c9b9413413e0b70b2baea228c07c0b16f8b713c522b136d37a586af9e2" },
  "routes/uploads.ts": { count: 7, sha256: "7fd3ed2d0bd88e0cc116b511fbfff0087d11dd46a89d9b8f827250bd099ddd9e" },
  "routes/userModels.ts": { count: 8, sha256: "f5bf99fddc4230f44f42667861d62bf6cce68437b4adfd3d34f6a9069240a84f" },
  "routes/users.ts": { count: 8, sha256: "ba3ef7a9079645a7e92303e31006b02fca4c5a9371f28ae60ee09b36c5913f66" },
  "routes/webhooks.ts": { count: 5, sha256: "8fc578747ad3a54d2f75a5cec26aecf2559c67644afb2e1b90a98b94f0818858" },
  "routes/widgets.ts": { count: 23, sha256: "082c78638886a1a6a90ef6f7585f1ffd3137df33d7cec051bd2efc7d7bd60a25" },
  "routes/wikiChat.ts": { count: 6, sha256: "5a7640c4b44b5f5849601519aa49eee0d6c56e994897144ee908992e690b13b2" },
  "routes/wikilinks.ts": { count: 5, sha256: "41f4fc6bee25de7928082b6d8dbd5dab754c1101f32ae8acca606ad737273386" },
  "routes/workspaces.ts": { count: 16, sha256: "e5ec963513124220ef322b34be289137e798c12563983ac3ce9a5ebf1ea19a90" },
};

describe("rbacRouteInventory — Part A: manifest ↔ source", () => {
  it("declares a unique route entry for every manifest row", () => {
    for (const entry of RBAC_MANIFEST) {
      const { matches } = manifestRoute(entry);
      expect(matches).toHaveLength(1);
    }
  });

  it("enforces the declared guard class against the route source and handler markers", () => {
    for (const entry of RBAC_MANIFEST) {
      expect(GUARD_CLASSES).toContain(entry.guardClass);

      const { matches, useCalls } = manifestRoute(entry);
      expect(matches).toHaveLength(1);
      const route = matches[0];
      const { chainText, handlerText } = splitChainAndHandler(route.callText);
      const chain = effectiveChain({ ...route, chainText }, useCalls);

      for (const token of entry.middleware ?? []) {
        expect(chain).toContain(token);
      }

      if (entry.guardClass === "permission-middleware") {
        expect(entry.permission).toBeTruthy();
        expect(chain).toContain(`requirePermission("${entry.permission}")`);
      }
      if (entry.guardClass === "admin-middleware") {
        expect(chain).toContain("requireAdmin");
      }
      if (entry.guardClass === "self-service-auth") {
        expect(chain).toContain("authMiddleware");
        expect(chain).not.toContain("requirePermission");
        expect(chain).not.toContain("requireAdmin");
      }
      if (entry.guardClass === "enrollment-auth") {
        expect(chain).toContain("enrollmentTokenOrSessionAuth");
      }
      if (entry.guardClass === "public-challenge") {
        expect(chain).not.toContain("authMiddleware");
        expect(chain).not.toContain("enrollmentTokenOrSessionAuth");
        expect(chain).not.toContain("requirePermission");
        expect(chain).not.toContain("requireAdmin");
      }
      if (entry.guardClass === "handler-permission" || entry.guardClass === "handler-access") {
        expect(Array.isArray(entry.handlerMarkers)).toBe(true);
        expect(entry.handlerMarkers.length).toBeGreaterThan(0);
        for (const marker of entry.handlerMarkers) {
          expect(handlerText).toContain(marker);
        }
      }
    }
  });

  it("requires license none chains to be free of requireFeature", () => {
    expect(LICENSE_NONE_RATIONALE).toBe("core feature, not license-gated");
    for (const entry of RBAC_MANIFEST) {
      if (entry.license !== "none") continue;
      const { matches, useCalls } = manifestRoute(entry);
      expect(matches).toHaveLength(1);
      const route = matches[0];
      const { chainText } = splitChainAndHandler(route.callText);
      const chain = effectiveChain({ ...route, chainText }, useCalls);
      expect(`${chain}\n${route.callText}`).not.toContain("requireFeature(");
    }
  });

  it("resolves every evidence title in its test file", () => {
    for (const entry of RBAC_MANIFEST) {
      for (const evidence of entry.evidence) {
        const evidencePath = path.join(SERVER_TESTS, evidence.file);
        expect(fs.existsSync(evidencePath)).toBe(true);
        const src = fs.readFileSync(evidencePath, "utf8");
        expect(src).toContain(evidence.test);
      }
    }
  });

  it("requires 401 evidence for every authenticated guard class and the expected denial status", () => {
    for (const entry of RBAC_MANIFEST) {
      const statuses = entry.evidence.map((evidence) => evidence.status);
      if (AUTHENTICATED_GUARD_CLASSES.includes(entry.guardClass)) {
        expect(statuses).toContain(401);
      }
      expect(statuses).toContain(entry.expectedDenial.status);
    }
  });

  it("keeps docs/RBAC_AUDIT.md section 2 in exact parity with the manifest", () => {
    const docText = fs.readFileSync(DOC_PATH, "utf8");
    const docRows = parseAuditSection2(docText).sort();
    const manifestRows = RBAC_MANIFEST.map(
      (entry) => `${entry.method} ${entry.mount}${entry.path}`,
    ).sort();
    expect(docRows).toEqual(manifestRows);
  });
});

describe("rbacRouteInventory — Part B: inventory drift (baseline snapshot pinned)", () => {
  it("pins the per-file baseline snapshot excluding manifest routes", () => {
    const actual = scanBaselineMap();
    expect(Object.keys(actual).sort()).toEqual(Object.keys(BASELINE_SNAPSHOT).sort());
    const mismatches = compareBaseline(actual, BASELINE_SNAPSHOT);
    if (mismatches.length > 0) {
      throw new Error(
        `RBAC baseline drift:\n${mismatches
          .map((mismatch) => `${mismatch.file}: ${JSON.stringify(mismatch.currentBaseline)}`)
          .join("\n")}`,
      );
    }
    expect(mismatches).toEqual([]);
    for (const [file, pin] of Object.entries(BASELINE_SNAPSHOT)) {
      expect(computeBaseline(file, scanRouteFile(file))).toEqual(pin);
    }
  });

  it("fails when a scanned route is missing from both the manifest and the baseline", () => {
    const file = "routes/projects.ts";
    const source = fs.readFileSync(path.join(SERVER_SRC, file), "utf8");
    const routes = extractRouteCalls(source);
    const baselinePin = computeBaseline(file, routes);
    const snapshot = { [file]: baselinePin };

    const addedRoutes = [
      ...routes,
      { method: "GET", path: "/:projectId/undeclared-drift", callText: "", index: Number.MAX_SAFE_INTEGER },
    ];
    const addedActual = {
      [file]: { ...computeBaseline(file, addedRoutes), baseline: baselineKeys(file, addedRoutes) },
    };
    const addedMismatches = compareBaseline(addedActual, snapshot);
    expect(addedMismatches).toHaveLength(1);
    expect(addedMismatches[0].file).toBe(file);
    expect(addedMismatches[0].actual.count).toBe(baselinePin.count + 1);
    expect(addedMismatches[0].actual.sha256).not.toBe(baselinePin.sha256);
    expect(addedMismatches[0].currentBaseline).toContain("GET /:projectId/undeclared-drift");

    const removedRoutes = routes.filter(
      (route) => !(route.method === "DELETE" && route.path === "/:projectId/access"),
    );
    const removedActual = {
      [file]: { ...computeBaseline(file, removedRoutes), baseline: baselineKeys(file, removedRoutes) },
    };
    const removedMismatches = compareBaseline(removedActual, snapshot);
    expect(removedMismatches).toHaveLength(1);
    expect(removedMismatches[0].actual.count).toBe(baselinePin.count - 1);
    expect(removedMismatches[0].actual.sha256).not.toBe(baselinePin.sha256);
    expect(removedMismatches[0].currentBaseline).not.toContain("DELETE /:projectId/access");
  });
});

describe("rbacRouteInventory — Part C: scanner self-test (synthetic sources)", () => {
  const baseEntry = {
    file: "routes/synthetic.ts",
    mount: "/api/synthetic",
    guardClass: "self-service-auth",
    middleware: ["authMiddleware"],
    handlerMarkers: [],
    license: "none",
    expectedDenial: { status: 401, error: "Missing or invalid authorization header" },
    evidence: [],
  };

  it("flags an unguarded or undeclared route", () => {
    const source = `router.get("/open", async (req, res) => { res.json({}); });`;
    expect(checkSourceRoutes(source, "routes/synthetic.ts", [])).toEqual([
      "undeclared route GET /open",
    ]);
    const declared = [{ ...baseEntry, method: "GET", path: "/open" }];
    const violations = checkSourceRoutes(source, "routes/synthetic.ts", declared);
    expect(violations.join("\n")).toContain("authMiddleware");
  });

  it("accepts a declared guarded route on single-line and multi-line registrations", () => {
    const singleSource = `router.get("/x", authMiddleware, async (req, res) => {});`;
    const singleCalls = extractRouteCalls(singleSource);
    expect(singleCalls).toHaveLength(1);
    expect(singleCalls[0].method).toBe("GET");
    expect(singleCalls[0].path).toBe("/x");
    const singleChain = effectiveChain(
      {
        ...singleCalls[0],
        chainText: splitChainAndHandler(singleCalls[0].callText).chainText,
      },
      extractUseCalls(singleSource),
    );
    expect(singleChain).toContain("authMiddleware");
    expect(
      checkSourceRoutes(singleSource, "routes/synthetic.ts", [
        { ...baseEntry, method: "GET", path: "/x" },
      ]),
    ).toEqual([]);

    const multiSource = `router.post(
  "/y",
  authMiddleware,
  tenantContextMiddleware,
  requireAdmin,
  async (req, res) => {
    res.json({});
  },
);`;
    const multiCalls = extractRouteCalls(multiSource);
    expect(multiCalls).toHaveLength(1);
    expect(multiCalls[0].method).toBe("POST");
    expect(multiCalls[0].path).toBe("/y");
    const multiChain = effectiveChain(
      {
        ...multiCalls[0],
        chainText: splitChainAndHandler(multiCalls[0].callText).chainText,
      },
      extractUseCalls(multiSource),
    );
    expect(multiChain).toContain("authMiddleware");
    expect(multiChain).toContain("tenantContextMiddleware");
    expect(multiChain).toContain("requireAdmin");
    expect(
      checkSourceRoutes(multiSource, "routes/synthetic.ts", [
        {
          ...baseEntry,
          method: "POST",
          path: "/y",
          guardClass: "admin-middleware",
          middleware: ["authMiddleware", "tenantContextMiddleware", "requireAdmin"],
          expectedDenial: { status: 403, error: "Admin access required" },
        },
      ]),
    ).toEqual([]);
  });

  it("accepts handler-permission and handler-access handler markers", () => {
    const source = `
router.post("/reveal", authMiddleware, tenantContextMiddleware, async (req, res) => {
  if (!(await hasDlpUnmaskPermission(req.userId, req.params.workspaceId, req.user))) {
    res.status(403).json({ error: "secret_reveal_forbidden" });
    return;
  }
});
router.get("/search", authMiddleware, tenantContextMiddleware, async (req, res) => {
  const ctx = await resolveAccessContext({});
  const role = await resolveChatWorkspaceRole(ctx, req.params.workspaceId);
  const where = await chatAccessWhere(ctx, req.params.workspaceId);
  res.json({ role, where });
});
`;
    const manifest = [
      {
        ...baseEntry,
        method: "POST",
        path: "/reveal",
        guardClass: "handler-permission",
        middleware: ["authMiddleware", "tenantContextMiddleware"],
        handlerMarkers: ["hasDlpUnmaskPermission"],
        expectedDenial: { status: 403, error: "secret_reveal_forbidden" },
      },
      {
        ...baseEntry,
        method: "GET",
        path: "/search",
        guardClass: "handler-access",
        middleware: ["authMiddleware", "tenantContextMiddleware"],
        handlerMarkers: ["resolveAccessContext", "resolveChatWorkspaceRole", "chatAccessWhere"],
        expectedDenial: { status: 404, error: "Workspace not found" },
      },
    ];
    expect(checkSourceRoutes(source, "routes/synthetic.ts", manifest)).toEqual([]);
  });

  it("ignores guard tokens that only appear in comments", () => {
    const source = `router.get("/x", async (req, res) => {
  // authMiddleware
  /* requireAdmin */
  res.json({});
});`;
    const entry = {
      ...baseEntry,
      method: "GET",
      path: "/x",
      guardClass: "admin-middleware",
      middleware: ["authMiddleware", "requireAdmin"],
      expectedDenial: { status: 403, error: "Admin access required" },
    };
    const violations = checkSourceRoutes(source, "routes/synthetic.ts", [entry]).join("\n");
    expect(violations).toContain("authMiddleware");
    expect(violations).toContain("requireAdmin");
  });

  it("applies router.use only when it precedes the route", () => {
    const afterSource = `router.get("/x", async (req, res) => {});\nrouter.use(authMiddleware);`;
    const calls = extractRouteCalls(afterSource);
    const useCalls = extractUseCalls(afterSource);
    const chain = effectiveChain(
      { ...calls[0], chainText: splitChainAndHandler(calls[0].callText).chainText },
      useCalls,
    );
    expect(chain).not.toContain("authMiddleware");
    const entry = { ...baseEntry, method: "GET", path: "/x" };
    expect(checkSourceRoutes(afterSource, "routes/synthetic.ts", [entry]).join("\n")).toContain(
      "authMiddleware",
    );

    const beforeSource = `router.use(authMiddleware);\nrouter.get("/x", async (req, res) => {});`;
    expect(checkSourceRoutes(beforeSource, "routes/synthetic.ts", [entry])).toEqual([]);
  });

  it("preserves duplicate registrations in the baseline multiset", () => {
    const source = `router.get("/dup", authMiddleware, async (req, res) => {});
router.get("/dup", authMiddleware, async (req, res) => {});`;
    const routes = extractRouteCalls(source);
    expect(routes).toHaveLength(2);
    const baseline = baselineKeys("routes/synthetic.ts", routes);
    expect(baseline).toEqual(["GET /dup", "GET /dup"]);
    const pin = computeBaseline("routes/synthetic.ts", routes);
    expect(pin.count).toBe(2);
    expect(pin.sha256).toBe(
      crypto.createHash("sha256").update("GET /dup\nGET /dup").digest("hex"),
    );
  });

  it("detects baseline drift when a route is added or removed", () => {
    const file = "routes/synthetic.ts";
    const baseSource = `router.get("/a", authMiddleware, async (req, res) => {});
router.get("/b", authMiddleware, async (req, res) => {});`;
    const snapshot = { [file]: computeBaseline(file, extractRouteCalls(baseSource)) };

    const addedRoutes = extractRouteCalls(
      `${baseSource}\nrouter.get("/c", authMiddleware, async (req, res) => {});`,
    );
    const addedActual = {
      [file]: { ...computeBaseline(file, addedRoutes), baseline: baselineKeys(file, addedRoutes) },
    };
    const added = compareBaseline(addedActual, snapshot);
    expect(added).toHaveLength(1);
    expect(added[0].actual.count).toBe(3);
    expect(added[0].actual.sha256).not.toBe(snapshot[file].sha256);
    expect(added[0].currentBaseline).toContain("GET /c");

    const removedRoutes = extractRouteCalls(`router.get("/a", authMiddleware, async (req, res) => {});`);
    const removedActual = {
      [file]: { ...computeBaseline(file, removedRoutes), baseline: baselineKeys(file, removedRoutes) },
    };
    const removed = compareBaseline(removedActual, snapshot);
    expect(removed).toHaveLength(1);
    expect(removed[0].actual.count).toBe(1);
    expect(removed[0].actual.sha256).not.toBe(snapshot[file].sha256);
    expect(removed[0].currentBaseline).toEqual(["GET /a"]);
  });
});

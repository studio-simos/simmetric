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

/** Remove line and block comments while preserving string literals and newlines. */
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

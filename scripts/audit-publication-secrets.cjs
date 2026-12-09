#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Publication secret audit (Phase 181 PUB-11) — pre-push gate for the
 * public-release runbook. Scans every TRACKED file for credential-shaped
 * patterns that gitleaks' default rules may miss in this repo's context
 * (embedded RS256 public keys are fine; private keys / minted JWTs /
 * API keys are not). Complements (does not replace) the CI gitleaks job.
 *
 * Usage:
 *   node scripts/audit-publication-secrets.cjs            # audit git ls-files
 *   node scripts/audit-publication-secrets.cjs --staged    # audit `git diff --cached --name-only`
 *
 * Exit 0 = clean · Exit 1 = at least one hit (block the push, fix first).
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

const PATTERNS = [
  { name: "JWT body (eyJ…eyJ…)", re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/ },
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY( BLOCK)?-----/ },
  { name: "OpenAI-style key", re: /sk-[A-Za-z0-9]{20,}/ },
  { name: "Stripe live key", re: /sk_live_[A-Za-z0-9]+/ },
  { name: "GitHub PAT", re: /gh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: "GitLab PAT", re: /glpat-[A-Za-z0-9_-]{20,}/ },
  { name: "AWS access key", re: /AKIA[0-9A-Z]{16}/ },
  { name: "Slack token", re: /xox[baprs]-[A-Za-z0-9-]+/ },
  // The lookbehind keeps `process.env.LICENSE_KEY = X` out of scope: without
  // it the match starts after `process.env.` and the guard below never sees
  // the prefix, so the right-hand identifier is reported as a value. It must
  // NOT be the broader `(?<![.\w])` — that also suppresses a PREFIXED name
  // such as `MY_JWT_SECRET=` or `APP_LICENSE_KEY=`, hiding real secrets. A
  // quoted literal is still caught.
  { name: "generic assignment secret", re: /(?<!process\.env\.)(?:LICENSE_KEY|JWT_SECRET|ENCRYPTION_KEY|API_KEY_HMAC_SECRET|WIDGET_API_KEY|COLLECTOR_SECRET)\s*=\s*(?!change-)(?!.*-in-production\b)(?!ci-test)(?!test-key\b)(?!process\.env\.)[A-Za-z0-9+/=_.-]{20,}/ },
];

// Files whose CONTENT is a known-safe fixture (test keys, docs examples).
// Phase 252 (S-251-01): `.planning/` is deliberately ABSENT — the historical
// planning artifacts are tracked in this repo and were outside every gate. Its
// hits were inspected and redacted (D-13), and the CI step keeps it scanned.
const FILE_ALLOWLIST = [
  "packages/server/.env.test",
  "e2e/globalSetup.ts",
  "e2e/lib/",
  "scripts/smoke-multi-instance.ts",
  "docs/API_KEY_MIGRATION.md",
  "docs/ENCRYPTION_KEY_ROTATION.md",
  ".github/workflows/ci.yml",
  "docs/ENTERPRISE_PLUGIN.md",
  "docs/TESTING.md",
  ".gitleaks.toml",
  "__tests__/",
  "packages/server/src/services/license-public-key.ts",
  // Rust parity/unit fixtures: synthetic PEM blocks, AWS and OpenAI-style
  // strings that exist only to exercise the DLP patterns (same fixtures
  // already scoped in .gitleaks.toml). No real credential is present.
  "packages/wasm-core/fixtures/",
  "packages/wasm-core/src/dlp/tests.rs",
];

// Known-safe literal fixtures (the CI test API key + fake AWS key — both
// documented in .gitleaks.toml and used as test constants).
const VALUE_ALLOWLIST = new Set([
  "sk-c6a7b6662ab64f4c9582bf83e147675b",
  "AKIAABCDEFGHIJKLMNOP",
  // E2E Slack connector fixture (e2e/connectors-slack.spec.ts) — fake token,
  // asserted by the spec itself to never be serialized.
  "xoxb-e2e-fake-token",
  "xoxb-e2e-fake-token-200-05",
  // Frontend unit-test fixtures (packages/frontend/src/test/) — obvious fakes
  // typed into UI fixtures/forms, never real credentials: a display prefix, an
  // Italian "segreta" placeholder and a Slack bot-token placeholder.
  "sk_live_ab",
  "sk_live_segreta",
  "xoxb-placeholder",
  // Rust Tauri session-vault fixture (src-tauri/src/session.rs) — a synthetic
  // three-segment token with header {"alg":"HS256"}, payload {"userId":"a"} and
  // signature "signature", used only to exercise the base64url shape check.
  // Not a real credential.
  "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJhIn0.c2lnbmF0dXJl",
]);

function listFiles() {
  const args = process.argv.includes("--staged")
    ? ["diff", "--cached", "--name-only"]
    : ["ls-files"];
  return execFileSync("git", args, { encoding: "utf-8" })
    .split("\n")
    .filter(Boolean);
}

/** True when a path matches the known-safe fixture allowlist. */
function isAllowlistedFile(file) {
  return FILE_ALLOWLIST.some((a) => file === a || file.startsWith(a) || file.includes(a));
}

/**
 * Scan one file's CONTENT for credential-shaped patterns. Pure: used by the
 * tracked-tree CLI below and by the commit-history replay (per-blob and
 * per-commit-message scan), so the two gates share exactly one rule set.
 *
 * The default skips NUL-containing (binary) content — the CLI reads files as
 * UTF-8 and a binary blob produces noise. The replay passes
 * `{ allowBinary: true }`: it decodes the blob losslessly as latin1 (which
 * preserves the ASCII credential bytes) and must not fail open on a NUL.
 * @param {string} file display/relative path
 * @param {string} content file text
 * @param {{allowBinary?: boolean}} [options]
 * @returns {Array<{file: string, line: number, name: string, value: string}>}
 */
function scanContent(file, content, options = {}) {
  if (isAllowlistedFile(file)) return [];
  if (!options.allowBinary && content.includes("\u0000")) return []; // binary
  const lines = content.split("\n");
  const hits = [];
  for (const { name, re } of PATTERNS) {
    for (let i = 0; i < lines.length; i += 1) {
      const value = lines[i].match(re);
      if (!value) continue;
      if (VALUE_ALLOWLIST.has(value[0])) continue;
      hits.push({ file, line: i + 1, name, value: value[0] });
    }
  }
  return hits;
}

function main() {
  const files = listFiles().filter((f) => !isAllowlistedFile(f));
  const hits = [];
  for (const file of files) {
    let content;
    try {
      content = fs.readFileSync(file, "utf-8");
    } catch {
      continue; // deleted/binary
    }
    hits.push(...scanContent(file, content));
  }
  if (hits.length > 0) {
    console.error(`SECRET AUDIT FAILED — ${hits.length} candidate hit(s):`);
    for (const h of hits) {
      console.error(`  [${h.name}] ${h.file}:${h.line} → ${h.value.slice(0, 12)}…`);
    }
    console.error(
      "\nReview each hit: if it is a real credential, remove it (and rotate it — it may have already leaked)."
    );
    process.exit(1);
  }
  console.log(`Secret audit PASSED — ${files.length} tracked files scanned, 0 credential-shaped hits.`);
}

if (require.main === module) main();

module.exports = { PATTERNS, FILE_ALLOWLIST, VALUE_ALLOWLIST, isAllowlistedFile, scanContent };

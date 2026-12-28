#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-doc-facts.cjs
 *
 * Deterministic gate for the doc claims that restate a constant. The
 * 2026-10-25 sweep verified 4,543 claims by hand and found 214 false; the
 * recurring class was an enumeration that silently fell behind the code:
 *
 *   - "15 menu sections" while the docs listed 13 (`skills`/`plugins` missing);
 *   - a vector-DB list missing `milvus`;
 *   - the community-suite test-count cap restated in four docs, stale twice.
 *
 * These are cheap to check mechanically. The source of truth is always the
 * code or CI config, never another document:
 *
 *   1. `MENU_SECTIONS` / `PERMISSION_NAMES` in
 *      packages/shared/src/constants/permissions.ts ↔ every "N menu sections"
 *      / "N permissions" claim in the public docs;
 *   2. every menu section name appears (backticked) in docs/ADMIN.md;
 *   3. `VECTOR_DB_PROVIDERS` in packages/shared/src/schemas/env.schema.ts ↔
 *      docs/USAGE.md;
 *   4. the test-count cap in .github/workflows/ci.yml ↔ any doc that
 *      restates it;
 *   5. `engines.node` in package.json ↔ every "Node N" / "Node.js >= N" /
 *      `engines.node >= N` claim in the docs;
 *   6. `packageManager` in package.json ↔ every "pnpm x.y.z" claim;
 *   7. the exact MCP pins in packages/server/package.json directly or through
 *      its `catalog:` entries in pnpm-workspace.yaml ↔ the claims in the
 *      server README and the codebase maps (phase 254, D-12).
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/check-doc-facts.cjs
 * Exit 0 = every checked claim matches the code · Exit 1 = drift.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

const PERMISSIONS_FILE = 'packages/shared/src/constants/permissions.ts';
const ENV_SCHEMA_FILE = 'packages/shared/src/schemas/env.schema.ts';
const CI_FILE = '.github/workflows/ci.yml';

const CLAIM_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'CLAUDE.md',
  'docs/ADMIN.md',
  'docs/DEVELOPMENT.md',
  'docs/TESTING.md',
  'docs/USAGE.md',
  'packages/server/README.md',
];

const MENU_NAMES_DOC = 'docs/ADMIN.md';
const VECTOR_NAMES_DOC = 'docs/USAGE.md';
const CAP_DOCS = ['CLAUDE.md', 'CONTRIBUTING.md', 'docs/TESTING.md', 'docs/DEVELOPMENT.md'];

// Stable version facts (phase 254, D-12). The source is always a manifest,
// never another doc. Each list is closed; a path that does not exist is
// skipped (the public CI has no `.planning/`), and history-bearing docs
// (CHANGELOG.md, .planning/phases/**) are deliberately absent.
const NODE_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'AGENTS.md',
  'docs/GETTING_STARTED.md',
  'docs/DEVELOPMENT.md',
  'docs/ARCHITECTURE.md',
  'docs/TESTING.md',
  'docs/ENCRYPTION_KEY_ROTATION.md',
  'packages/server/README.md',
  'packages/collector/README.md',
  'packages/frontend/README.md',
  'packages/wasm-core-node/README.md',
  '.planning/codebase/STACK.md',
  '.planning/codebase/CONCERNS.md',
];

const PNPM_DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'AGENTS.md',
  'docs/DEVELOPMENT.md',
  'docs/ARCHITECTURE.md',
  'packages/server/README.md',
  'packages/frontend/README.md',
  'packages/collector/README.md',
  '.planning/codebase/STACK.md',
];

const MCP_DOCS = [
  'packages/server/README.md',
  '.planning/codebase/CONCERNS.md',
  '.planning/codebase/STACK.md',
];

const MCP_PACKAGES = ['client', 'node', 'server'];

const ARRAY_STOP_RE = /^\s*\]\s*(?:as const)?;?\s*$/;

/**
 * Extract a top-level `export const NAME = [...]` string array from a TS file.
 * Line-based on purpose: the repo is ESM and these scripts must not depend on
 * a TypeScript build. Returns null when the declaration is absent.
 */
function extractStringArray(source, name) {
  const lines = source.split('\n');
  const startRe = new RegExp(`^\\s*export const ${name}\\s*=\\s*\\[`);
  const start = lines.findIndex((line) => startRe.test(line));
  if (start === -1) return null;
  const values = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (ARRAY_STOP_RE.test(line)) break;
    const entry = line.match(/^\s*"([^"]+)",?\s*(?:\/\/.*)?$/);
    if (entry) values.push(entry[1]);
  }
  return values;
}

/** The cap applied by the test-count guard in ci.yml (`-gt <cap>`). */
function extractTestCap(ciSource) {
  const match = ciSource.match(/-gt\s+"?(\d+)"?/);
  return match ? Number(match[1]) : null;
}

function read(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

/** Read a closed doc list, silently dropping paths that do not exist. */
function readDocMap(docs) {
  const docMap = {};
  for (const doc of docs) {
    if (fs.existsSync(path.join(REPO_ROOT, doc))) docMap[doc] = read(doc);
  }
  return docMap;
}

/**
 * The engine range from package.json `engines.node`, or null when the field is
 * absent or carries no major digits. Null is a failure upstream, never a pass:
 * a fact that cannot read its source must not go green.
 */
function extractNodeEngine(pkgSource) {
  try {
    const pkg = JSON.parse(pkgSource);
    const engine = pkg && pkg.engines && pkg.engines.node;
    if (typeof engine !== 'string') return null;
    const major = engine.match(/(\d+)/);
    return major ? { raw: engine, major: Number(major[1]) } : null;
  } catch {
    return null;
  }
}

/**
 * Compare every Node engine claim in the closed list against package.json.
 *
 * The left token boundary is load-bearing: without it, `@modelcontextprotocol/
 * node`, `/node` and `@zilliz/milvus2-sdk-node` capture their own versions and
 * turn the gate red on its own corrected tree. The separator class admits a
 * table pipe, a backtick and the `**` bold markers but never a newline, so a
 * token at the end of a line cannot borrow a number from the next one.
 * `engines.node` is an explicit alternative because it is the only `.node`
 * form that is an engine claim; a package name or a file path never is.
 */
function checkNodeFact(pkgSource, docMap) {
  const failures = [];
  const engine = extractNodeEngine(pkgSource);
  if (!engine) {
    failures.push('package.json: could not extract engines.node (expected a range such as >=26.0.0)');
    return failures;
  }
  for (const [doc, text] of Object.entries(docMap)) {
    const claimRe =
      /(?:(?<![A-Za-z0-9@/_.-])[Nn]ode(?:\.js)?|engines\.node)[ \t|\x60*]*(?:>=|≥)?[ \t|\x60*]*(\d+)/g;
    let match;
    while ((match = claimRe.exec(text)) !== null) {
      const claimed = Number(match[1]);
      if (claimed !== engine.major) {
        const line = text.slice(0, match.index).split('\n').length;
        failures.push(`${doc}:${line}: claims Node >= ${claimed}, package.json engines.node is ${engine.raw}`);
      }
    }
  }
  return failures;
}

/**
 * The pnpm version from package.json `packageManager` (`pnpm@12.23.0` →
 * `12.23.0`), or null when the field is absent or not a pnpm pin.
 */
function extractPnpmVersion(pkgSource) {
  try {
    const pkg = JSON.parse(pkgSource);
    const manager = pkg && pkg.packageManager;
    if (typeof manager !== 'string') return null;
    const match = manager.match(/^pnpm@(\d+\.\d+\.\d+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Compare every pnpm version claim in the closed list against package.json.
 * The same left boundary as the Node fact keeps the shields.io badge
 * (`pnpm-12.23.0`) and the `corepack prepare pnpm@12.23.0` command outside the
 * match: a hyphen or `@` follows the token, and neither is a prose claim.
 */
function checkPnpmFact(pkgSource, docMap) {
  const failures = [];
  const version = extractPnpmVersion(pkgSource);
  if (!version) {
    failures.push('package.json: could not extract packageManager (expected pnpm@x.y.z)');
    return failures;
  }
  for (const [doc, text] of Object.entries(docMap)) {
    const claimRe = /(?<![A-Za-z0-9@/_.-])pnpm[ \t|\x60*]*(\d+\.\d+\.\d+)/g;
    let match;
    while ((match = claimRe.exec(text)) !== null) {
      if (match[1] !== version) {
        const line = text.slice(0, match.index).split('\n').length;
        failures.push(`${doc}:${line}: claims pnpm ${match[1]}, package.json packageManager is pnpm@${version}`);
      }
    }
  }
  return failures;
}

/**
 * Parse the top-level `catalog:` block in pnpm-workspace.yaml.
 *
 * Line-based on purpose (zero dependencies): two-space-indented `name: range`
 * lines until the next non-indented top-level key. Blank and `#` comment lines
 * are skipped; optional matching single/double quotes are stripped from keys
 * and values. Returns a name -> range object (empty when the block is absent).
 */
function extractCatalogRanges(yamlSource) {
  const lines = yamlSource.split('\n');
  const start = lines.findIndex((line) => /^catalog:\s*$/.test(line));
  if (start === -1) return {};
  const catalog = {};
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^\S/.test(line)) break;
    const match = line.match(/^\s+("[^"]+"|'[^']+'|[^:]+?)\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    const unquote = (token) => {
      if (
        (token.startsWith('"') && token.endsWith('"')) ||
        (token.startsWith("'") && token.endsWith("'"))
      ) {
        return token.slice(1, -1);
      }
      return token;
    };
    const key = unquote(match[1]);
    const value = unquote(match[2]);
    if (key && value) catalog[key] = value;
  }
  return catalog;
}

const MCP_EXACT_PIN_RE = /^\d+\.\d+\.\d+$/;

/**
 * Exact MCP pins from packages/server/package.json dependencies, or null.
 *
 * A literal exact `X.Y.Z` pin is accepted as-is. A `catalog:` specifier is
 * resolved through the parsed default catalog (pnpm-workspace.yaml). A named
 * catalog specifier, a missing catalog entry or a non-exact catalog value is
 * unextractable and returns null — never a silent pass.
 */
function extractMcpPins(serverPkgSource, catalog) {
  try {
    const pkg = JSON.parse(serverPkgSource);
    const deps = (pkg && pkg.dependencies) || {};
    const pins = {};
    for (const name of MCP_PACKAGES) {
      const key = '@modelcontextprotocol/' + name;
      let value = deps[key];
      if (typeof value !== 'string') return null;
      if (value === 'catalog:') {
        if (
          !catalog ||
          typeof catalog !== 'object' ||
          !Object.prototype.hasOwnProperty.call(catalog, key)
        ) {
          return null;
        }
        value = catalog[key];
      } else if (value.startsWith('catalog:')) {
        // Named catalog specifiers (`catalog:<name>`) are outside the gate.
        return null;
      }
      if (typeof value !== 'string' || !MCP_EXACT_PIN_RE.test(value)) return null;
      pins[name] = value;
    }
    return pins;
  } catch {
    return null;
  }
}

/**
 * Compare the exact MCP pins claimed by the closed docs against the server
 * manifest. Accepted shapes are all line-scoped:
 *
 *   (a) the full name and its version inside one backticked segment —
 *       `@modelcontextprotocol/client 2.4.0`;
 *   (b) the full name, or its last path segment, followed by a parenthesized
 *       version — `@modelcontextprotocol/client` (2.4.0) / `node` (2.1.2);
 *   (c) the full name, or a slash-prefixed last segment, followed by a bare
 *       version — `@modelcontextprotocol/client` 2.4.0, `/node` 2.1.2.
 *
 * The `node`/`server` shorthand is resolved only on a line that also names the
 * client pin, so a bare `Node.js >= 26`, `node_modules` or a file path is never
 * read as a claim. A line that names a package in one of those shapes but
 * carries no parseable version is a failure, not a missing pin.
 */
function checkMcpPins(serverPkgSource, docMap, catalog) {
  const failures = [];
  const pins = extractMcpPins(serverPkgSource, catalog);
  if (!pins) {
    failures.push(
      'packages/server/package.json: could not extract the exact @modelcontextprotocol/{client,node,server} pins'
    );
    return failures;
  }
  for (const [doc, text] of Object.entries(docMap)) {
    text.split('\n').forEach((lineText, index) => {
      const line = index + 1;
      const namesClient = /@modelcontextprotocol\/client(?![A-Za-z0-9-])/.test(lineText);
      for (const name of MCP_PACKAGES) {
        const claims = [];
        const fullRe = new RegExp(
          String.raw`@modelcontextprotocol/${name}(?![A-Za-z0-9-])\x60?\s*(?:\(\s*)?(\d+\.\d+\.\d+)`,
          'g'
        );
        let match;
        while ((match = fullRe.exec(lineText)) !== null) claims.push(match[1]);
        if (name !== 'client' && namesClient) {
          const shortRe = new RegExp(String.raw`\x60\/?${name}\x60\s*(?:\(\s*)?(\d+\.\d+\.\d+)`, 'g');
          while ((match = shortRe.exec(lineText)) !== null) claims.push(match[1]);
        }
        if (claims.length === 0) {
          const namedFull = lineText.includes('@modelcontextprotocol/' + name);
          const namedShort =
            name !== 'client' &&
            namesClient &&
            (lineText.includes('\x60' + name + '\x60') || lineText.includes('\x60/' + name + '\x60'));
          if (namedFull || namedShort) {
            failures.push(`${doc}:${line}: names the ${name} MCP pin but no version parses`);
          }
          continue;
        }
        for (const claimed of claims) {
          if (claimed !== pins[name]) {
            failures.push(
              `${doc}:${line}: claims ${name} pin ${claimed}, packages/server/package.json pins ${pins[name]}`
            );
          }
        }
      }
    });
  }
  return failures;
}

function checkClaims(docMap, values) {
  const failures = [];
  for (const [doc, text] of Object.entries(docMap)) {
    let match;
    const claimRe = /(\d+)\s+(menu sections?|permissions?)/gi;
    while ((match = claimRe.exec(text)) !== null) {
      const claimed = Number(match[1]);
      const kind = match[2].toLowerCase().startsWith('menu') ? 'menu sections' : 'permissions';
      const actual = kind === 'menu sections' ? values.menuSections.length : values.permissionNames.length;
      if (claimed !== actual) {
        const line = text.slice(0, match.index).split('\n').length;
        failures.push(`${doc}:${line}: claims ${claimed} ${kind}, code has ${actual}`);
      }
    }
  }
  return failures;
}

function main() {
  const values = {
    menuSections: extractStringArray(read(PERMISSIONS_FILE), 'MENU_SECTIONS'),
    permissionNames: extractStringArray(read(PERMISSIONS_FILE), 'PERMISSION_NAMES'),
    vectorDbProviders: extractStringArray(read(ENV_SCHEMA_FILE), 'VECTOR_DB_PROVIDERS'),
  };
  const failures = [];

  for (const [key, list] of Object.entries(values)) {
    if (!list || list.length === 0) failures.push(`${key}: could not extract the source array (format changed?)`);
  }

  // 1. count claims across the public docs
  const docMap = {};
  for (const doc of CLAIM_DOCS) {
    if (fs.existsSync(path.join(REPO_ROOT, doc))) docMap[doc] = read(doc);
  }
  if (values.menuSections && values.permissionNames) failures.push(...checkClaims(docMap, values));

  // 2. every menu section name is listed where roles are documented
  if (values.menuSections && docMap[MENU_NAMES_DOC]) {
    for (const name of values.menuSections) {
      if (!docMap[MENU_NAMES_DOC].includes('`' + name + '`')) {
        failures.push(`${MENU_NAMES_DOC}: menu section \`${name}\` is not listed (source: ${PERMISSIONS_FILE})`);
      }
    }
  }

  // 3. every vector-DB provider appears in the configuration guide
  if (values.vectorDbProviders && fs.existsSync(path.join(REPO_ROOT, VECTOR_NAMES_DOC))) {
    const usage = read(VECTOR_NAMES_DOC).toLowerCase();
    for (const provider of values.vectorDbProviders) {
      if (!usage.includes(provider.toLowerCase())) {
        failures.push(`${VECTOR_NAMES_DOC}: vector-DB provider "${provider}" is not listed (source: ${ENV_SCHEMA_FILE})`);
      }
    }
  }

  // 4. any doc that restates the suite cap must match ci.yml
  const cap = extractTestCap(read(CI_FILE));
  if (cap === null) {
    failures.push(`${CI_FILE}: could not extract the test-count cap (-gt <n>)`);
  } else {
    for (const doc of CAP_DOCS) {
      if (!fs.existsSync(path.join(REPO_ROOT, doc))) continue;
      const text = read(doc);
      // Only the current threshold shapes count: "cap 7636", "cap (7636)",
      // "≤ 7636", "capped at 7636". Historical prose ("the 7006 baseline
      // tripped") is deliberately out of scope — history lives in ci.yml.
      // Phase 252: the cap crossed into five digits; `\d{4,}` keeps the
      // restatement check alive instead of silently matching nothing.
      const patterns = [/\bcap\b\s*\(?\**(\d{4,})\b/gi, /≤\s*(\d{4,})\b/g, /capped at\s*\**(\d{4,})\b/gi];
      for (const re of patterns) {
        let match;
        while ((match = re.exec(text)) !== null) {
          const claimed = Number(match[1]);
          if (claimed !== cap) {
            const line = text.slice(0, match.index).split('\n').length;
            failures.push(`${doc}:${line}: restates cap ${claimed}, ${CI_FILE} enforces ${cap}`);
          }
        }
      }
    }
  }

  // 5. stable version facts (phase 254, D-12): each extracts from a manifest
  //    and compares across its own closed doc list, skipping an absent doc.
  const rootPkgSource = read('package.json');
  failures.push(...checkNodeFact(rootPkgSource, readDocMap(NODE_DOCS)));
  failures.push(...checkPnpmFact(rootPkgSource, readDocMap(PNPM_DOCS)));
  const catalog = extractCatalogRanges(read('pnpm-workspace.yaml'));
  failures.push(...checkMcpPins(read('packages/server/package.json'), readDocMap(MCP_DOCS), catalog));

  if (failures.length) {
    console.error(`✗ doc-facts gate — ${failures.length} drifted claim(s):`);
    for (const failure of failures) console.error(`  ${failure}`);
    console.error('\nFix the doc (or the code); the source of truth is named in each line.');
    process.exit(1);
  }
  console.log(
    `✓ doc-facts gate: ${values.menuSections.length} menu sections, ${values.permissionNames.length} permissions, ` +
      `${values.vectorDbProviders.length} vector-DB providers, cap ${cap} — all claims match`
  );
  console.log('✓ doc-facts gate: version facts (packageManager, engines.node, MCP pins) — all claims match');
}

if (require.main === module) main();

module.exports = {
  extractStringArray,
  extractTestCap,
  checkClaims,
  extractNodeEngine,
  checkNodeFact,
  extractPnpmVersion,
  checkPnpmFact,
  extractCatalogRanges,
  extractMcpPins,
  checkMcpPins,
  readDocMap,
  NODE_DOCS,
  PNPM_DOCS,
  MCP_DOCS,
};

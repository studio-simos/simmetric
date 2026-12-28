#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-doc-facts.cjs.
 *
 * (a) the real repo is green;
 * (b) array extraction stops at `] as const;` and ignores comment quotes;
 * (c) a claim that disagrees with the source count is detected;
 * (d) the ci.yml cap is read from `-gt <n>`;
 * (e) matching claims do not fail;
 * (f) the Node fact passes at the engine major and fails on a divergent one;
 * (g) the GETTING_STARTED table cell and the bold `**Node.js**` form are read,
 *     and both fail when they state a divergent major;
 * (h) dependency and file names ending in `node` yield no Node claim;
 * (i) the pnpm fact reads the plain and bold forms, not the badge or corepack;
 * (j) the MCP fact passes on the current trio and fails on a divergent pin;
 * (k) an absent doc in a closed list is skipped;
 * (l) history-bearing docs are outside every closed list;
 * (m) an unextractable source is a failure, never a silent pass;
 * (n) the CONCERNS.md `/node`/`/server` shorthand is read as a pin;
 * (o) `catalog:` MCP pins resolve through the default catalog and a missing or
 *     non-exact catalog entry (or named catalog) fails, never passes silently.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const gate = path.join(__dirname, 'check-doc-facts.cjs');
const {
  extractStringArray,
  extractTestCap,
  checkClaims,
  checkNodeFact,
  checkPnpmFact,
  extractCatalogRanges,
  extractMcpPins,
  checkMcpPins,
  readDocMap,
  NODE_DOCS,
  PNPM_DOCS,
  MCP_DOCS,
} = require(gate);

const REPO_ROOT = path.dirname(__dirname);
const ROOT_PKG = fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8');
const SERVER_PKG = fs.readFileSync(path.join(REPO_ROOT, 'packages/server/package.json'), 'utf8');
const WORKSPACE_YAML = fs.readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8');
const CATALOG = extractCatalogRanges(WORKSPACE_YAML);

// (a) real-repo run
const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
assert.match(stdout, /doc-facts gate: \d+ menu sections, \d+ permissions, \d+ vector-DB providers, cap \d+ — all claims match/);
console.log('PASS (a) real-repo doc facts are consistent: ' + stdout.trim());

// (b) extraction semantics
const fixture = `
export const DEMO = [
  // "commentQuote" is not an entry
  "alpha",
  "beta", // trailing comment
] as const;

export const AFTER = ["should-not-leak"];
`;
assert.deepStrictEqual(extractStringArray(fixture, 'DEMO'), ['alpha', 'beta']);
assert.deepStrictEqual(extractStringArray(fixture, 'MISSING'), null);
console.log('PASS (b) array extraction stops at the terminator');

// (c) drifting claim detected
const failures = checkClaims(
  { 'docs/X.md': 'line one\nit has 13 menu sections and 46 permissions\n' },
  { menuSections: new Array(15), permissionNames: new Array(46) }
);
assert(failures.some((f) => /claims 13 menu sections, code has 15/.test(f)), failures.join('\n'));
console.log('PASS (c) count drift detected');

// (d) cap reader
assert.strictEqual(extractTestCap('if [ "$COUNT" -gt 7636 ]; then'), 7636);
assert.strictEqual(extractTestCap('if [ "$COUNT" -gt "$CAP" ]; then'), null);
console.log('PASS (d) ci.yml cap extracted');

// (e) matching claims pass
const ok = checkClaims(
  { 'docs/X.md': 'it has 15 menu sections and 46 permissions\n' },
  { menuSections: new Array(15), permissionNames: new Array(46) }
);
assert.deepStrictEqual(ok, []);
console.log('PASS (e) matching claims pass');

// (f) Node fact: matching major passes, a divergent major fails naming doc:line
assert.deepStrictEqual(checkNodeFact(ROOT_PKG, { 'docs/X.md': 'Node 26' }), []);
const nodeDrift = checkNodeFact(ROOT_PKG, { 'docs/X.md': 'line one\nNode.js >= 24' });
assert(nodeDrift.some((f) => /^docs\/X\.md:2: claims Node >= 24/.test(f)), nodeDrift.join('\n'));
console.log('PASS (f) Node fact passes and fails on the real major');

// (g) the table cell (pipe + backticked engine value) and the bold form
const tableDrift = checkNodeFact(ROOT_PKG, { 'docs/X.md': '| Node.js | `>= 24.0.0` | Yes |' });
assert(tableDrift.some((f) => /claims Node >= 24/.test(f)), tableDrift.join('\n'));
assert.deepStrictEqual(checkNodeFact(ROOT_PKG, { 'docs/X.md': '- **Node.js** `>= 26.0.0`' }), []);
const boldDrift = checkNodeFact(ROOT_PKG, { 'docs/X.md': '- **Node.js** `>= 22.0.0`' });
assert(boldDrift.some((f) => /claims Node >= 22/.test(f)), boldDrift.join('\n'));
console.log('PASS (g) table-cell and bold **Node.js** forms are read');

// (h) dependency/file names that end in `node` never become a Node claim
const nodeNegatives = [
  '- `@modelcontextprotocol/node` 2.1.2',
  '- `@modelcontextprotocol/client` 2.4.0, `/node` 2.1.2',
  '- `@zilliz/milvus2-sdk-node` 3.x',
  '| `@zilliz/milvus2-sdk-node` | 3.x |',
  '`node_modules` is 2.7 GB',
  'released in 2026',
].join('\n');
assert.deepStrictEqual(checkNodeFact(ROOT_PKG, { 'docs/X.md': nodeNegatives }), []);
console.log('PASS (h) dependency and file names ending in node yield no claim');

// (i) pnpm fact: plain and bold prose forms pass; badge and corepack are not claims.
// The matching fixtures derive the version from the same packageManager field the
// gate reads, so a pnpm bump cannot leave this self-test stale.
const pnpmVersion = String(JSON.parse(ROOT_PKG).packageManager || '').replace(/^pnpm@/, '');
assert.ok(
  /^\d+\.\d+\.\d+$/.test(pnpmVersion),
  'package.json must pin packageManager to pnpm@x.y.z for this fixture'
);
assert.deepStrictEqual(
  checkPnpmFact(ROOT_PKG, { 'docs/X.md': `pnpm ${pnpmVersion} and **pnpm** \`${pnpmVersion}\`` }),
  []
);
const pnpmDrift = checkPnpmFact(ROOT_PKG, { 'docs/X.md': 'pnpm 12.18.0' });
assert(pnpmDrift.some((f) => /claims pnpm 12\.18\.0/.test(f)), pnpmDrift.join('\n'));
assert.deepStrictEqual(
  checkPnpmFact(ROOT_PKG, {
    'docs/X.md': `[![pnpm](https://img.shields.io/badge/pnpm-${pnpmVersion}-orange)]\ncorepack prepare pnpm@${pnpmVersion} --activate`,
  }),
  []
);
console.log('PASS (i) pnpm fact reads prose forms and skips badge/corepack');

// (j) MCP fact: current trio passes; one altered pin fails.
// The matching fixtures derive the pins through the same catalog the gate reads,
// so an MCP bump cannot leave this self-test stale (same contract as (i)).
const resolvedPins = extractMcpPins(SERVER_PKG, CATALOG);
assert.ok(
  resolvedPins,
  'could not resolve the @modelcontextprotocol/{client,node,server} pins (literal or catalog:)'
);
const { client: mcpClient, node: mcpNode, server: mcpServer } = resolvedPins;
for (const [name, pin] of [
  ['client', mcpClient],
  ['node', mcpNode],
  ['server', mcpServer],
]) {
  assert.ok(
    /^\d+\.\d+\.\d+$/.test(pin),
    `packages/server/package.json must pin @modelcontextprotocol/${name} exactly for this fixture`
  );
}
assert.deepStrictEqual(
  checkMcpPins(
    SERVER_PKG,
    {
      'docs/X.md': `- \`@modelcontextprotocol/client\` (${mcpClient}) / \`node\` (${mcpNode}) / \`server\` (${mcpServer})`,
    },
    CATALOG
  ),
  []
);
const mcpServerDrift = mcpServer.split('.').slice(0, 2).concat('999').join('.');
const mcpDrift = checkMcpPins(
  SERVER_PKG,
  {
    'docs/X.md': `- \`@modelcontextprotocol/client\` ${mcpClient}, \`/node\` ${mcpNode} and \`/server\` ${mcpServerDrift}`,
  },
  CATALOG
);
assert(
  mcpDrift.some((f) => f.includes(`claims server pin ${mcpServerDrift}`)),
  mcpDrift.join('\n')
);
console.log('PASS (j) MCP trio passes and a divergent pin fails');

// (k) an absent doc in a closed list is skipped, never a read error
const scanned = readDocMap(['docs/DOES_NOT_EXIST.md', 'README.md']);
assert(!('docs/DOES_NOT_EXIST.md' in scanned), JSON.stringify(Object.keys(scanned)));
assert.strictEqual(typeof scanned['README.md'], 'string');
console.log('PASS (k) an absent doc in a closed list is skipped');

// (l) history-bearing docs are outside every closed list (their facts are history)
const closedLists = [...NODE_DOCS, ...PNPM_DOCS, ...MCP_DOCS];
assert(
  !closedLists.some((doc) => doc === 'CHANGELOG.md' || doc.startsWith('.planning/phases/')),
  closedLists.join('\n')
);
const nodeScan = readDocMap(NODE_DOCS);
assert(!('CHANGELOG.md' in nodeScan));
assert.deepStrictEqual(Object.keys(nodeScan).filter((doc) => doc.startsWith('.planning/phases/')), []);
console.log('PASS (l) history docs (CHANGELOG, .planning/phases) are not scanned');

// (m) an unextractable source is a failure, not a silent pass
assert(checkNodeFact('{}', {}).some((f) => /could not extract engines\.node/.test(f)));
assert(checkPnpmFact('{"packageManager":"yarn@1.0.0"}', {}).some((f) => /could not extract packageManager/.test(f)));
assert(
  checkMcpPins('{"dependencies":{"@modelcontextprotocol/client":"2.4.0"}}', {}, CATALOG).some((f) =>
    /could not extract .*MCP|@modelcontextprotocol\/\{client,node,server\}/.test(f)
  ),
  'a partial MCP manifest must fail'
);
console.log('PASS (m) an unextractable source fails instead of passing');

// (n) CONCERNS.md:299 shape — the /node//server shorthand is a pin, not "missing"
const concernsLine = `- Risk: \`@modelcontextprotocol/client\` ${mcpClient}, \`/node\` ${mcpNode} and \`/server\` ${mcpServer} are exact pins`;
assert.deepStrictEqual(checkMcpPins(SERVER_PKG, { 'docs/X.md': concernsLine }, CATALOG), []);
const mcpNodeDrift = mcpNode.split('.').slice(0, 2).concat('999').join('.');
const shorthandDrift = checkMcpPins(SERVER_PKG, { 'docs/X.md': concernsLine.replace(mcpNode, mcpNodeDrift) }, CATALOG);
assert(shorthandDrift.some((f) => f.includes(`claims node pin ${mcpNodeDrift}`)), shorthandDrift.join('\n'));
assert.deepStrictEqual(
  checkMcpPins(SERVER_PKG, { 'docs/X.md': `- \`/node\` ${mcpNode} and \`/server\` ${mcpServer}` }, CATALOG),
  []
);
const namedNoVersion = checkMcpPins(
  SERVER_PKG,
  {
    'docs/X.md': `- \`@modelcontextprotocol/client\` ${mcpClient}, \`/node\` and \`/server\``,
  },
  CATALOG
);
assert(
  namedNoVersion.some((f) => /names the node MCP pin but no version parses/.test(f)),
  namedNoVersion.join('\n')
);
console.log('PASS (n) the /node//server shorthand is read as a pin');

// (o) catalog: pins resolve through the default catalog; missing/non-exact
// entries and named catalog specifiers fail; literal exact pins still pass.
const fixtureYaml = [
  'catalog:',
  '  # comment lines are skipped',
  '',
  '  "@modelcontextprotocol/client": 2.6.0',
  '  "@modelcontextprotocol/node": \'2.1.3\'',
  '  "@modelcontextprotocol/server": 2.6.0',
  'overrides:',
  '  zod: 4.6.7',
].join('\n');
const fixtureCatalog = extractCatalogRanges(fixtureYaml);
assert.deepStrictEqual(fixtureCatalog, {
  '@modelcontextprotocol/client': '2.6.0',
  '@modelcontextprotocol/node': '2.1.3',
  '@modelcontextprotocol/server': '2.6.0',
});
const catalogServerPkg = JSON.stringify({
  dependencies: {
    '@modelcontextprotocol/client': 'catalog:',
    '@modelcontextprotocol/node': 'catalog:',
    '@modelcontextprotocol/server': 'catalog:',
  },
});
assert.deepStrictEqual(extractMcpPins(catalogServerPkg, fixtureCatalog), {
  client: '2.6.0',
  node: '2.1.3',
  server: '2.6.0',
});
assert.deepStrictEqual(
  checkMcpPins(
    catalogServerPkg,
    {
      'docs/X.md': '- `@modelcontextprotocol/client` (2.6.0) / `node` (2.1.3) / `server` (2.6.0)',
    },
    fixtureCatalog
  ),
  []
);
const missingCatalog = { '@modelcontextprotocol/client': '2.6.0', '@modelcontextprotocol/server': '2.6.0' };
assert.strictEqual(extractMcpPins(catalogServerPkg, missingCatalog), null);
assert(
  checkMcpPins(catalogServerPkg, {}, missingCatalog).some((f) =>
    /could not extract .*MCP|@modelcontextprotocol\/\{client,node,server\}/.test(f)
  ),
  'a missing catalog entry must fail'
);
assert.strictEqual(
  extractMcpPins(catalogServerPkg, {
    ...fixtureCatalog,
    '@modelcontextprotocol/node': '^2.1.3',
  }),
  null
);
const namedCatalogPkg = JSON.stringify({
  dependencies: {
    '@modelcontextprotocol/client': 'catalog:',
    '@modelcontextprotocol/node': 'catalog:custom',
    '@modelcontextprotocol/server': 'catalog:',
  },
});
assert.strictEqual(extractMcpPins(namedCatalogPkg, fixtureCatalog), null);
const literalPkg = JSON.stringify({
  dependencies: {
    '@modelcontextprotocol/client': '2.6.0',
    '@modelcontextprotocol/node': '2.1.3',
    '@modelcontextprotocol/server': '2.6.0',
  },
});
assert.deepStrictEqual(extractMcpPins(literalPkg), {
  client: '2.6.0',
  node: '2.1.3',
  server: '2.6.0',
});
assert.deepStrictEqual(
  checkMcpPins(literalPkg, {
    'docs/X.md': '- `@modelcontextprotocol/client` (2.6.0) / `node` (2.1.3) / `server` (2.6.0)',
  }),
  []
);
console.log('PASS (o) catalog: MCP pins resolve through the default catalog and unresolvable pins fail');

console.log('\ncheck-doc-facts self-test: OK');

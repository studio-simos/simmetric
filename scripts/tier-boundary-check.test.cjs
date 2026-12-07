#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for the tier boundary gate (quick 261026-1ib) — idiom of
 * scripts/repo-boundary-check.test.cjs.
 *
 * Asserts, with exit codes 0/1:
 *   (a) the gate exits 0 on the REAL repo and prints the green summary;
 *   (b) a synthetic `@simmetric-chat/web-studio` occurrence → tier webstudio;
 *   (c) a synthetic `saas_pricing_markup` occurrence → tier saas;
 *   (d) a synthetic `EnterprisePlugin` occurrence → tier enterprise;
 *   (e) allowlist semantics: the same content in an allowlisted path is NOT
 *       reported;
 *   (f) a tier-named path with an EMPTY body is still reported;
 *   (g) structural skips (.planning/, packages/shared/dist/, __tests__/,
 *       *.test.*, the gate and its self-test);
 *   (h) a stale allowlist entry (path absent from the scanned list) is
 *       detected — drift in the other direction;
 *   (i) invariant inventories intact — including the ONE prefix zone and the
 *       exact-file (non-glob) shape of every allowlist key;
 *   (j) manifest contract: a coherent manifest passes, and each drift mode
 *       (untracked file, non-allowlisted file, misaligned moveId, absent
 *       token, path traversal, unreferenced pending-move entry, unknown tier,
 *       surface/allowlist tier disagreement) fails.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gate = path.join(__dirname, 'tier-boundary-check.cjs');
const {
  scanFiles,
  findStaleEntries,
  verifyManifest,
  TIER_PATTERNS,
  TIER_PATH_PATTERNS,
  ALLOWLIST,
  ALLOWLIST_PREFIXES,
  SKIP_PREFIXES,
} = require(gate);

// ── (a) real-repo gate run: exit 0 ──────────────────────────────────────────
let stdout;
try {
  stdout = execFileSync('node', [gate], { encoding: 'utf8' });
} catch (e) {
  console.error('✗ gate on the real repo exited non-zero:\n' + (e.stdout || '') + (e.stderr || ''));
  process.exit(1);
}
assert.match(
  stdout,
  /✓ tier boundary gate: \d+ tracked files scanned, 0 tier violations outside the allowlist/,
  'real run must print the green summary with 0 violations'
);
console.log('PASS (a) real-repo gate run exits 0: ' + stdout.trim().split('\n')[0]);

// ── tmp fixtures for the pure scanner ───────────────────────────────────────
const ROGUE_WEB = 'src/new/rogueModule.ts';
const ROGUE_SAAS = 'src/new/roguePricing.ts';
const ROGUE_EE = 'src/new/roguePlugin.ts';
const PATH_SIG = 'packages/server/src/services/saasNewService.ts';
const ALLOWED_REL = 'packages/shared/src/constants/license.ts'; // REAL allowlist entry
const PLANNED_REL = '.planning/quick/tier/doc.md';
const DIST_REL = 'packages/shared/dist/index.js';
const TESTS_DIR_REL = 'packages/server/src/__tests__/thing.ts';
const TEST_FILE_REL = 'packages/server/src/services/thing.test.ts';
const GATE_SELF_REL = 'scripts/tier-boundary-check.cjs';
const WP_REL = 'wordpress-plugin/includes/class-rogue.php'; // Phase 261 GPL plugin — structurally skipped
const WP_PATH_REL = 'wordpress-plugin/enterprise/saas-rogue.php'; // tier-named path must still be skipped

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tier-boundary-selftest-'));
function write(rel, body) {
  const abs = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

write(ROGUE_WEB, 'const pkg = "@simmetric-chat/web-studio"\n');
write(ROGUE_SAAS, 'if (isFeatureEnabled("saas_pricing_markup")) {}\n');
write(ROGUE_EE, 'import type { EnterprisePlugin } from "@simmetric-chat/shared"\n');
write(PATH_SIG, ''); // empty body — the path signature alone must trip
write(ALLOWED_REL, 'export const FLAGS = ["sso_enabled", "EnterprisePlugin"]\n');
write(PLANNED_REL, 'EnterprisePlugin in planning prose\n');
write(DIST_REL, 'EnterprisePlugin in generated dist\n');
write(TESTS_DIR_REL, 'EnterprisePlugin in a test tree\n');
write(TEST_FILE_REL, 'EnterprisePlugin in a test file\n');
write(GATE_SELF_REL, 'EnterprisePlugin in the gate own source\n');
write(WP_REL, 'EnterprisePlugin in the GPL plugin fixture\n');
write(WP_PATH_REL, ''); // tier-named path, empty body — the skip prefix must win

const files = [
  ROGUE_WEB,
  ROGUE_SAAS,
  ROGUE_EE,
  PATH_SIG,
  ALLOWED_REL,
  PLANNED_REL,
  DIST_REL,
  TESTS_DIR_REL,
  TEST_FILE_REL,
  GATE_SELF_REL,
  WP_REL,
  WP_PATH_REL,
];

const { violations, scanned } = scanFiles(tmp, files);

// (b) webstudio tier detected
const web = violations.find((v) => v.file === ROGUE_WEB);
assert.ok(web, `web-studio occurrence must be detected (got ${JSON.stringify(violations)})`);
assert.strictEqual(web.tier, 'webstudio', 'web-studio package literal maps to tier webstudio');
assert.strictEqual(web.pattern, '@simmetric-chat/web-studio', 'detected web-studio pattern literal');
console.log(`PASS (b) webstudio violation detected: ${web.file}:${web.line}`);

// (c) saas tier detected
const saas = violations.find((v) => v.file === ROGUE_SAAS);
assert.ok(saas, 'saas_pricing_markup occurrence must be detected');
assert.strictEqual(saas.tier, 'saas', 'saas_pricing_markup maps to tier saas');
assert.strictEqual(saas.pattern, 'saas_pricing_markup', 'detected saas pattern literal');
console.log(`PASS (c) saas violation detected: ${saas.file}:${saas.line}`);

// (d) enterprise tier detected
const ee = violations.find((v) => v.file === ROGUE_EE);
assert.ok(ee, 'EnterprisePlugin occurrence must be detected');
assert.strictEqual(ee.tier, 'enterprise', 'EnterprisePlugin maps to tier enterprise');
assert.strictEqual(ee.pattern, 'EnterprisePlugin', 'detected enterprise pattern literal');
console.log(`PASS (d) enterprise violation detected: ${ee.file}:${ee.line}`);

// (e) allowlist semantics: the SAME content in an allowlisted path is NOT flagged
assert.ok(!violations.some((v) => v.file === ALLOWED_REL), 'allowlisted file must never be flagged');
console.log('PASS (e) allowlisted path not flagged: ' + ALLOWED_REL);

// (f) path signature trips on an empty body
const pathSig = violations.find((v) => v.file === PATH_SIG);
assert.ok(pathSig, 'tier-named path must be reported even with an empty body');
assert.strictEqual(pathSig.tier, 'saas', 'saas-ish path maps to tier saas');
assert.strictEqual(pathSig.line, 0, 'path-signature violations carry line 0');
console.log('PASS (f) path signature detected on empty body: ' + pathSig.file);

// (g) structural skips honored
for (const rel of [PLANNED_REL, DIST_REL, TESTS_DIR_REL, TEST_FILE_REL, GATE_SELF_REL, WP_REL, WP_PATH_REL]) {
  assert.ok(!violations.some((v) => v.file === rel), `${rel} must be structurally skipped`);
}
assert.strictEqual(scanned, 4, `only the 4 non-skipped, non-allowlisted files counted (got ${scanned})`);
console.log('PASS (g) skip prefixes and test trees honored');

// (h) stale allowlist entry detected (drift in the other direction)
const stale = findStaleEntries([ROGUE_WEB]);
assert.ok(stale.includes(ALLOWED_REL), 'an allowlisted path missing from the scanned list must be stale');
assert.strictEqual(findStaleEntries(Object.keys(ALLOWLIST)).length, 0, 'a full allowlist listing must have no stale entries');
assert.strictEqual(findStaleEntries([]).length, Object.keys(ALLOWLIST).length, 'an empty scan list makes every entry stale');
console.log('PASS (h) stale allowlist entry detected: ' + ALLOWED_REL);

// (i) invariant inventories intact
assert.deepStrictEqual(Object.keys(TIER_PATTERNS).sort(), ['enterprise', 'saas', 'webstudio'], 'exactly three tier inventories');
for (const [tier, patterns] of Object.entries(TIER_PATTERNS)) {
  assert.ok(Array.isArray(patterns) && patterns.length >= 1, `${tier} must carry at least one pattern`);
}
for (const tier of ['enterprise', 'saas', 'webstudio']) {
  assert.ok(TIER_PATH_PATTERNS[tier] instanceof RegExp, `${tier} must carry a path signature`);
}
assert.ok(Object.keys(ALLOWLIST).length >= 1, 'allowlist present');
for (const [rel, entry] of Object.entries(ALLOWLIST)) {
  assert.ok(entry && typeof entry.reason === 'string' && entry.reason.trim().length > 0, `allowlist entry ${rel} must carry a non-empty reason`);
}
assert.ok(SKIP_PREFIXES.includes('.planning/'), 'planning strip retained');
assert.ok(SKIP_PREFIXES.includes('wordpress-plugin/'), 'GPL plugin prefix retained (Phase 261)');
// The per-file boundary decision is structural, not prose: the only prefix
// zone stays the i18n catalog, and no allowlist key is a glob or a directory.
assert.deepStrictEqual(
  Object.keys(ALLOWLIST_PREFIXES),
  ['packages/frontend/src/i18n/'],
  'the ONLY allowlist prefix zone is the i18n catalog'
);
for (const rel of Object.keys(ALLOWLIST)) {
  assert.ok(
    !/[*?]|\.\./.test(rel),
    `allowlist entry ${rel} must be an exact file path (no glob, no directory, no '..')`
  );
}
console.log('PASS (i) invariant inventories intact');

// ── (j) manifest contract ───────────────────────────────────────────────────
// In-memory fixtures: the validator is pure, so every failure mode is proven
// without touching the real manifest.
const MANIFEST_APPEARANCE = 'packages/frontend/src/components/settings/appearance-panel.tsx';
const MANIFEST_CONNECTORS = 'packages/frontend/src/queries/use-connectors.ts';
const MANIFEST_FILES = [MANIFEST_APPEARANCE, MANIFEST_CONNECTORS];
const MANIFEST_ALLOWLIST = {
  [MANIFEST_APPEARANCE]: {
    tier: 'enterprise',
    reason: 'fixture',
    disposition: 'pending-move',
    moveId: 'appearance',
  },
  [MANIFEST_CONNECTORS]: {
    tier: 'enterprise',
    reason: 'fixture',
    disposition: 'pending-move',
    moveId: 'connectors',
  },
};
const VALID_MANIFEST = {
  version: 1,
  targetPhase: 241,
  surfaces: [
    {
      id: 'appearance',
      panel: 'AppearancePanel',
      tier: 'enterprise',
      token: 'white_label',
      slot: 'settings-section:aspetto',
      route: '/settings/aspetto',
      files: [MANIFEST_APPEARANCE],
    },
    {
      id: 'connectors',
      panel: 'ConnectorsPanel',
      tier: 'enterprise',
      token: 'backup_enabled',
      slot: 'settings-section:connettori',
      route: '/settings/connettori',
      files: [MANIFEST_CONNECTORS],
    },
  ],
};
const MANIFEST_CONTENT = {
  [MANIFEST_APPEARANCE]: 'const f = useLicenseFeature("white_label")',
  [MANIFEST_CONNECTORS]: 'useLicenseGate("backup_enabled")',
};
const readManifestFile = (rel) => MANIFEST_CONTENT[rel] ?? '';
function cloneManifest() {
  return JSON.parse(JSON.stringify(VALID_MANIFEST));
}
function runManifest(overrides = {}) {
  return verifyManifest({
    manifest: overrides.manifest ?? VALID_MANIFEST,
    allowlist: overrides.allowlist ?? MANIFEST_ALLOWLIST,
    files: overrides.files ?? MANIFEST_FILES,
    readFile: overrides.readFile ?? readManifestFile,
  });
}

assert.deepStrictEqual(runManifest(), [], 'a coherent manifest must produce no errors');

const untracked = cloneManifest();
untracked.surfaces[0].files = ['packages/frontend/src/components/settings/missing-panel.tsx'];
assert.ok(
  runManifest({ manifest: untracked }).some((e) => /not in the scanned file list/.test(e)),
  'a manifest file absent from the scanned list must fail'
);

const notAllowlisted = cloneManifest();
notAllowlisted.surfaces[1].files = ['packages/frontend/src/lib/extra.ts'];
assert.ok(
  runManifest({
    manifest: notAllowlisted,
    files: [...MANIFEST_FILES, 'packages/frontend/src/lib/extra.ts'],
  }).some((e) => /is not allowlisted/.test(e)),
  'a manifest file missing from the allowlist must fail'
);

const misaligned = cloneManifest();
misaligned.surfaces[0].id = 'wrong-id';
assert.ok(
  runManifest({ manifest: misaligned }).some((e) => /must have moveId/.test(e)),
  'a moveId that does not match the surface id must fail'
);

const missingToken = cloneManifest();
missingToken.surfaces[0].token = 'not_present_anywhere';
assert.ok(
  runManifest({ manifest: missingToken }).some((e) => /token .*does not appear/.test(e)),
  'a token absent from every surface file must fail'
);

const traversal = cloneManifest();
traversal.surfaces[0].files = ['packages/frontend/../../etc/passwd'];
assert.ok(
  runManifest({ manifest: traversal }).some((e) => /must not contain '\.\.'/.test(e)),
  'a path traversal entry must fail'
);

const unreferenced = cloneManifest();
unreferenced.surfaces = unreferenced.surfaces.filter((s) => s.id !== 'connectors');
assert.ok(
  runManifest({ manifest: unreferenced }).some((e) => /referenced by 0 surfaces/.test(e)),
  'a pending-move allowlist entry with no surface must fail'
);

// WR-10: `tier` must name a tier the gate can resolve, and must agree with the
// allowlist entry that carries the same file. Both used to pass silently.
const unknownTier = cloneManifest();
unknownTier.surfaces[0].tier = 'banana';
assert.ok(
  runManifest({ manifest: unknownTier }).some((e) => /is not a known tier/.test(e)),
  'a tier outside the gate vocabulary must fail'
);

const tierMismatch = cloneManifest();
tierMismatch.surfaces[1].tier = 'saas';
assert.ok(
  runManifest({ manifest: tierMismatch }).some((e) => /allowlisted as tier .* but the surface declares/.test(e)),
  'a surface tier disagreeing with its allowlist entry must fail'
);

console.log('PASS (j) manifest contract');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('Self-Check: PASSED');

#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for the E2E spec inventory (Phase 243, 243-05 Task 2 / E2E-05).
 *
 * The 34 legacy Playwright specs are the phase's contractual denominator. A
 * deleted or silently pruned spec must fail the suite, so the gate compares
 * the EXACT set of `e2e/*.spec.ts` basenames rather than a count — a count
 * cannot name what disappeared and would let a delete-plus-add swap pass.
 *
 * Additive specs are declared ONE BY ONE in ADDITIVE_SPECS: the tracer
 * (`e2e/tracer.spec.ts`, CONTEXT D-12), the two Phase 252 verification specs
 * that replace manual-only UAT checkpoints (`csp-app`,
 * `widget-origin-allowlist`), Phase 256's two header-preference specs
 * (`header-language-pref`, `theme-header-pref`), the Phase 263 images UAT
 * spec, Phase 269's G-269-1 card-grid overflow guard, Phase 277-12's
 * 320px settings mobile-menu overflow guard, Phase 279's core TOTP
 * enrollment/disable journeys, Phase 281's local-chat secret reveal
 * flow, Phase 291-11's attachment error chip 320px overflow guard, and
 * Phase 292/293's UAT specs (web-search settings, MCP OAuth marketplace
 * and row credentials). An undeclared extra
 * still fails by name.
 *
 * Three assertions:
 *   (1) the real repository holds exactly the 34 legacy basenames plus every
 *       declared additive spec;
 *   (2) the tracer is excluded from the 34 denominator by construction;
 *   (3) a temp-dir fixture proves the comparison fails when a name is removed
 *       AND when an unexpected extra spec appears.
 *
 * Plain Node (`node:assert`, no framework). `scripts/run-script-selftests.cjs`
 * auto-discovers every `scripts/*.test.cjs`, so no registry edit is needed.
 * Fixtures live under `os.tmpdir()`, never under `.planning/` (gitignored).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..');
const E2E_DIR = path.join(REPO_ROOT, 'e2e');
const TRACER_SPEC = 'tracer.spec.ts';

/**
 * Specs that are additive to the legacy denominator, declared individually so
 * an undeclared extra still fails by name. Phase 252's two verification specs
 * turn former manual-only UAT checkpoints (app CSP, widget origin allowlist)
 * into automated evidence; Phase 256's pair covers the header language and
 * theme preferences on first paint.
 */
const ADDITIVE_SPECS = Object.freeze([
  TRACER_SPEC,
  'csp-app.spec.ts',
  'widget-origin-allowlist.spec.ts',
  'header-language-pref.spec.ts',
  'theme-header-pref.spec.ts',
  'images-uat.spec.ts',
  'card-grid-long-name-overflow.spec.ts',
  'settings-mobile-menu-overflow.spec.ts',
  'mfa.spec.ts',
  'mfa-disable-dialog-overflow.spec.ts',
  'chat-secret-reveal.spec.ts',
  'chat-attachment-error-overflow.spec.ts',
  'web-search-settings-uat.spec.ts',
  'mcp-oauth-marketplace-uat.spec.ts',
  'mcp-oauth-row-credentials-uat.spec.ts',
]);

/**
 * The 34 legacy spec basenames, written once (243-RESEARCH.md §3.1). The
 * tracer is deliberately absent: it is the additive 35th and must never be
 * counted in the legacy denominator.
 */
const LEGACY_SPEC_BASENAMES = Object.freeze([
  'admin-flow.spec.ts',
  'agency-hierarchy.spec.ts',
  'chat-edit-regenerate.spec.ts',
  'chat-flow.spec.ts',
  'connectors-discord.spec.ts',
  'connectors-slack.spec.ts',
  'connectors-telegram.spec.ts',
  'connectors-whatsapp.spec.ts',
  'create-project-sidebar.spec.ts',
  'cross-tenant.spec.ts',
  'custom-skills.spec.ts',
  'dlp-document-pipeline.spec.ts',
  'gmail-marketplace-oauth.spec.ts',
  'marketplace-lifecycle.spec.ts',
  'mcp-connector-tools.spec.ts',
  'mcp-oauth-flow.spec.ts',
  'mcp-pin-use.spec.ts',
  'plugin-manager.spec.ts',
  'plugin-real-ui.spec.ts',
  'plugin-ui-delivery.spec.ts',
  'privacy-panel.spec.ts',
  'schema-prompt.spec.ts',
  'settings-left-menu-nav.spec.ts',
  'settings-nonadmin-no-logout.spec.ts',
  'synthesis-run.spec.ts',
  'theme-switch-hacker.spec.ts',
  'unified-upload-destinations.spec.ts',
  'upload-chat-rag.spec.ts',
  'upload-consolidation-removal.spec.ts',
  'user-model-surface.spec.ts',
  'widget-embed.spec.ts',
  'widget-ownership.spec.ts',
  'widget-workspace-archive.spec.ts',
  'workspace-access.spec.ts',
]);

/** Every `*.spec.ts` basename in a directory, sorted (missing dir → []). */
function listSpecBasenames(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.spec.ts'))
    .sort();
}

/**
 * Compare an observed basename list against the exact allowed set
 * (34 legacy + every declared additive spec). Returns the drift, not a
 * boolean only, so a failure names the offending file(s).
 */
function compareInventory(
  actualBasenames,
  expectedLegacy = LEGACY_SPEC_BASENAMES,
  additive = ADDITIVE_SPECS
) {
  const expected = new Set([...expectedLegacy, ...additive]);
  const actual = new Set(actualBasenames);
  const missing = [...expected].filter((name) => !actual.has(name)).sort();
  const extra = [...actual].filter((name) => !expected.has(name)).sort();
  return { ok: missing.length === 0 && extra.length === 0, missing, extra };
}

// (1) Real-repo run: no missing legacy spec, no unexpected extra spec.
const actualBasenames = listSpecBasenames(E2E_DIR);
const realResult = compareInventory(actualBasenames);
const drift = [];
if (realResult.missing.length > 0) drift.push(`missing: ${realResult.missing.join(', ')}`);
if (realResult.extra.length > 0) drift.push(`unexpected: ${realResult.extra.join(', ')}`);
assert(realResult.ok, `e2e spec inventory drift — ${drift.join(' | ')}`);
console.log(
  `PASS (1) ${actualBasenames.length} e2e specs present: ${LEGACY_SPEC_BASENAMES.length} legacy + ${ADDITIVE_SPECS.length} additive`
);

// (2) The denominator is the 34 legacy specs; the additive specs are by
// construction never part of it.
assert.strictEqual(LEGACY_SPEC_BASENAMES.length, 34, 'the legacy denominator must be exactly 34 specs');
for (const additive of ADDITIVE_SPECS) {
  assert(
    !LEGACY_SPEC_BASENAMES.includes(additive),
    `the additive spec ${additive} must not be counted in the legacy denominator`
  );
  assert(actualBasenames.includes(additive), `the additive spec ${additive} is missing`);
}
assert.strictEqual(
  actualBasenames.length,
  LEGACY_SPEC_BASENAMES.length + ADDITIVE_SPECS.length,
  'the directory must hold exactly the 34 legacy specs plus the declared additive specs'
);
console.log('PASS (2) additive specs are excluded from the 34-spec denominator');

// (3) Negative fixtures: a removal and an unexpected addition must both fail,
// with the offending name in the result (never a silent pass by count).
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-spec-inventory-'));
try {
  for (const name of [...LEGACY_SPEC_BASENAMES, ...ADDITIVE_SPECS]) {
    fs.writeFileSync(path.join(fixtureDir, name), '');
  }

  const removed = 'widget-workspace-archive.spec.ts';
  fs.rmSync(path.join(fixtureDir, removed));
  const removalResult = compareInventory(listSpecBasenames(fixtureDir));
  assert.strictEqual(removalResult.ok, false, 'a removed legacy spec must fail the comparison');
  assert(
    removalResult.missing.includes(removed),
    `the failure must name the removed spec ${removed}, got: ${removalResult.missing.join(', ')}`
  );

  const rogue = 'rogue-extra.spec.ts';
  fs.writeFileSync(path.join(fixtureDir, rogue), '');
  fs.writeFileSync(path.join(fixtureDir, removed), '');
  const extraResult = compareInventory(listSpecBasenames(fixtureDir));
  assert.strictEqual(extraResult.ok, false, 'an unexpected extra spec must fail the comparison');
  assert(
    extraResult.extra.includes(rogue),
    `the failure must name the unexpected spec ${rogue}, got: ${extraResult.extra.join(', ')}`
  );

  console.log('PASS (3) a removed spec and an unexpected extra spec both fail by name');
} finally {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
}

console.log('\ne2e spec inventory self-test: OK');

#!/usr/bin/env node
/**
 * Self-test for the repo boundary gate (Phase 220, SC-4/D-04) — idiom of
 * scripts/license-check-self.test.cjs.
 *
 * Asserts, with exit codes 0/1:
 *   (a) the gate exits 0 on the REAL repo (the invariant is GREEN as committed);
 *   (b) the pure scanner DETECTS a synthetic private-symbol reference in a tmp
 *       fixture (violation semantics at the function level);
 *   (c) allowlist semantics: a file whose path is allowlisted is NOT flagged
 *       even when carrying the very same patterns;
 *   (d) SKIP_PREFIXES honored (.planning/** and wordpress-plugin/** are never scanned);
 *   (e) invariant inventories intact.
 */

const assert = require('node:assert')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const gate = path.join(__dirname, 'repo-boundary-check.cjs')
const { scanFiles, PRIVATE_PATTERNS, SKIP_PREFIXES } = require(gate)

// ── (a) real-repo gate run: exit 0 ──────────────────────────────────────────
let stdout
try {
  stdout = execFileSync('node', [gate], { encoding: 'utf8' })
} catch (e) {
  console.error('✗ gate on the real repo exited non-zero:\n' + (e.stdout || '') + (e.stderr || ''))
  process.exit(1)
}
assert.match(stdout, /✓ repo boundary gate:/, 'real run must print the green summary')
assert(/0 private-symbol references/.test(stdout), 'real run must report 0 violations')
console.log('PASS (a) real-repo gate run exits 0: ' + stdout.trim().split('\n')[0])

// ── tmp fixture for the pure scanner ────────────────────────────────────────
const ROGUE_REL = 'src/new/rogueModule.ts'
const ALLOWED_REL = 'packages/server/src/services/enterpriseLoader.ts' // REAL allowlist entry
const PLANNED_REL = '.planning/phases/220-repo-split-coherence-audit-spostamenti-handoff/doc.md'
const WP_REL = 'wordpress-plugin/includes/class-rogue.php' // Phase 261 GPL plugin — structurally skipped

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-selftest-'))
fs.mkdirSync(path.join(tmp, 'src/new'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, ROGUE_REL),
  'const seam = require("@simmetric-chat/enterprise")\n'
)
fs.mkdirSync(path.join(tmp, 'packages/server/src/services'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, ALLOWED_REL),
  'require("@simmetric-chat/enterprise") // allowlisted seam fixture\n'
)
fs.mkdirSync(path.join(tmp, '.planning', 'phases', '220-repo-split-coherence-audit-spostamenti-handoff'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, PLANNED_REL),
  '@simmetric-chat/saas in planning prose\n'
)
fs.mkdirSync(path.join(tmp, 'wordpress-plugin', 'includes'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, WP_REL),
  "const tier = '@simmetric-chat/saas' // GPL plugin fixture: must be skipped, not scanned\n"
)

const { violations, scanned } = scanFiles(tmp, [ROGUE_REL, ALLOWED_REL, PLANNED_REL, WP_REL])

// (b) synthetic violation DETECTED with the right file+pattern
assert.strictEqual(violations.length, 1, `exactly one violation expected (scanned ${scanned}; got ${JSON.stringify(violations)})`)
assert.strictEqual(violations[0].file, ROGUE_REL, 'violating file must be the rogue module')
assert.strictEqual(violations[0].pattern, '@simmetric-chat/enterprise', 'detected pattern literal')
console.log(`PASS (b) synthetic violation detected: ${violations[0].file}:${violations[0].line}`)

// (c) allowlist semantics: the SAME content in an allowlisted path is NOT flagged
assert.ok(!violations.some((v) => v.file === ALLOWED_REL), 'allowlisted file must never be flagged')
console.log('PASS (c) allowlisted path not flagged: ' + ALLOWED_REL)

// (d) structural skip honored
assert.ok(!violations.some((v) => v.file === PLANNED_REL), '.planning/ must be structurally skipped')
assert.ok(!violations.some((v) => v.file === WP_REL), 'wordpress-plugin/ must be structurally skipped')
assert.strictEqual(scanned, 1, 'only the rogue file counted as scanned (allowlisted file and skip prefixes are not scanned)')
console.log('PASS (d) skip-prefix honored: ' + PLANNED_REL + ' and ' + WP_REL + ' unscanned')

// (e) invariant inventories intact
assert.ok(PRIVATE_PATTERNS.length >= 4, 'patterns inventory present')
assert.ok(SKIP_PREFIXES.includes('.planning/'), 'planning strip retained')
assert.ok(SKIP_PREFIXES.includes('wordpress-plugin/'), 'GPL plugin prefix retained (Phase 261)')

fs.rmSync(tmp, { recursive: true, force: true })
console.log('PASS (e) invariant inventories intact')
console.log('Self-Check: PASSED')
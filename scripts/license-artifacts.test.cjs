// @ts-nocheck
/**
 * Phase 168 Nyquist gap-filling behavioral tests.
 *
 * Asserts the observable license-state requirements LIC-01 through LIC-04
 * against the real repo artifacts on disk. Each test can FAIL — it does not
 * test a simpler behavior than the requirement demands. Runs as a standalone
 * node assertion script (root-level test pattern: scripts/*.test.cjs — see the
 * deviation note in 168-01-SUMMARY.md; the root jest aggregator is gone).
 *
 * Invocation:  node scripts/license-artifacts.test.cjs
 * Exit code:   0 = all pass, 1 = at least one failure.
 *
 * The script under test is the repository itself — implementation files are
 * READ-ONLY; this file only reads artifacts and asserts their content.
 */

const assert = require('node:assert')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel))
}

// A publication-tree omission is a loud SKIP, not a failure: the community
// snapshot excludes `src-tauri/` (prepare-public-release.cjs EXCLUDE), and the
// self-test runs there too.
const SKIP = Symbol('publication-skip')
const skip = (reason) => {
  throw Object.assign(new Error(reason), { [SKIP]: true })
}

// LIC-01 — the community repo LICENSE carries the project copyright notice
// and the GNU AGPL-3.0 text verbatim (FSF canonical form; the license text
// itself must not be modified). The body AFTER the title is the unit whose
// size and SHA-256 are asserted — the project notice above it is not part of
// the license terms.
function test_license_is_verbatim_agpl_3() {
  assert.ok(exists('LICENSE'), 'LICENSE missing at repo root')
  const text = read('LICENSE')
  assert.ok(
    text.includes('Copyright (C) 2026 Simone Foschi (Simmetric Chat)'),
    'LIC-01: LICENSE must carry the project copyright notice'
  )
  const lines = text.split('\n')
  const titleIndex = lines.findIndex((line) => line.trim() === 'GNU AFFERO GENERAL PUBLIC LICENSE')
  assert.notStrictEqual(titleIndex, -1, 'LIC-01: LICENSE must contain the AGPL-3.0 title')
  const body = lines.slice(titleIndex).join('\n')
  assert.ok(
    body.includes('Version 3, 19 November 2007'),
    'LIC-01: LICENSE must declare "Version 3, 19 November 2007"'
  )
  // Verbatim AGPL-3.0 as published at https://www.gnu.org/licenses/agpl-3.0.txt
  // (retrieved 2026-10-25) is 34,523 bytes / 661 lines. Both size and SHA-256
  // are asserted: size catches truncation, the hash catches any edit to the
  // license text.
  const CANONICAL_AGPL_SHA256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0'
  assert.strictEqual(
    Buffer.byteLength(body),
    34523,
    `LIC-01: the AGPL-3.0 body must be the verbatim 34,523-byte text — got ${Buffer.byteLength(body)} bytes`
  )
  const sha = crypto.createHash('sha256').update(body).digest('hex')
  assert.strictEqual(
    sha,
    CANONICAL_AGPL_SHA256,
    `LIC-01: the AGPL-3.0 body is not the FSF canonical text (sha256 ${sha}); restore https://www.gnu.org/licenses/agpl-3.0.txt verbatim`
  )
}

// LIC-01 — the 6 package.json license fields: AGPL-3.0-or-later for the
// community packages, and the dual expression for `packages/shared` (the
// import kernel the proprietary plugins consume at runtime). Mirrors what
// license-check-self.cjs asserts, but as a direct behavioral test against the
// real files so a regression is caught even if the script is unwired.
function test_all_six_package_json_license_fields() {
  const expected = [
    ['package.json', 'AGPL-3.0-or-later'],
    ['packages/shared/package.json', 'AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial'],
    ['packages/server/package.json', 'AGPL-3.0-or-later'],
    ['packages/frontend/package.json', 'AGPL-3.0-or-later'],
    ['packages/collector/package.json', 'AGPL-3.0-or-later'],
    ['packages/widget/package.json', 'AGPL-3.0-or-later'],
  ]
  for (const [rel, license] of expected) {
    assert.ok(exists(rel), `LIC-01: ${rel} missing`)
    const pkg = JSON.parse(read(rel))
    assert.strictEqual(
      pkg.license,
      license,
      `LIC-01: ${rel} license must be "${license}" — got ${JSON.stringify(pkg.license)}`
    )
  }
}

// LIC-01 — release.yml OCI label matches the package.json SPDX expression
// exactly (the AGPL-3.0-or-later triple-consistency invariant: source headers
// == package.json == OCI label).
function test_release_oci_label_matches_spdx() {
  assert.ok(exists('.github/workflows/release.yml'), 'release.yml missing')
  const yml = read('.github/workflows/release.yml')
  assert.ok(
    yml.includes('org.opencontainers.image.licenses=AGPL-3.0-or-later'),
    'LIC-01: release.yml must carry org.opencontainers.image.licenses=AGPL-3.0-or-later'
  )
}

// Vendored shadcn/ui primitives carry MIT, not AGPL. `form-field.tsx` is the
// one custom composition helper in that directory and stays AGPL.
function isVendoredMit(rel) {
  if (rel === 'packages/frontend/src/lib/utils.ts') return true
  return (
    rel.startsWith('packages/frontend/src/components/ui/') &&
    !rel.endsWith('/form-field.tsx')
  )
}

// LIC-01 — every TypeScript source under packages/*/src carries its expected
// SPDX header (D-04 / GATE-04): AGPL-3.0-or-later for community code, MIT for
// the vendored shadcn/ui primitives (see THIRD_PARTY_NOTICES.md). The
// per-package assertion is exact: one missing/wrong header fails the test,
// where the former aggregate "975 files" threshold tolerated the whole
// frontend package going uncovered. The generated route tree is excluded in
// the caller so listTsFiles keeps its plain shape. Counts are measured at
// runtime, not copied from a document; a header that drops the
// SPDX-License-Identifier line breaks the license obligations.
function test_source_file_agpl_headers() {
  const dirs = [
    'packages/shared/src',
    'packages/server/src',
    'packages/frontend/src',
    'packages/collector/src',
    'packages/widget/src',
  ]
  const samples = {}
  for (const dir of dirs) {
    const abs = path.join(ROOT, dir)
    if (!fs.existsSync(abs)) continue
    const files = listTsFiles(abs).filter((f) => path.basename(f) !== 'routeTree.gen.ts')
    let withHeader = 0
    let firstHeader = null
    for (const f of files) {
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      const head = fs.readFileSync(f, 'utf8').split('\n').slice(0, 6).join('\n')
      const expected = isVendoredMit(rel)
        ? 'SPDX-License-Identifier: MIT'
        : 'SPDX-License-Identifier: AGPL-3.0-or-later'
      if (head.includes(expected)) {
        withHeader++
        if (firstHeader === null) firstHeader = f
      }
    }
    samples[dir] = { total: files.length, withHeader, firstHeader }
  }
  // Exact per-package coverage: withHeader === total for each of the five
  // packages. The former aggregate threshold would have hidden a package
  // losing every header after the Phase 239 sweep, so it is gone.
  for (const dir of dirs) {
    const s = samples[dir]
    assert.ok(s, `LIC-01/D-04: ${dir} is missing from the scan`)
    assert.strictEqual(
      s.withHeader,
      s.total,
      `LIC-01/D-04: ${dir} has ${s.withHeader}/${s.total} sources with their expected SPDX header`
    )
  }
  // One representative file per package must carry the header.
  for (const dir of dirs) {
    const s = samples[dir]
    if (!s) continue
    assert.ok(
      s.withHeader > 0,
      `LIC-01/D-04: ${dir} has no file carrying its expected SPDX header`
    )
  }
}

function listTsFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listTsFiles(full))
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

// LIC-02 — LICENSE_EE.md is proprietary commercial (NOT AGPL text). The
// opening header must carry the all-rights-reserved copyright line.
function test_license_ee_is_proprietary() {
  assert.ok(exists('LICENSE_EE.md'), 'LICENSE_EE.md missing at repo root')
  const text = read('LICENSE_EE.md')
  const head = text.split('\n').slice(0, 5).join('\n')
  assert.ok(
    /Copyright \(c\) 2026 Simone Foschi \(Simmetric Chat\)\.?\s*All rights reserved/i.test(head),
    'LIC-02: LICENSE_EE.md must open with the proprietary all-rights-reserved copyright line'
  )
  // Must NOT be AGPL text (the community license is in LICENSE, not here).
  assert.ok(
    !text.startsWith('GNU AFFERO GENERAL PUBLIC LICENSE'),
    'LIC-02: LICENSE_EE.md must NOT be AGPL text (it is proprietary commercial)'
  )
}

// LIC-02 — NOTICE is a plain-text dual-license explanation with the package
// boundaries table mapping all 6 packages to their license. The table is the
// single source of truth per D-02.
function test_notice_dual_license_and_boundaries_table() {
  assert.ok(exists('NOTICE'), 'NOTICE missing at repo root')
  const text = read('NOTICE')
  // Plain text, not markdown front-matter — but it MAY contain a markdown
  // table (the boundaries table). The requirement is that it explains the
  // dual-license model and carries the boundaries table.
  assert.ok(
    /dual[\s-]?license/i.test(text),
    'LIC-02: NOTICE must explain the dual-license model'
  )
  // Boundaries table must reference all 6 packages.
  const expectedPackages = [
    'packages/shared',
    'packages/server',
    'packages/collector',
    'packages/frontend',
    'packages/widget',
    '@simmetric-chat/enterprise',
  ]
  for (const pkg of expectedPackages) {
    assert.ok(
      text.includes(pkg),
      `LIC-02: NOTICE boundaries table must reference ${pkg}`
    )
  }
}

// LIC-03 — user-facing docs use "open source" framing, NOT "source-available"
// (AGPL-3.0 is OSI-approved). README and CONTRIBUTING must not contain
// "source-available". (LICENSE_DECISION.md legitimately references the term
// in its analysis of alternatives — that is excluded.)
function test_no_source_available_in_user_facing_docs() {
  for (const rel of ['README.md', 'CONTRIBUTING.md']) {
    assert.ok(exists(rel), `${rel} missing`)
    const text = read(rel)
    assert.ok(
      !/source-available/i.test(text),
      `LIC-03: ${rel} must not use "source-available" framing — AGPL-3.0 is open source`
    )
  }
}

// LIC-03 — no stale Apache-2.0 references in user-facing docs, excluding the
// docs that legitimately reference Apache-2.0 for dependencies or historical
// analysis (LICENSE_AUDIT.md, COPY_VERDICTS.md, LICENSE_JUSTIFICATIONS.md,
// LICENSE_DECISION.md, ENTERPRISE_LICENSE_TERMS.md, ENTERPRISE_PLUGIN.md).
// This is the behavioral mirror of the CI stale-Apache grep gate.
function test_no_stale_apache_in_user_facing_docs() {
  const excludes = new Set([
    'docs/LICENSE_AUDIT.md',
    'docs/COPY_VERDICTS.md',
    'docs/LICENSE_JUSTIFICATIONS.md',
    'docs/LICENSE_DECISION.md',
    'docs/ENTERPRISE_LICENSE_TERMS.md',
    'docs/ENTERPRISE_PLUGIN.md',
  ])
  const targets = []
  // docs/
  const docsDir = path.join(ROOT, 'docs')
  if (fs.existsSync(docsDir)) {
    for (const f of fs.readdirSync(docsDir)) {
      if (f.endsWith('.md')) {
        const rel = `docs/${f}`
        if (!excludes.has(rel)) targets.push(rel)
      }
    }
  }
  targets.push('README.md', 'CONTRIBUTING.md')
  const stale = []
  for (const rel of targets) {
    if (!exists(rel)) continue
    const text = read(rel)
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      if (/Apache-2\.0/.test(line)) stale.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepStrictEqual(
    stale,
    [],
    `LIC-03: stale Apache-2.0 references found in user-facing docs (should be AGPL-3.0):\n${stale.join('\n')}`
  )
}

// LIC-03 — README carries the AGPL-3.0 license badge and a License section
// linking the license artifacts.
function test_readme_license_section_and_badge() {
  assert.ok(exists('README.md'), 'README.md missing')
  const text = read('README.md')
  assert.ok(
    /badge\/license-AGPL--3\.0/.test(text),
    'LIC-03: README must carry the AGPL-3.0 license badge'
  )
  assert.ok(/^## License$/m.test(text), 'LIC-03: README must have a ## License section')
}

// LIC-03 / D-01 — CONTRIBUTING references the CLA (dual-license-aware CLA
// v1.0 signing instructions).
function test_contributing_cla_section() {
  assert.ok(exists('CONTRIBUTING.md'), 'CONTRIBUTING.md missing')
  const text = read('CONTRIBUTING.md')
  assert.ok(
    /Contributor License Agreement/i.test(text) && /CLA\.md/.test(text),
    'LIC-03/D-01: CONTRIBUTING.md must reference the CLA (CLA.md)'
  )
  assert.ok(exists('CLA.md'), 'CLA.md missing at repo root')
}

// LIC-04 — the Tauri desktop shell carries the same AGPL metadata as the Rust
// crates. `scripts/add-headers.cjs` covers packages/*/src only, so these
// headers are manual; the test pins them (and the Cargo license field) so a
// new .rs file cannot ship unmarked.
function test_tauri_shell_license_metadata() {
  if (!exists('src-tauri/Cargo.toml')) {
    skip('src-tauri/ is not part of the publication tree (prepare-public-release.cjs EXCLUDE)')
  }
  assert.match(
    read('src-tauri/Cargo.toml'),
    /^license\s*=\s*"AGPL-3\.0-or-later"\s*$/m,
    'LIC-04: src-tauri/Cargo.toml must declare license = "AGPL-3.0-or-later"'
  )
  const rustFiles = [
    'src-tauri/build.rs',
    ...fs
      .readdirSync(path.join(ROOT, 'src-tauri', 'src'))
      .filter((name) => name.endsWith('.rs'))
      .map((name) => 'src-tauri/src/' + name),
  ]
  for (const rel of rustFiles) {
    const head = read(rel).split('\n').slice(0, 6).join('\n')
    assert.match(
      head,
      /SPDX-License-Identifier:\s*AGPL-3\.0-or-later/,
      'LIC-04: ' + rel + ' must open with the AGPL SPDX header'
    )
  }
}

const tests = [
  ['LIC-01: LICENSE notice + verbatim GNU AGPL-3.0 body (34,523 bytes, canonical sha256)', test_license_is_verbatim_agpl_3],
  ['LIC-01: package.json license fields (AGPL + shared dual expression)', test_all_six_package_json_license_fields],
  ['LIC-01: release.yml OCI label matches SPDX expression', test_release_oci_label_matches_spdx],
  ['LIC-01/D-04: source files carry their expected SPDX headers (AGPL + vendored MIT)', test_source_file_agpl_headers],
  ['LIC-02: LICENSE_EE.md is proprietary commercial (all rights reserved)', test_license_ee_is_proprietary],
  ['LIC-02: NOTICE dual-license + package boundaries table (all 6 packages)', test_notice_dual_license_and_boundaries_table],
  ['LIC-03: no "source-available" framing in README/CONTRIBUTING', test_no_source_available_in_user_facing_docs],
  ['LIC-03: no stale Apache-2.0 in user-facing docs (6 excludes)', test_no_stale_apache_in_user_facing_docs],
  ['LIC-03: README license badge + License section', test_readme_license_section_and_badge],
  ['LIC-03/D-01: CONTRIBUTING CLA section + CLA.md present', test_contributing_cla_section],
  ['LIC-04: src-tauri manifest license + AGPL SPDX headers', test_tauri_shell_license_metadata],
]

if (require.main === module) {
  let passed = 0
  let skipped = 0
  let failed = 0
  for (const [name, fn] of tests) {
    try {
      fn()
      console.log('  ✓', name)
      passed++
    } catch (e) {
      if (e && e[SKIP]) {
        console.log('  - SKIP:', name, '—', e.message)
        skipped++
        continue
      }
      console.error('  ✗', name)
      console.error('   ', e.message)
      failed++
    }
  }
  console.log(`\n${passed} passed, ${skipped} skipped, ${failed} failed`)
  process.exit(failed === 0 ? 0 : 1)
}
#!/usr/bin/env node
/**
 * Regenerate the auto-generated license disclosure sections (Phase 134 —
 * PUB-03-01, PUB-03-04, D-07).
 *
 * Emits TWO files from a single `pnpm licenses list --json --prod` call so the
 * CI drift-gate is a single script invocation (D-06 + RESEARCH Open Question 3):
 *
 *   1. THIRD_PARTY_NOTICES.md — sentinel-delimited auto-gen section inserted
 *      between the BEGIN/END markers; manual narrative sections (Open WebUI,
 *      Mintplex Labs, Redistributed binary components, Disclaimer) are
 *      preserved untouched.
 *   2. docs/LICENSE_AUDIT.md  — full SPDX report, regenerated from scratch
 *      every run (a summary of the redistributed binaries points back to the
 *      notices file; a defensible audit names every npm dependency — 968+
 *      packages individually enumerated).
 *
 * `pnpm licenses list` reports `Unknown` for 1 package (flatbuffers) where
 * the license is detected from a shipped file (LICENSE or README) rather
 * than the `package.json` field; the report footnotes its actual license
 * (Apache-2.0) detected by license-checker-rseidelsohn so the audit is
 * complete.
 *
 * `--check` (Phase 254, QUAL-01, T-254-02) compares the artifacts that WOULD
 * be generated against the ones on disk and writes nothing. The audit file's
 * `**Generated:**` line is filtered from both sides before comparing, exactly
 * as the CI drift gate does. This is the arm `deps:check` spawns so the local
 * `pnpm check` chain detects notices drift without mutating the tree.
 *
 * Exit code: 0 = both files regenerated (or, with --check, both are current);
 * 1 = sentinels missing, pnpm call failed, or --check found drift (fails
 * loudly, never silently corrupts the notices file).
 */

const fs = require('node:fs')
const path = require('node:path')
const { execSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const NOTICE_FILE = path.join(ROOT, 'THIRD_PARTY_NOTICES.md')
const AUDIT_FILE = path.join(ROOT, 'docs', 'LICENSE_AUDIT.md')

const BEGIN = '<!-- BEGIN AUTO-GENERATED — do not edit below this line, run `node scripts/generate-notices.cjs` -->'
const END = '<!-- END AUTO-GENERATED -->'

// The 1 `Unknown` package reported by `pnpm licenses list` and its actual
// license as detected by license-checker-rseidelsohn (Pitfall 5).
const UNKNOWN_FOOTNOTES = [
  { name: 'flatbuffers', actual: 'Apache-2.0 (detected as "Custom: LICENSE.txt" by license-checker-rseidelsohn)' },
]

// Phase 265 (TAURI-05): the desktop bundle redistributes binaries that are NOT
// npm packages, so `pnpm licenses list` cannot enumerate them. This MANUAL
// section lives OUTSIDE the auto-generated sentinels: `--check` compares only
// the generated dependency block and preserves this text verbatim. Versions
// and source URLs are the ones pinned in scripts/tauri/prepare-desktop.cjs.
const REDISTRIBUTED_HEADING = '## Redistributed binary components'
const REDISTRIBUTED_SECTION = [
  REDISTRIBUTED_HEADING,
  '',
  'The desktop bundles (`.deb`, AppImage, the Windows NSIS installer and the macOS dmg/app) redistribute the following binaries.',
  'They are not npm packages, so the auto-generated dependency table below cannot',
  'list them; their licenses are recorded here. The jammy library closure is staged',
  'into both Linux artifacts (`stageRuntimeLibs`), not only on hosts that lack a soname.',
  '',
  '| Component | Version | License | Source |',
  '|-----------|---------|---------|--------|',
  '| PostgreSQL (PGDG `postgresql-19`) | 19.0-1.pgdg22.04+1 | PostgreSQL License | https://www.postgresql.org/ |',
  '| pgvector (PGDG `postgresql-19-pgvector`) | 0.8.7-1.pgdg22.04+1 | PostgreSQL License | https://github.com/pgvector/pgvector |',
  '| PostgreSQL client tools (PGDG `postgresql-client-19`, `libpq5`) | 19.0-1.pgdg22.04+1 | PostgreSQL License | https://www.postgresql.org/ |',
  '| Node.js (official linux-x64) | 26.13.1 | MIT, plus the third-party notices bundled in the tarball | https://nodejs.org/dist/v26.13.1/ |',
  '| `libicu70` | 70.1-2ubuntu1.2 | ICU License | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libxml2` | 2.9.13+dfsg-1ubuntu0.14 | MIT | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libnuma1` | 2.0.14-3ubuntu2 | LGPL-2.1-only | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libldap-2.5-0` | 2.5.20+dfsg-0ubuntu0.22.04.1 | OpenLDAP Public License | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `liburing2` | 2.1-2build1 | LGPL-2.1-only | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libreadline8` | 8.1.2-1 | GPL-3.0-or-later | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libsasl2-2` | 2.1.27+dfsg2-3ubuntu1.4 | CMU Cyrus SASL License | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libatomic1` | 12.3.0-1ubuntu1~22.04.5 | GPL-3.0-or-later WITH GCC-exception-3.1 | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| `libssl3` | 3.0.2-0ubuntu1.31 | Apache-2.0 | https://archive.ubuntu.com/ubuntu/ (jammy) |',
  '| PostgreSQL (EDB Windows binaries zip) | 19.0-4 | PostgreSQL License | https://www.postgresql.org/ |',
  '| pgvector (built from v0.8.7 source) | 0.8.7 | PostgreSQL License | https://github.com/pgvector/pgvector |',
  '| Node.js (official win-x64 zip) | 26.13.1 | MIT, plus the third-party notices bundled in the archive | https://nodejs.org/dist/v26.13.1/ |',
  '| Microsoft Visual C++ 2015-2022 Redistributable (`vcruntime140.dll`, `vcruntime140_1.dll`, `msvcp140.dll`) | 14.x (from the runner VS 2022 redist at build time) | Microsoft Visual C++ Redistributable terms | https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist |',
  '| Microsoft Edge WebView2 Runtime (offline installer) | bundled by Tauri at build time (`offlineInstaller`, ~127 MB; hash recorded in the dated evidence) | Microsoft Edge WebView2 Runtime license terms | https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution |',
  '| `@img/sharp-win32-x64` (Windows installer redistributes the win32 binary) | 0.35.6 | Apache-2.0 | https://www.npmjs.com/package/@img/sharp-win32-x64 |',
  '| `@lancedb/lancedb-win32-x64-msvc` (Windows installer redistributes the win32 binary) | 0.42.1 | Apache-2.0 | https://www.npmjs.com/package/@lancedb/lancedb-win32-x64-msvc |',
  '| `onnxruntime-node` (Windows installer redistributes the win32-x64 native binary) | 1.30.0 | MIT | https://www.npmjs.com/package/onnxruntime-node |',
  '| PostgreSQL (EDB macOS binaries zip, `postgresql-19.0-3-osx-binaries.zip`) | 19.0-3 | PostgreSQL License | https://www.postgresql.org/ |',
  '| pgvector (built from v0.8.7 source for macOS) | 0.8.7 | PostgreSQL License | https://github.com/pgvector/pgvector |',
  '| Node.js (official darwin-arm64 tarball) | 26.13.1 | MIT, plus the third-party notices bundled in the tarball | https://nodejs.org/dist/v26.13.1/ |',
  '| Node.js (official darwin-x64 tarball) | 26.13.1 | MIT, plus the third-party notices bundled in the tarball | https://nodejs.org/dist/v26.13.1/ |',
  '| `@img/sharp-darwin-arm64` (macOS arm64 dmg/app redistributes the darwin-arm64 binary) | 0.35.6 | Apache-2.0 | https://www.npmjs.com/package/@img/sharp-darwin-arm64 |',
  '| `@img/sharp-darwin-x64` (macOS x64 dmg/app redistributes the darwin-x64 binary) | 0.35.6 | Apache-2.0 | https://www.npmjs.com/package/@img/sharp-darwin-x64 |',
  '| `@img/sharp-libvips-darwin-arm64` (macOS arm64 dmg/app redistributes the LGPL libvips native library) | 1.3.5 | LGPL-3.0-or-later | https://www.npmjs.com/package/@img/sharp-libvips-darwin-arm64 |',
  '| `@img/sharp-libvips-darwin-x64` (macOS x64 dmg/app redistributes the LGPL libvips native library) | 1.3.5 | LGPL-3.0-or-later | https://www.npmjs.com/package/@img/sharp-libvips-darwin-x64 |',
  '| `@lancedb/lancedb-darwin-arm64` (macOS arm64 dmg/app redistributes the darwin-arm64 binary; arm64 only) | 0.42.1 | Apache-2.0 | https://www.npmjs.com/package/@lancedb/lancedb-darwin-arm64 |',
  '| `onnxruntime-node` (macOS arm64 dmg/app redistributes the darwin-arm64 native binary; arm64 only) | 1.30.0 | MIT | https://www.npmjs.com/package/onnxruntime-node |',
  '',
  'PostgreSQL, pgvector and the client tools are redistributed under the',
  'PostgreSQL License (a permissive, BSD-style license). Node.js is MIT-licensed',
  'and its tarball ships its own bundled third-party notices. The jammy libraries',
  'are bundled in both artifacts. For the GPL/LGPL components (`libreadline8`,',
  '`libatomic1`, `libnuma1`, `liburing2`), the corresponding source is offered at',
  'the exact Ubuntu jammy version recorded above from the Ubuntu archive; for the',
  'LGPL-3.0-or-later `@img/sharp-libvips-darwin-arm64` and',
  '`@img/sharp-libvips-darwin-x64` binaries, the corresponding source is offered',
  'at the exact pinned npm version recorded above from',
  'https://github.com/lovell/sharp-libvips. These notices are the written offers',
  'required by those licenses.',
  '',
  'On Windows, the NSIS installer redistributes the EDB PostgreSQL 19.0 binaries,',
  'pgvector built from pinned v0.8.7 source, the Node.js win-x64 runtime, the',
  'Microsoft Visual C++ runtime DLLs staged from the build runner, and the',
  'Microsoft Edge WebView2 Runtime offline installer. Tauri downloads the',
  'WebView2 offline installer at build time and its hash is recorded in the dated',
  'evidence, not pinned in this script; the Microsoft Edge WebView2 Runtime',
  'license terms therefore apply to the embedded runtime. The win32 optional npm',
  'packages above are redistributed inside the Windows installer as their native',
  'win32-x64 binaries.',
  '',
  'On macOS, the dmg/apps redistribute the EDB PostgreSQL 19.0-3 macOS binaries',
  '(thinned to the target architecture with `lipo -thin` and re-signed ad-hoc in',
  'unsigned builds, or with the Developer ID identity on the signed path),',
  'pgvector built from pinned v0.8.7 source, the Node.js darwin runtime, the',
  'sharp darwin binaries (with their LGPL libvips libraries) and — arm64 only —',
  'the lancedb and onnxruntime darwin binaries. The EDB bundled third-party',
  'license files (`server_license.txt` and',
  '`commandlinetools_3rd_party_licenses.txt`) are retained inside the app\'s',
  '`pg/` directory. macOS x64 does not ship onnxruntime or lancedb.',
  '',
].join('\n')

/** Replace (or insert) the manual redistributed-binary section, so `--check` detects drift. */
function ensureRedistributedSection(content) {
  const headingIdx = content.indexOf(REDISTRIBUTED_HEADING)
  if (headingIdx === -1) {
    const anchor = '## Dependency Licenses'
    const idx = content.indexOf(anchor)
    if (idx === -1) return content
    return content.slice(0, idx) + REDISTRIBUTED_SECTION + '\n' + content.slice(idx)
  }
  const nextIdx = content.indexOf('\n## ', headingIdx + REDISTRIBUTED_HEADING.length)
  const end = nextIdx === -1 ? content.length : nextIdx + 1
  return content.slice(0, headingIdx) + REDISTRIBUTED_SECTION + '\n' + content.slice(end)
}

function fetchLicenses() {
  // quick 261007-fsa (licensing drift fix): on pnpm 12 a root-level
  // `pnpm licenses list --json --prod` enumerates ONLY the ROOT project's own
  // dependencies (4 rows) — the workspace-enumeration behavior of pnpm 11 is
  // gone, which under-enumerated THIRD_PARTY_NOTICES.md/docs/LICENSE_AUDIT.md
  // by ~800 rows and made the CI drift-gate permanently red.
  // Fix: enumerate EACH workspace package (pnpm-workspace.yaml `packages/*`)
  // plus the root itself, and MERGE into the single aggregate map the
  // downstream renderers expect ({license: [{name, versions[], homepage,
  // author}]}), deduping by package name and UNIONING versions (sorted —
  // byte-stable output for the drift gate).
  const dirs = [
    ROOT,
    ...fs
      .readdirSync(path.join(ROOT, 'packages'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(ROOT, 'packages', d.name, 'package.json')))
      .map((d) => path.join(ROOT, 'packages', d.name)),
  ]
  const merged = {} // license → Map(pkgName → {name, homepage, author, versions:Set})
  for (const dir of dirs) {
    let raw
    try {
      raw = execSync('pnpm licenses list --json --prod', {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      console.error(`Failed to run \`pnpm licenses list --json --prod\` in ${path.relative(ROOT, dir) || '.'}:`)
      console.error((e.stderr || '') + (e.stdout || ''))
      process.exit(1)
    }
    const parsed = JSON.parse(raw)
    for (const [license, pkgs] of Object.entries(parsed)) {
      for (const pkg of pkgs) {
        if (!merged[license]) merged[license] = new Map()
        const entry = merged[license].get(pkg.name)
        if (entry) {
          for (const v of pkg.versions || []) entry.versions.add(v)
          if (!entry.homepage && pkg.homepage) entry.homepage = pkg.homepage
          if ((!entry.author || entry.author === '—') && pkg.author) entry.author = pkg.author
        } else {
          merged[license].set(pkg.name, {
            name: pkg.name || '—',
            homepage: pkg.homepage || null,
            author: pkg.author || null,
            versions: new Set(pkg.versions || []),
          })
        }
      }
    }
  }
  // Re-shape to the pnpm-aggregate form the renderers consume, with the
  // versions arrays sorted for byte-stable regenerations.
  const out = {}
  for (const [license, pkgs] of Object.entries(merged)) {
    out[license] = Array.from(pkgs.values()).map((p) => ({
      name: p.name,
      homepage: p.homepage || undefined,
      author: p.author || undefined,
      versions: Array.from(p.versions).sort(),
    }))
  }
  return out
}

/**
 * Derive a stable "generated at" timestamp from the last commit that touched
 * `pnpm-lock.yaml`. This makes the audit file byte-stable across regenerations
 * (the CI drift-gate requires `git diff --exit-code docs/LICENSE_AUDIT.md` to
 * be clean after re-running this script) — the timestamp only changes when
 * the dependency tree actually changes, not on every run.
 *
 * Two-repo correction (quick 260921): in the PUBLIC snapshot repo every sync
 * commit touches pnpm-lock.yaml, so `git log` returns the snapshot commit's
 * timestamp (different on every release) and the drift gate false-fails. The
 * snapshot commit message embeds the SOURCE dev sha (`sync from dev <sha>`),
 * so when HEAD is a sync commit we resolve the timestamp from that source sha
 * instead — falling back to the plain git log on the dev repo itself.
 */
function stableGeneratedAt() {
  try {
    // Snapshot commit? Extract the embedded source sha from the message.
    const subject = execSync('git log -1 --format=%s', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const syncMatch = subject.match(/sync from dev ([0-9a-f]{7,40})/);
    if (syncMatch) {
      const devSha = syncMatch[1];
      try {
        return execSync(
          `git log -1 --format=%cI ${JSON.stringify(devSha)} -- pnpm-lock.yaml`,
          { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        ).trim();
      } catch {
        // Source sha not present in this clone's history — epoch fallback
        // keeps the gate deterministic (it only holds for dev-side commits).
        return '1970-01-01T00:00:00Z';
      }
    }
    return execSync('git log -1 --format=%cI -- pnpm-lock.yaml', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    // Not a git repo or no commits yet — fall back to a fixed epoch so the
    // output is still stable across runs (the drift-gate is a no-op in that
    // environment anyway).
    return '1970-01-01T00:00:00Z'
  }
}

function buildDependencyTableRows(licenses) {
  // Returns rows: [{ license, name, versions, homepage }]
  const rows = []
  for (const [license, pkgs] of Object.entries(licenses)) {
    for (const pkg of pkgs) {
      rows.push({
        license,
        name: pkg.name || '—',
        versions: (pkg.versions || []).join(', ') || '—',
        homepage: pkg.homepage || '—',
      })
    }
  }
  rows.sort((a, b) => a.license.localeCompare(b.license) || a.name.localeCompare(b.name))
  return rows
}

function buildAuditRows(licenses) {
  // Full enumeration table with Author column (License | Package | Version(s) | Homepage | Author)
  const rows = []
  for (const [license, pkgs] of Object.entries(licenses)) {
    for (const pkg of pkgs) {
      rows.push({
        license,
        name: pkg.name || '—',
        versions: (pkg.versions || []).join(', ') || '—',
        homepage: pkg.homepage || '—',
        author: pkg.author || '—',
      })
    }
  }
  rows.sort((a, b) => a.license.localeCompare(b.license) || a.name.localeCompare(b.name))
  return rows
}

function renderNoticeTable(rows) {
  const lines = [
    '| License | Package | Version(s) | Homepage |',
    '|---------|---------|------------|----------|',
  ]
  for (const r of rows) {
    lines.push(`| ${r.license} | ${r.name} | ${r.versions} | ${r.homepage} |`)
  }
  return lines.join('\n')
}

function renderAuditFile(rows, total, generatedAt) {
  const lines = []
  lines.push('# License Audit (SPDX Report)')
  lines.push('')
  lines.push(`**Generated:** ${generatedAt}`)
  lines.push('**Command:** `pnpm licenses list --json --prod`')
  lines.push(`**Total packages:** ${total}`)
  lines.push('')
  lines.push('> Full enumeration of every production dependency in the pnpm workspace,')
  lines.push('> grouped by license ID. A defensible audit names each dependency, not')
  lines.push('> just counts. Regenerate with `node scripts/generate-notices.cjs`; the CI')
  lines.push('> drift-gate (`license-policy-check` job) fails if the committed file is')
  lines.push('> stale relative to the dependency tree.')
  lines.push('')
  lines.push('Non-standard dependency licenses (weak copyleft, dual-licensed,')
  lines.push('misdetected SPDX strings) are justified in')
  lines.push('[`docs/LICENSE_JUSTIFICATIONS.md`](LICENSE_JUSTIFICATIONS.md).')
  lines.push('')
  lines.push('## Redistributed binary components (not npm packages)')
  lines.push('')
  lines.push('The desktop bundles (`.deb`, AppImage, the Windows NSIS installer and')
  lines.push('the macOS dmg/apps) redistribute PostgreSQL 19.0, pgvector 0.8.7 and')
  lines.push('Node.js 26.13.1; the Linux artifacts add the jammy compatibility')
  lines.push('libraries, the Windows installer adds the Microsoft Visual C++ runtime')
  lines.push('DLLs and the Microsoft Edge WebView2 Runtime offline installer, and the')
  lines.push('macOS dmg/apps redistribute the EDB PostgreSQL 19.0-3 macOS binaries,')
  lines.push('pgvector built from pinned v0.8.7 source, the Node.js darwin runtime,')
  lines.push('the sharp darwin binaries (with their LGPL libvips libraries) and —')
  lines.push('arm64 only — the lancedb and onnxruntime darwin binaries (macOS x64')
  lines.push('does not ship onnxruntime or')
  lines.push('lancedb). They are not npm packages, so the table below cannot')
  lines.push('enumerate them; versions, licenses and source URLs are recorded in the')
  lines.push('"Redistributed binary components" section of')
  lines.push('[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).')
  lines.push('')
  lines.push('| License | Package | Version(s) | Homepage | Author |')
  lines.push('|---------|---------|------------|----------|--------|')
  for (const r of rows) {
    lines.push(`| ${r.license} | ${r.name} | ${r.versions} | ${r.homepage} | ${r.author} |`)
  }
  lines.push('')
  lines.push('## Footnote: `Unknown` licenses')
  lines.push('')
  lines.push('`pnpm licenses list` reports `Unknown` for packages whose license is')
  lines.push('detected from a shipped file (LICENSE or README) rather than the `package.json` field. The')
  lines.push('actual licenses (detected by `license-checker-rseidelsohn`) are:')
  lines.push('')
  lines.push('| Package | Actual license |')
  lines.push('|---------|-----------------|')
  for (const f of UNKNOWN_FOOTNOTES) {
    lines.push(`| ${f.name} | ${f.actual} |`)
  }
  lines.push('')
  return lines.join('\n')
}

function updateNotices(rows, total) {
  const content = ensureRedistributedSection(fs.readFileSync(NOTICE_FILE, 'utf8'))
  const updated = composeNotices(content, rows)
  if (updated === null) {
    console.error(`Sentinel markers not found in ${NOTICE_FILE}`)
    console.error(`Expected:\n${BEGIN}\n...\n${END}`)
    console.error('The manual narrative sections must be preserved; only the')
    console.error('auto-generated dependency list between the sentinels is replaced.')
    process.exit(1)
  }

  fs.writeFileSync(NOTICE_FILE, updated)
  console.log(`Regenerated dependency table in THIRD_PARTY_NOTICES.md (${total} packages)`)
}

function writeAudit(rows, total, generatedAt) {
  const auditDir = path.dirname(AUDIT_FILE)
  if (!fs.existsSync(auditDir)) fs.mkdirSync(auditDir, { recursive: true })
  const body = renderAuditFile(rows, total, generatedAt)
  fs.writeFileSync(AUDIT_FILE, body)
  console.log(`Regenerated SPDX report in docs/LICENSE_AUDIT.md (${total} packages)`)
}

/**
 * Compose the expected THIRD_PARTY_NOTICES.md content without writing.
 * Returns null when the sentinel markers are absent/malformed.
 */
function composeNotices(content, rows) {
  const beginIdx = content.indexOf(BEGIN)
  const endIdx = content.indexOf(END)
  if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) return null
  return (
    content.slice(0, beginIdx + BEGIN.length) +
    '\n' +
    renderNoticeTable(rows) +
    '\n' +
    content.slice(endIdx)
  )
}

const GENERATED_LINE = '**Generated:**'

/** Drop the git-derived `**Generated:**` line so only content drift counts. */
function stripGeneratedLine(text) {
  return text
    .split('\n')
    .filter((line) => !line.startsWith(GENERATED_LINE))
    .join('\n')
}

/**
 * `--check` mode: compare the artifacts that would be generated against the
 * ones on disk, writing nothing (T-254-02). Exits 1 naming the drifted file
 * and the regeneration command.
 */
function checkArtifacts(noticeRows, auditRows, total, generatedAt) {
  const drifted = []

  const currentNotices = fs.readFileSync(NOTICE_FILE, 'utf8')
  // Normalize the manual redistributed-binary section first, exactly as
  // updateNotices does: otherwise drift inside that section (outside the
  // sentinels) is invisible to --check (WR-06).
  const expectedNotices = composeNotices(ensureRedistributedSection(currentNotices), noticeRows)
  if (expectedNotices === null) {
    console.error(`Sentinel markers not found in ${NOTICE_FILE}`)
    console.error(`Expected:\n${BEGIN}\n...\n${END}`)
    process.exit(1)
  }
  if (currentNotices !== expectedNotices) drifted.push('THIRD_PARTY_NOTICES.md')

  const currentAudit = fs.readFileSync(AUDIT_FILE, 'utf8')
  const expectedAudit = renderAuditFile(auditRows, total, generatedAt)
  if (stripGeneratedLine(currentAudit) !== stripGeneratedLine(expectedAudit)) {
    drifted.push('docs/LICENSE_AUDIT.md')
  }

  if (drifted.length) {
    for (const file of drifted) {
      console.error(`✗ ${file}: stale relative to the dependency tree`)
    }
    console.error('Regenerate and commit them with: node scripts/generate-notices.cjs')
    process.exit(1)
  }

  console.log(
    `✓ notices drift: THIRD_PARTY_NOTICES.md and docs/LICENSE_AUDIT.md are up to date (${total} packages)`
  )
}

/**
 * Self-test for the `--check` normalization (WR-06): an edited manual
 * redistributed-binary section must compare unequal, while a canonical file
 * must compare equal. Pure string work, no pnpm or git.
 */
function selfTest() {
  const rows = [
    { license: 'MIT', name: 'pkg', versions: '1.0.0', homepage: 'https://example.test/' },
  ]
  const driftedNotices = [
    REDISTRIBUTED_HEADING,
    '',
    'stale redistributed component entry',
    '',
    '## Dependency Licenses',
    '',
    BEGIN,
    '| stale |',
    END,
    '',
  ].join('\n')
  const expectedDrifted = composeNotices(ensureRedistributedSection(driftedNotices), rows)
  if (expectedDrifted === null) {
    console.error('self-test: sentinel markers were not found')
    return 1
  }
  if (driftedNotices === expectedDrifted) {
    console.error('self-test: manual redistributed-section drift was not detected')
    return 1
  }
  const currentNotices = `${REDISTRIBUTED_SECTION}\n## Dependency Licenses\n\n${BEGIN}\n${renderNoticeTable(rows)}\n${END}\n`
  const expectedCurrent = composeNotices(ensureRedistributedSection(currentNotices), rows)
  if (currentNotices !== expectedCurrent) {
    console.error('self-test: a current notices file was reported as drifted')
    return 1
  }
  console.log('generate-notices self-test: OK')
  return 0
}

function main() {
  if (process.argv.includes('--self-test')) {
    process.exitCode = selfTest()
    return
  }
  const checkMode = process.argv.includes('--check')
  const generatedAt = stableGeneratedAt()
  const licenses = fetchLicenses()
  const total = Object.values(licenses).flat().length
  const noticeRows = buildDependencyTableRows(licenses)
  const auditRows = buildAuditRows(licenses)

  if (checkMode) {
    checkArtifacts(noticeRows, auditRows, total, generatedAt)
    return
  }

  updateNotices(noticeRows, total)
  writeAudit(auditRows, total, generatedAt)
  console.log(`\nDone. ${total} production dependencies enumerated.`)
}

if (require.main === module) {
  main()
}
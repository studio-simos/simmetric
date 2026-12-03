// @ts-nocheck
/**
 * Phase 174 acceptance criteria — Nyquist validation gap fill (ARCHIVAL).
 *
 * Phase 174 is a docs-only evaluation phase (FEAT-01 document text edit +
 * re-index → SHIP v1.6; FEAT-02 formal MCP-in-chat logic fix → DESCOPE).
 * The PLAN's acceptance criteria were grep-verifiable string/line checks
 * against the two evaluation docs, the then-live STATE.md/REQUIREMENTS.md,
 * and the cited code lines.
 *
 * The phase is CLOSED: the live planning files now describe later milestones,
 * and later refactors moved the cited symbols and shifted every line number.
 * The suite was therefore re-based on the durable record (2026-10-25):
 * citations resolve by construct (in-file where it stayed, repo-wide where it
 * moved), and the close is read from the milestone archive
 * (.planning/milestones/v1.5-phases/174-…/174-01-VERIFICATION.md and
 * .planning/milestones/v1.5-REQUIREMENTS.md). It still CAN FAIL if a
 * deliverable disappears or the archived close drifts from the docs.
 *
 * Publication boundary (Phase 181): the two evaluation docs are internal and
 * excluded from the repo, so a clean checkout (CI) has neither. Their
 * assertions then report SKIP (loud, never silent); in a local audit copy,
 * where the docs exist, every assertion runs and can fail.
 *
 * Standalone + jest-compatible: `node scripts/phase174-acceptance.test.cjs`
 * runs the assertions via node `assert` and exits 0/1; jest picks it up
 * because the file defines `test()` wrappers when describe/it are present.
 *
 * Requirements covered: FEAT-01, FEAT-02 (evaluation, not implementation).
 * Source of truth: 174-01-PLAN.md acceptance_criteria + must_haves truths.
 */

const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { execSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')

// Publication boundary (Phase 181): the two FEAT evaluation docs are internal
// process artifacts excluded from the repo (.gitignore), so a clean checkout —
// CI included — never has them. A missing INTERNAL doc is therefore a loud
// SKIP, not a failure (the runner's header asks pinning suites to gate
// themselves this way); any other missing file stays a hard error. Locally,
// where the audit copies exist, every assertion still runs and can fail.
const INTERNAL_DOCS = new Set([
  'docs/FEAT-01-EVALUATION.md',
  'docs/FEAT-02-EVALUATION.md',
])
const ABSENT_INTERNAL = Symbol('absent-internal-doc')
const absentInternal = (rel) =>
  Object.assign(new Error('internal artifact not published: ' + rel), { [ABSENT_INTERNAL]: true })

// `.planning/` is excluded from the publication snapshot, so the archived
// v1.5 phase records do not exist there. Their absence is the same loud SKIP
// as an internal doc: the code-citation assertions still run, the archive
// assertions do not apply to a tree that never publishes the archive.
const PLANNING_ABSENT = !fs.existsSync(path.join(ROOT, '.planning'))
const isPlanningPath = (rel) => rel === '.planning' || rel.startsWith('.planning/')
const absentHere = (rel) =>
  INTERNAL_DOCS.has(rel) || (PLANNING_ABSENT && isPlanningPath(rel))

const read = (rel) => {
  const file = path.join(ROOT, rel)
  if (!fs.existsSync(file) && absentHere(rel)) throw absentInternal(rel)
  return fs.readFileSync(file, 'utf8')
}

// grep a file for a regex; return matching lines (array). Errors if file missing.
function grep(rel, pattern, flags) {
  const file = path.join(ROOT, rel)
  if (!fs.existsSync(file)) {
    if (absentHere(rel)) throw absentInternal(rel)
    return []
  }
  const content = read(rel)
  const lines = content.split('\n')
  const re = new RegExp(pattern, flags || '')
  return lines.filter((l) => re.test(l))
}

// Phase 174 is CLOSED and archived: its STATE.md feature rows and its
// README/REQUIREMENTS wiring now live in the milestone archive, because the
// live planning files describe a later milestone. The evaluation docs are
// historical and their line-pinned code citations were invalidated by later
// refactors. This suite therefore checks two durable things:
//
//   1. the cited CONSTRUCT still exists (in the cited file where it stayed,
//      anywhere under packages/*/src where it moved) — a line number is not a
//      contract;
//   2. the phase CLOSE is recorded in the archive, not in today's STATE.md.
const ARCHIVE_DIR = '.planning/milestones/v1.5-phases/174-deferred-product-features-evaluation'
const ARCHIVE_VERIFICATION = ARCHIVE_DIR + '/174-01-VERIFICATION.md'
const ARCHIVE_REQUIREMENTS = '.planning/milestones/v1.5-REQUIREMENTS.md'

// Verify a cited file contains the expected substring anywhere (not at a
// frozen line — code moves).
function fileContains(rel, expected) {
  if (!fs.existsSync(path.join(ROOT, rel))) return false
  return read(rel).includes(expected)
}

// Verify the construct exists somewhere in production source. Skips
// __tests__/ and generated output so a test fixture cannot satisfy a citation.
function repoContains(expected) {
  const roots = fs
    .readdirSync(path.join(ROOT, 'packages'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(ROOT, 'packages', e.name, 'src'))
    .filter((dir) => fs.existsSync(dir))
  const stack = [...roots]
  while (stack.length) {
    const dir = stack.pop()
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue
        stack.push(full)
      } else if (entry.isFile()) {
        try {
          if (fs.readFileSync(full, 'utf8').includes(expected)) return true
        } catch {
          /* binary/unreadable */
        }
      }
    }
  }
  return false
}

const tests = [
  // ---- FEAT-01: docs/FEAT-01-EVALUATION.md ----
  [
    'FEAT-01: docs/FEAT-01-EVALUATION.md exists',
    () => {
      // read() throws the SKIP sentinel when the internal doc is absent.
      read('docs/FEAT-01-EVALUATION.md')
    },
  ],
  [
    'FEAT-01: all 7 skeleton section headers present',
    () => {
      const doc = read('docs/FEAT-01-EVALUATION.md')
      const required = [
        '## Context',
        '## Effort',
        '## Affected Packages',
        '## Migration Impact',
        '## User Value',
        '## Risk',
        '## Recommendation',
      ]
      for (const h of required) {
        const re = new RegExp('^' + h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm')
        assert.ok(re.test(doc), 'missing section header: ' + h)
      }
    },
  ],
  [
    'FEAT-01: D-01 effort line at line start (T-shirt + day-range bracket)',
    () => {
      const matches = grep('docs/FEAT-01-EVALUATION.md', '^\\*\\*(S|M|L|XL) — [0-9]+-[0-9]+ days\\*\\*')
      assert.ok(matches.length >= 1, 'no D-01 effort line at line start; got: ' + JSON.stringify(matches))
    },
  ],
  [
    'FEAT-01: exactly one D-02 recommendation (SHIP v1.6 / DEFER v2.0 / DESCOPE)',
    () => {
      const matches = grep('docs/FEAT-01-EVALUATION.md', '^\\*\\*(SHIP v1\\.6|DEFER v2\\.0|DESCOPE)\\*\\*')
      assert.strictEqual(matches.length, 1, 'expected exactly 1 recommendation line, got ' + matches.length)
    },
  ],
  [
    'FEAT-01: footer contains Requirement: FEAT-01 (D-02)',
    () => {
      const matches = grep('docs/FEAT-01-EVALUATION.md', 'Requirement: FEAT-01 \\(D-02\\)')
      assert.ok(matches.length >= 1, 'footer missing')
    },
  ],
  [
    'FEAT-01: cited route GET /:documentId/text is real',
    () => {
      assert.ok(fileContains('packages/server/src/routes/documents.ts', '/:documentId/text'), 'documents.ts no longer declares /:documentId/text')
    },
  ],
  [
    'FEAT-01: cited route POST /reindex-documents is real',
    () => {
      assert.ok(fileContains('packages/server/src/routes/system.ts', '/reindex-documents'), 'system.ts no longer declares /reindex-documents')
    },
  ],
  [
    'FEAT-01: cited route POST /ingest/reembed is real',
    () => {
      assert.ok(fileContains('packages/collector/src/routes/ingest.ts', '/ingest/reembed'), 'ingest.ts no longer declares /ingest/reembed')
    },
  ],
  [
    'FEAT-01: cited body-only edit precedent is real',
    () => {
      assert.ok(fileContains('packages/server/src/routes/archivePages.ts', '/:archiveId/pages/:slug'), 'archivePages.ts no longer declares the page edit route')
    },
  ],
  [
    'FEAT-01: at least 3 distinct file:line citations present in the doc',
    () => {
      const doc = read('docs/FEAT-01-EVALUATION.md')
      // Count distinct package file:line citations like documents.ts:423
      const cites = doc.match(/(?:documents|system|ingest|archivePages|uploads|mcp|chat|skills|mcpClient|API)\.(?:ts|md):\d+/g) || []
      const distinct = new Set(cites)
      assert.ok(distinct.size >= 3, 'expected >=3 distinct file:line citations, got ' + distinct.size + ': ' + JSON.stringify([...distinct]))
    },
  ],
  [
    'FEAT-01: prose outside tables <= ~500 words (budget D-04)',
    () => {
      const doc = read('docs/FEAT-01-EVALUATION.md')
      const nonTable = doc.split('\n').filter((l) => !/^\s*\|/.test(l)).join('\n')
      const words = nonTable.split(/\s+/).filter(Boolean).length
      assert.ok(words <= 600, 'prose word count ' + words + ' exceeds ~500 budget (600 hard cap)')
    },
  ],

  // ---- FEAT-02: docs/FEAT-02-EVALUATION.md ----
  [
    'FEAT-02: docs/FEAT-02-EVALUATION.md exists',
    () => {
      // read() throws the SKIP sentinel when the internal doc is absent.
      read('docs/FEAT-02-EVALUATION.md')
    },
  ],
  [
    'FEAT-02: all 7 skeleton section headers present',
    () => {
      const doc = read('docs/FEAT-02-EVALUATION.md')
      const required = [
        '## Context',
        '## Effort',
        '## Affected Packages',
        '## Migration Impact',
        '## User Value',
        '## Risk',
        '## Recommendation',
      ]
      for (const h of required) {
        const re = new RegExp('^' + h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'm')
        assert.ok(re.test(doc), 'missing section header: ' + h)
      }
    },
  ],
  [
    'FEAT-02: Root Cause section present (ROADMAP success criterion 2)',
    () => {
      const matches = grep('docs/FEAT-02-EVALUATION.md', 'root cause', 'i')
      assert.ok(matches.length >= 1, 'no root-cause section/heading found')
    },
  ],
  [
    'FEAT-02: cites Phase 75 audit + git-recovery source',
    () => {
      const doc = read('docs/FEAT-02-EVALUATION.md')
      assert.ok(/6c3dbaab/.test(doc), 'does not reference git commit 6c3dbaab (audit deletion)')
      assert.ok(/git show 6c3dbaab\^:docs\/mcp-in-chat\.md/.test(doc), 'does not cite the git-recovery command')
    },
  ],
  [
    'FEAT-02: addresses both deletions (mcp-in-chat.md 6c3dbaab, CLAUDE.md f5c9bb46)',
    () => {
      const doc = read('docs/FEAT-02-EVALUATION.md')
      assert.ok(/6c3dbaab/.test(doc), 'does not address docs/mcp-in-chat.md deletion (6c3dbaab)')
      assert.ok(/f5c9bb46/.test(doc), 'does not address packages/server/CLAUDE.md deletion (f5c9bb46)')
    },
  ],
  [
    'FEAT-02: assesses Phase 150 hardening (MCP_API_KEY / per-session SSE / getMCPToolsForWorkspace)',
    () => {
      const doc = read('docs/FEAT-02-EVALUATION.md')
      const hits = ['MCP_API_KEY', 'per-session SSE', 'getMCPToolsForWorkspace'].filter((k) => doc.includes(k))
      assert.ok(hits.length >= 1, 'no Phase 150 hardening signal found; expected at least one of MCP_API_KEY/per-session SSE/getMCPToolsForWorkspace')
    },
  ],
  [
    'FEAT-02: D-01 effort line at line start',
    () => {
      const matches = grep('docs/FEAT-02-EVALUATION.md', '^\\*\\*(S|M|L|XL) — [0-9]+-[0-9]+ days\\*\\*')
      assert.ok(matches.length >= 1, 'no D-01 effort line at line start; got: ' + JSON.stringify(matches))
    },
  ],
  [
    'FEAT-02: exactly one D-02 recommendation',
    () => {
      const matches = grep('docs/FEAT-02-EVALUATION.md', '^\\*\\*(SHIP v1\\.6|DEFER v2\\.0|DESCOPE)\\*\\*')
      assert.strictEqual(matches.length, 1, 'expected exactly 1 recommendation line, got ' + matches.length)
    },
  ],
  [
    'FEAT-02: footer contains Requirement: FEAT-02 (D-02)',
    () => {
      const matches = grep('docs/FEAT-02-EVALUATION.md', 'Requirement: FEAT-02 \\(D-02\\)')
      assert.ok(matches.length >= 1, 'footer missing')
    },
  ],
  [
    'FEAT-02: cited resolveSkillsForChat is real',
    () => {
      assert.ok(repoContains('resolveSkillsForChat'), 'resolveSkillsForChat no longer exists in packages/*/src')
    },
  ],
  [
    'FEAT-02: cited getMCPToolsForWorkspace is real',
    () => {
      assert.ok(repoContains('getMCPToolsForWorkspace'), 'getMCPToolsForWorkspace no longer exists in packages/*/src')
    },
  ],
  [
    'FEAT-02: cited skill registration mcp_${connection.id}_${tool.name} is real',
    () => {
      assert.ok(repoContains('mcp_${connection.id}_${tool.name}'), 'the UUID-prefix skill registration no longer exists in packages/*/src')
    },
  ],
  [
    'FEAT-02: cited const mcpSources is real',
    () => {
      assert.ok(repoContains('const mcpSources'), 'const mcpSources no longer exists in packages/*/src')
    },
  ],
  [
    'FEAT-02: at least 3 distinct file:line citations present in the doc',
    () => {
      const doc = read('docs/FEAT-02-EVALUATION.md')
      const cites = doc.match(/(?:documents|system|ingest|archivePages|uploads|mcp|chat|skills|mcpClient|API)\.(?:ts|md):\d+/g) || []
      const distinct = new Set(cites)
      assert.ok(distinct.size >= 3, 'expected >=3 distinct file:line citations, got ' + distinct.size + ': ' + JSON.stringify([...distinct]))
    },
  ],
  [
    'FEAT-02: prose outside tables <= ~500 words (budget D-04)',
    () => {
      const doc = read('docs/FEAT-02-EVALUATION.md')
      const nonTable = doc.split('\n').filter((l) => !/^\s*\|/.test(l)).join('\n')
      const words = nonTable.split(/\s+/).filter(Boolean).length
      assert.ok(words <= 600, 'prose word count ' + words + ' exceeds ~500 budget (600 hard cap)')
    },
  ],

  // ---- Task 3: STATE.md + REQUIREMENTS.md binding (D-02) ----
  [
    'archive: FEAT-01 close recorded and matches doc recommendation',
    () => {
      const verification = read(ARCHIVE_VERIFICATION)
      assert.ok(/FEAT-01[^\n]*SHIP v1\.6/.test(verification), 'verification does not record FEAT-01 as SHIP v1.6')
      const doc = read('docs/FEAT-01-EVALUATION.md')
      const rec = (doc.match(/\*\*(SHIP v1\.6|DEFER v2\.0|DESCOPE)\*\*/) || [])[0]
      assert.ok(rec, 'no recommendation found in FEAT-01 doc')
      const token = rec.replace(/\*\*/g, '')
      assert.ok(verification.includes(token), 'archive close does not match doc recommendation "' + token + '"')
    },
  ],
  [
    'archive: FEAT-02 close recorded and matches doc recommendation',
    () => {
      const verification = read(ARCHIVE_VERIFICATION)
      assert.ok(/FEAT-02[^\n]*DESCOPE/.test(verification), 'verification does not record FEAT-02 as DESCOPE')
      const doc = read('docs/FEAT-02-EVALUATION.md')
      const rec = (doc.match(/\*\*(SHIP v1\.6|DEFER v2\.0|DESCOPE)\*\*/) || [])[0]
      assert.ok(rec, 'no recommendation found in FEAT-02 doc')
      const token = rec.replace(/\*\*/g, '')
      assert.ok(verification.includes(token), 'archive close does not match doc recommendation "' + token + '"')
    },
  ],
  [
    'archive: Deferred At preserved as v0.13 close',
    () => {
      assert.ok(/v0\.13 close/.test(read(ARCHIVE_VERIFICATION)), 'verification does not record the preserved v0.13 close')
    },
  ],
  [
    'archive: FEAT-03 and FEAT-04 recorded untouched (still open)',
    () => {
      const verification = read(ARCHIVE_VERIFICATION)
      assert.ok(/FEAT-03/.test(verification), 'verification does not mention FEAT-03')
      assert.ok(/FEAT-04/.test(verification), 'verification does not mention FEAT-04')
      assert.ok(/FEAT-03[^\n]*open/.test(verification), 'verification does not record FEAT-03 as open')
      assert.ok(/FEAT-04[^\n]*open/.test(verification), 'verification does not record FEAT-04 as open')
    },
  ],
  [
    'archive requirements: FEAT-01/FEAT-02 evaluation rows checked [x]',
    () => {
      const req = read(ARCHIVE_REQUIREMENTS)
      assert.ok(/\[x\] \*\*FEAT-01\*\*/.test(req), 'FEAT-01 evaluation row not checked [x]')
      assert.ok(/\[x\] \*\*FEAT-02\*\*/.test(req), 'FEAT-02 evaluation row not checked [x]')
    },
  ],
  [
    'archive requirements: FEAT-01-IMPL row carries decided target (v1.6 decided / descoped)',
    () => {
      const req = read(ARCHIVE_REQUIREMENTS)
      assert.ok(/FEAT-01-IMPL.*decided by Phase 174|FEAT-01-IMPL.*descoped/.test(req), 'FEAT-01-IMPL row not updated with decided target')
    },
  ],
  [
    'archive requirements: FEAT-02-IMPL row carries decided target (v2.0 decided / descoped)',
    () => {
      const req = read(ARCHIVE_REQUIREMENTS)
      assert.ok(/FEAT-02-IMPL.*decided by Phase 174|FEAT-02-IMPL.*descoped/.test(req), 'FEAT-02-IMPL row not updated with decided target')
    },
  ],
  [
    'archive requirements:traceability rows read Complete for FEAT-01 and FEAT-02',
    () => {
      const req = read(ARCHIVE_REQUIREMENTS)
      assert.ok(/^\| FEAT-01 \| Phase 174 \| Complete \|/m.test(req), 'FEAT-01 traceability row not Complete')
      assert.ok(/^\| FEAT-02 \| Phase 174 \| Complete \|/m.test(req), 'FEAT-02 traceability row not Complete')
    },
  ],
  [
    'archive requirements: FEAT-01-IMPL target consistent with doc recommendation (SHIP v1.6 → v1.6)',
    () => {
      const req = read(ARCHIVE_REQUIREMENTS)
      const doc = read('docs/FEAT-01-EVALUATION.md')
      if (/SHIP v1\.6/.test(doc)) {
        assert.ok(/FEAT-01-IMPL.*v1\.6.*decided by Phase 174/.test(req), 'doc says SHIP v1.6 but REQUIREMENTS.md FEAT-01-IMPL does not target v1.6')
      }
    },
  ],
  [
    'archive requirements: FEAT-02-IMPL target consistent with doc recommendation (DESCOPE → descoped)',
    () => {
      const req = read(ARCHIVE_REQUIREMENTS)
      const doc = read('docs/FEAT-02-EVALUATION.md')
      if (/DESCOPE/.test(doc)) {
        assert.ok(/FEAT-02-IMPL.*descoped.*Phase 174/.test(req), 'doc says DESCOPE but REQUIREMENTS.md FEAT-02-IMPL not marked descoped')
      }
    },
  ],
]

// jest-compatible path
if (typeof describe === 'function' && typeof it === 'function') {
  describe('phase174-acceptance', () => {
    for (const [name, fn] of tests) {
      it(name, () => {
        try {
          fn()
        } catch (e) {
          if (e && e[ABSENT_INTERNAL]) {
            console.log('  - SKIP (internal doc absent):', name)
            return
          }
          throw e
        }
      })
    }
  })
}

// Standalone path: `node scripts/phase174-acceptance.test.cjs`
if (require.main === module) {
  let passed = 0
  let skipped = 0
  let failed = 0
  for (const [name, fn] of tests) {
    try {
      fn()
      console.log('  \u221A', name)
      passed++
    } catch (e) {
      if (e && e[ABSENT_INTERNAL]) {
        console.log('  - SKIP (internal doc absent):', name)
        skipped++
        continue
      }
      console.error('  \u2717', name)
      console.error('   ', e.message)
      failed++
    }
  }
  console.log('\n' + passed + ' passed, ' + skipped + ' skipped, ' + failed + ' failed')
  process.exit(failed === 0 ? 0 : 1)
}
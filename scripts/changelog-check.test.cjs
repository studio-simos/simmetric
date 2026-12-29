// @ts-nocheck
/**
 * Tests for scripts/changelog-check.cjs (Phase 173, CL-01 / D-01 / D-02 / D-03).
 *
 * Standalone + jest-compatible: `node scripts/changelog-check.test.cjs` runs the
 * assertions via the node `assert` module and exits 0/1; jest can also pick it
 * up because the file defines `test()` wrappers when `describe`/`it` are present.
 *
 * Stubs `fs.readFileSync` (for CHANGELOG.md) + `child_process.execSync` (for
 * `git diff --name-only`) via the require-cache-clear + injection pattern from
 * `version-check.test.cjs`. The stub passes through to the real methods for any
 * file/command that is NOT the stubbed target so Node's require() can still
 * load the script under test. Scenarios set/clear `GITHUB_BASE_REF`,
 * `CHANGELOG_BASE_SHA` and `CHANGELOG_HEAD_SHA` around the `main()` call to
 * exercise the PR, explicit-range and fallback diff paths (D-02 / D-11).
 */

const assert = require('node:assert')

// Build a fresh module per scenario by clearing the require cache and injecting
// stubbed `fs.readFileSync` + `child_process.execSync`. Both must be stubbed:
// main() reads CHANGELOG.md via fs AND runs the git diff via execSync.
function makeScript(stubBuilder, extraOptions = {}) {
  const realFs = require('node:fs')
  const realCp = require('node:child_process')
  const orig = {
    readFileSync: realFs.readFileSync,
    execSync: realCp.execSync,
  }
  const stub = stubBuilder(orig)
  if (stub.readFileSync) realFs.readFileSync = stub.readFileSync
  if (stub.execSync) realCp.execSync = stub.execSync
  delete require.cache[require.resolve('./changelog-check.cjs')]
  let exitCode = null
  const origExit = process.exit
  process.exit = (code) => {
    exitCode = code
  }
  let mod
  let mainCode = null
  try {
    mod = require('./changelog-check.cjs')
    // Pin the dev behaviour: this suite tests the changelog rules, not whether
    // the current tree is a publication snapshot (that branch is a no-op).
    if (typeof mod.main === 'function') mainCode = mod.main({ publicationSnapshot: false, ...extraOptions })
  } finally {
    process.exit = origExit
    realFs.readFileSync = orig.readFileSync
    realCp.execSync = orig.execSync
  }
  return { mod, exitCode, mainCode }
}

// The script resolves CHANGELOG.md via path.resolve(__dirname,'..','CHANGELOG.md');
// we match by suffix. The execSync stub returns the fixture diff output for any
// `git diff --name-only` command (PR and explicit-range paths), records the
// command for range assertions, or throws when the fixture is null to simulate
// a git failure (fail-loud contract, T-173-02).
function stubFromMap(changelogFixture, diffFixture, capture, pkg = null) {
  return (orig) => ({
    readFileSync: (file, enc) => {
      if (file.endsWith('CHANGELOG.md')) {
        return changelogFixture
      }
      if (pkg !== null && file.endsWith('/package.json')) {
        return JSON.stringify({ version: pkg.headVersion })
      }
      return orig.readFileSync(file, enc)
    },
    execSync: (cmd, opt) => {
      if (cmd.startsWith('git diff --name-only')) {
        if (capture) capture.commands.push(cmd)
        if (diffFixture === null) {
          const err = new Error('fatal: bad revision in git diff')
          err.code = 128
          throw err
        }
        return diffFixture
      }
      if (cmd.startsWith('git merge-base ')) {
        if (pkg === null || !pkg.mergeBase) throw new Error('merge-base unavailable in fixture')
        return pkg.mergeBase + '\n'
      }
      if (cmd.startsWith('git show ') && cmd.endsWith(':package.json')) {
        if (pkg === null || pkg.baseVersion === null) throw new Error('base package.json unavailable')
        return JSON.stringify({ version: pkg.baseVersion })
      }
      return orig.execSync(cmd, opt)
    },
  })
}

// baseRef: string → PR context (GITHUB_BASE_REF set); null → push/fallback.
// env: extra environment overrides applied around the main() call (use null to
// clear a key). assertCapture: optional callback receiving `{ commands }`.
function scenario(
  name,
  changelogFixture,
  diffFixture,
  baseRef,
  expectedExit,
  extraOptions = {},
  env = {},
  assertCapture = null,
  pkg = null
) {
  return async () => {
    const tracked = ['GITHUB_BASE_REF', 'CHANGELOG_BASE_SHA', 'CHANGELOG_HEAD_SHA', 'CHANGELOG_LANGUAGE_ONLY']
    const saved = {}
    for (const key of tracked) saved[key] = process.env[key]
    delete process.env.CHANGELOG_BASE_SHA
    delete process.env.CHANGELOG_HEAD_SHA
    delete process.env.CHANGELOG_LANGUAGE_ONLY
    if (baseRef === null) {
      delete process.env.GITHUB_BASE_REF
    } else {
      process.env.GITHUB_BASE_REF = baseRef
    }
    for (const [key, value] of Object.entries(env)) {
      if (value === null || value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    try {
      const capture = { commands: [] }
      const { mainCode, exitCode } = makeScript(
        stubFromMap(changelogFixture, diffFixture, capture, pkg),
        extraOptions
      )
      const code = mainCode !== null ? mainCode : exitCode
      assert.strictEqual(
        code,
        expectedExit,
        name + ': expected exit ' + expectedExit + ', got ' + code
      )
      for (const cmd of capture.commands) {
        assert.ok(
          !cmd.includes('HEAD~1'),
          name + ': git command must never fall back to HEAD~1: ' + cmd
        )
      }
      if (typeof assertCapture === 'function') assertCapture(capture, name)
    } finally {
      for (const key of tracked) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    }
  }
}

// Fixture CHANGELOG strings — lifted from the real file's shapes (two-part
// `v1.4` headers, custom categories, `[Unreleased]` last-section case).
const FIXTURE = {
  // `[Unreleased]` with bullets + a two-part released header (current-file shape).
  withBullets: [
    '# Changelog',
    '',
    '---',
    '',
    '## [Unreleased]',
    '',
    '### Added',
    '- item one',
    '- item two',
    '',
    '---',
    '',
    '## [v1.4] — 2026-08-27 — Horizontal Scale (Redis Layer Completion)',
    '',
    '### Changed',
    '- thing',
    '',
  ].join('\n'),
  // Category headers only, ZERO bullets (D-01: headers do not count as content).
  emptyWithCategoryHeaders: [
    '## [Unreleased]',
    '',
    '### Added',
    '### Changed',
    '',
    '---',
    '',
    '## [v1.4] — 2026-08-27',
    '',
    '### Changed',
    '- thing',
    '',
  ].join('\n'),
  // `[Unreleased]` is the LAST section (no trailing `## [` delimiter) + empty (D-01 EOF).
  emptyLastSection: [
    '## [v1.4] — 2026-08-27',
    '',
    '### Changed',
    '- thing',
    '',
    '## [Unreleased]',
    '',
    '### Added',
    '',
  ].join('\n'),
  // Released header with no `v` prefix and no em-dash (D-03 violation).
  malformedHeader: [
    '## [Unreleased]',
    '',
    '### Added',
    '- item',
    '',
    '---',
    '',
    '## [1.4] 2026-08-27',
    '',
    '### Changed',
    '- thing',
    '',
  ].join('\n'),
  // Category not in the allowlist (D-03 violation).
  unknownCategory: [
    '## [Unreleased]',
    '',
    '### Added',
    '- item',
    '',
    '---',
    '',
    '## [v1.4] — 2026-08-27',
    '',
    '### Foo',
    '- thing',
    '',
  ].join('\n'),
  // Real current-file shape: two-part header + custom `Breaking changes` category (D-03).
  twoPartHeader: [
    '## [Unreleased]',
    '',
    '### Added',
    '- item',
    '',
    '---',
    '',
    '## [v1.4] — 2026-08-27 — Horizontal Scale (Redis Layer Completion)',
    '',
    '### Breaking changes — operator action required',
    '- breaking thing',
    '',
  ].join('\n'),
  // No `## [Unreleased]` header at all (D-03 violation).
  missingUnreleased: [
    '## [v1.4] — 2026-08-27',
    '',
    '### Changed',
    '- thing',
    '',
  ].join('\n'),
  // Language gate: Italian narrative prose in [Unreleased] → exit 1.
  italianUnreleased: [
    '## [Unreleased]',
    '',
    '### Fixed',
    '- **Rimosso il flag legacy e corretto il messaggio di errore**. La chiave è stata aggiornata.',
    '',
  ].join('\n'),
  // Language gate control: the same entry written in English → exit 0.
  englishUnreleased: [
    '## [Unreleased]',
    '',
    '### Fixed',
    '- **Removed the legacy flag and fixed the error message**. The key was updated.',
    '',
  ].join('\n'),
  // Language gate exemption: Italian only inside backticks / guillemets
  // (literal UI string quoted verbatim) → exit 0.
  italianQuotedOnly: [
    '## [Unreleased]',
    '',
    '### Fixed',
    '- Removed the «Verificato il {data}» label and the `rimosso` helper.',
    '',
  ].join('\n'),
  // Language gate: Italian prose in a RELEASED section (whole-file scan) → exit 1.
  italianReleased: [
    '## [Unreleased]',
    '',
    '## [v1.4] — 2026-08-27',
    '',
    '### Fixed',
    '- **Rimosso il flag legacy e corretto il messaggio di errore**.',
    '',
  ].join('\n'),
  // Language gate threshold: one incidental Italian token is below the
  // `ITALIAN_MIN_MARKERS` bar (product/label names keep passing) → exit 0.
  oneItalianToken: [
    '## [Unreleased]',
    '',
    '### Changed',
    '- Renamed the chiave helper used by the settings page.',
    '',
  ].join('\n'),
  // D-11 completeness: newest released section (first after [Unreleased]) has
  // zero bullets while [Unreleased] is populated → exit 1 on source changes.
  newestReleaseEmpty: [
    '## [Unreleased]',
    '',
    '### Changed',
    '- pending item',
    '',
    '---',
    '',
    '## [v1.5.0] — 2026-12-20',
    '',
    '### Added',
    '',
    '## [v1.4] — 2026-08-27',
    '',
    '### Changed',
    '- older thing',
    '',
  ].join('\n'),
  // D-11 completeness: newest released section has a bullet while an OLDER
  // historical section is empty → exit 0 (historical sections are exempt).
  newestReleaseFilledHistoricalEmpty: [
    '## [Unreleased]',
    '',
    '### Changed',
    '- pending item',
    '',
    '---',
    '',
    '## [v1.5.0] — 2026-12-20',
    '',
    '### Added',
    '- shipped thing',
    '',
    '## [v1.4] — 2026-08-27',
    '',
    '### Added',
    '',
  ].join('\n'),
  // Release-bump state (version:bump renamed [Unreleased] into [v1.5.0]):
  // [Unreleased] is empty by KaC convention, the newest released section
  // carries the bullets for the range.
  releaseBumpEmptyUnreleased: [
    '## [Unreleased]',
    '',
    '## [v1.5.0] — 2026-12-29',
    '',
    '### Added',
    '- shipped thing',
    '',
    '## [v1.4.0] — 2026-08-27',
    '',
    '### Added',
    '- older thing',
    '',
  ].join('\n'),
  // Same shape but the newest released section is empty too → still exit 1.
  releaseBumpEmptyBoth: [
    '## [Unreleased]',
    '',
    '## [v1.5.0] — 2026-12-29',
    '',
    '### Added',
    '',
    '## [v1.4.0] — 2026-08-27',
    '',
    '### Added',
    '- older thing',
    '',
  ].join('\n'),
}

const DIFF = {
  src: 'packages/server/src/routes/auth.ts\n',
  topLevelTests: 'packages/server/src/__tests__/auth.test.ts\n',
  nestedTests:
    'packages/server/src/agent/__tests__/x.test.ts\n' +
    'packages/frontend/src/components/ui/__tests__/y.test.ts\n',
  docs: 'docs/README.md\n',
  // D-11: extended source-touch paths.
  prismaSchema: 'packages/server/prisma/schema.prisma\n',
  prismaMigration: 'packages/server/prisma/migrations/20261213_add_x/migration.sql\n',
  rootPrisma: 'prisma/schema.prisma\n',
  tauriRust: 'src-tauri/src/lib.rs\n',
  // The files `pnpm version:bump` touches: manifests + Tauri config + template
  // + CHANGELOG — the release commit itself is a source-touching range under
  // D-11 (`src-tauri/**`).
  releaseBump:
    'CHANGELOG.md\npackage.json\npackages/server/package.json\nsrc-tauri/Cargo.toml\nsrc-tauri/tauri.conf.json\ntemplates/compose/simmetric-chat.yaml\n',
  dockerfile: 'docker/Dockerfile.server\n',
  workflow: '.github/workflows/ci.yml\n',
  // D-11: a multi-commit push where the head commit is docs-only but an
  // earlier commit in the range touched source files.
  multiCommitDocsHead: 'docs/README.md\npackages/server/src/routes/auth.ts\n',
}

const BASE_SHA = '1111111111111111111111111111111111111111'
const HEAD_SHA = '2222222222222222222222222222222222222222'
const ZERO_SHA = '0000000000000000000000000000000000000000'

// Assert the exact captured git diff command(s) for a scenario.
function expectCommand(expected) {
  return (capture, name) => {
    assert.ok(capture.commands.length > 0, name + ': expected a git diff command')
    for (const cmd of capture.commands) {
      assert.strictEqual(cmd, expected, name + ': unexpected git command')
    }
  }
}

const tests = [
  [
    '1. happy path (PR context): src file changed + [Unreleased] has bullets → exit 0',
    scenario('happy', FIXTURE.withBullets, DIFF.src, 'refs/heads/main', 0),
  ],
  [
    '2. CL-01 core: src file changed + [Unreleased] has category headers but ZERO bullets → exit 1',
    scenario('empty-src', FIXTURE.emptyWithCategoryHeaders, DIFF.src, null, 1),
  ],
  [
    '3. D-02 exclusion: ONLY top-level __tests__ file changed + empty [Unreleased] → exit 0',
    scenario('tests-only', FIXTURE.emptyWithCategoryHeaders, DIFF.topLevelTests, null, 0),
  ],
  [
    '3b. D-02 nested exclusion: ONLY nested __tests__ files changed (src/agent/__tests__/, src/components/ui/__tests__/) + empty [Unreleased] → exit 0',
    scenario('nested-tests-only', FIXTURE.emptyWithCategoryHeaders, DIFF.nestedTests, null, 0),
  ],
  [
    '4. D-02 scope: ONLY docs file changed + empty [Unreleased] → exit 0',
    scenario('docs-only', FIXTURE.emptyWithCategoryHeaders, DIFF.docs, null, 0),
  ],
  [
    '5. D-01 EOF robustness: [Unreleased] is the LAST section (no trailing ## [) + empty → exit 1',
    scenario('eof-empty', FIXTURE.emptyLastSection, DIFF.src, null, 1),
  ],
  [
    '6. CL-02 format: released header `## [1.4] 2026-08-27` (no v, no em-dash) → exit 1',
    scenario('malformed-header', FIXTURE.malformedHeader, DIFF.src, null, 1),
  ],
  [
    '7. CL-02 format: unknown category `### Foo` → exit 1',
    scenario('unknown-category', FIXTURE.unknownCategory, DIFF.src, null, 1),
  ],
  [
    '8. current-file format (planner catch): two-part header `## [v1.4] — 2026-08-27 — Horizontal Scale (Redis Layer Completion)` + custom category + bullets → exit 0',
    scenario('two-part-header', FIXTURE.twoPartHeader, DIFF.src, null, 0),
  ],
  [
    '9. CL-02 format: missing `## [Unreleased]` header → exit 1',
    scenario('missing-unreleased', FIXTURE.missingUnreleased, DIFF.src, null, 1),
  ],
  [
    "10. D-02 fail-loud: git diff fails (missing origin/main / shallow history) → exit 1, never a silent pass (T-173-02)",
    scenario('git-failure', FIXTURE.withBullets, null, 'refs/heads/main', 1),
  ],
  [
    '11. language gate: Italian prose in [Unreleased] → exit 1 (release notes are English-only)',
    scenario('italian-unreleased', FIXTURE.italianUnreleased, DIFF.docs, null, 1),
  ],
  [
    '12. language gate control: English [Unreleased] entry → exit 0',
    scenario('english-unreleased', FIXTURE.englishUnreleased, DIFF.docs, null, 0),
  ],
  [
    '13. language gate exemption: Italian only inside backticks/guillemets → exit 0',
    scenario('italian-quoted-only', FIXTURE.italianQuotedOnly, DIFF.docs, null, 0),
  ],
  [
    '14. language gate: Italian prose in a released section (whole-file scan) → exit 1',
    scenario('italian-released', FIXTURE.italianReleased, DIFF.docs, null, 1),
  ],
  [
    '15. language gate threshold: one incidental Italian token → exit 0',
    scenario('one-italian-token', FIXTURE.oneItalianToken, DIFF.docs, null, 0),
  ],
  [
    '16. language-only mode (Docs Guard): empty [Unreleased] + src diff → exit 0, src-diff rule skipped',
    scenario('language-only-skip-diff', FIXTURE.emptyWithCategoryHeaders, DIFF.src, null, 0, {
      languageOnly: true,
    }),
  ],
  [
    '17. language-only mode (Docs Guard): Italian prose still fails → exit 1',
    scenario('language-only-italian', FIXTURE.italianUnreleased, DIFF.src, null, 1, {
      languageOnly: true,
    }),
  ],
  [
    '18. D-11 range: PR base ref still uses origin/main...HEAD → exit 0',
    scenario(
      'pr-base-ref-range',
      FIXTURE.withBullets,
      DIFF.src,
      'refs/heads/main',
      0,
      {},
      {},
      expectCommand('git diff --name-only origin/main...HEAD')
    ),
  ],
  [
    '19. D-11 range: explicit base/head uses base...head and never HEAD~1 → exit 0',
    scenario(
      'explicit-range',
      FIXTURE.withBullets,
      DIFF.src,
      null,
      0,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      expectCommand('git diff --name-only ' + BASE_SHA + '...' + HEAD_SHA)
    ),
  ],
  [
    '20. D-11 range: explicit base with omitted head defaults to HEAD → exit 0',
    scenario(
      'explicit-base-default-head',
      FIXTURE.withBullets,
      DIFF.src,
      null,
      0,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA },
      expectCommand('git diff --name-only ' + BASE_SHA + '...HEAD')
    ),
  ],
  [
    '21. D-11 range: multi-commit push with source in an earlier commit and docs-only head requires [Unreleased] bullet → exit 1',
    scenario(
      'multi-commit-range',
      FIXTURE.emptyWithCategoryHeaders,
      DIFF.multiCommitDocsHead,
      null,
      1,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      expectCommand('git diff --name-only ' + BASE_SHA + '...' + HEAD_SHA)
    ),
  ],
  [
    '22. D-11 source paths: packages/server/prisma/schema.prisma requires a bullet → exit 1',
    scenario('path-prisma-schema', FIXTURE.emptyWithCategoryHeaders, DIFF.prismaSchema, null, 1),
  ],
  [
    '23. D-11 source paths: a prisma migration SQL requires a bullet → exit 1',
    scenario('path-prisma-migration', FIXTURE.emptyWithCategoryHeaders, DIFF.prismaMigration, null, 1),
  ],
  [
    '24. D-11 source paths: root prisma/schema.prisma requires a bullet → exit 1',
    scenario('path-root-prisma', FIXTURE.emptyWithCategoryHeaders, DIFF.rootPrisma, null, 1),
  ],
  [
    '25. D-11 source paths: src-tauri/src/lib.rs requires a bullet → exit 1',
    scenario('path-tauri-rust', FIXTURE.emptyWithCategoryHeaders, DIFF.tauriRust, null, 1),
  ],
  [
    '26. D-11 source paths: docker/Dockerfile.server requires a bullet → exit 1',
    scenario('path-docker', FIXTURE.emptyWithCategoryHeaders, DIFF.dockerfile, null, 1),
  ],
  [
    '27. D-11 source paths: .github/workflows/ci.yml requires a bullet → exit 1',
    scenario('path-workflow', FIXTURE.emptyWithCategoryHeaders, DIFF.workflow, null, 1),
  ],
  [
    '28. D-11 fallback: all-zero base SHA falls back to origin/main...HEAD → exit 0',
    scenario(
      'zero-base-fallback',
      FIXTURE.withBullets,
      DIFF.src,
      null,
      0,
      {},
      { CHANGELOG_BASE_SHA: ZERO_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      expectCommand('git diff --name-only origin/main...HEAD')
    ),
  ],
  [
    '29. D-11 fallback: missing base SHA with no PR ref uses origin/main...HEAD → exit 0',
    scenario(
      'missing-base-fallback',
      FIXTURE.withBullets,
      DIFF.src,
      null,
      0,
      {},
      {},
      expectCommand('git diff --name-only origin/main...HEAD')
    ),
  ],
  [
    '30. D-11 fail-loud: git diff fails with an explicit base/head range → exit 1',
    scenario(
      'explicit-range-git-failure',
      FIXTURE.withBullets,
      null,
      null,
      1,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      expectCommand('git diff --name-only ' + BASE_SHA + '...' + HEAD_SHA)
    ),
  ],
  [
    '31. D-11 completeness: newest released section empty + source changes → exit 1',
    scenario('newest-release-empty', FIXTURE.newestReleaseEmpty, DIFF.src, null, 1),
  ],
  [
    '32. D-11 completeness: non-empty newest released section + older empty historical section + source changes → exit 0',
    scenario(
      'newest-release-filled-historical-empty',
      FIXTURE.newestReleaseFilledHistoricalEmpty,
      DIFF.src,
      null,
      0
    ),
  ],
  [
    '33. D-11 completeness: newest released section empty + docs-only change → exit 0',
    scenario('newest-release-empty-docs-only', FIXTURE.newestReleaseEmpty, DIFF.docs, null, 0),
  ],
  [
    '34. D-11 language gate still rejects Italian prose with an explicit range and source changes → exit 1',
    scenario(
      'language-italian-explicit-range',
      FIXTURE.italianReleased,
      DIFF.src,
      null,
      1,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA }
    ),
  ],
  [
    '35. release-bump range: [Unreleased] empty + newest released vX.Y.Z == package.json bumped in range → exit 0',
    scenario(
      'release-bump-explicit-range',
      FIXTURE.releaseBumpEmptyUnreleased,
      DIFF.releaseBump,
      null,
      0,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      null,
      { headVersion: '1.5.0', baseVersion: '1.4.0' }
    ),
  ],
  [
    '36. release-bump range via origin/main fallback (merge-base version differs) → exit 0',
    scenario(
      'release-bump-fallback-range',
      FIXTURE.releaseBumpEmptyUnreleased,
      DIFF.releaseBump,
      null,
      0,
      {},
      {},
      expectCommand('git diff --name-only origin/main...HEAD'),
      { headVersion: '1.5.0', baseVersion: '1.4.0', mergeBase: 'abcdef1234567890' }
    ),
  ],
  [
    '37. not a release-bump range: base and head package.json versions equal → exit 1',
    scenario(
      'release-bump-not-bumped',
      FIXTURE.releaseBumpEmptyUnreleased,
      DIFF.releaseBump,
      null,
      1,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      null,
      { headVersion: '1.5.0', baseVersion: '1.5.0' }
    ),
  ],
  [
    '38. release-bump range with newest released section empty → exit 1 (release completeness still enforced)',
    scenario(
      'release-bump-empty-release',
      FIXTURE.releaseBumpEmptyBoth,
      DIFF.releaseBump,
      null,
      1,
      {},
      { CHANGELOG_BASE_SHA: BASE_SHA, CHANGELOG_HEAD_SHA: HEAD_SHA },
      null,
      { headVersion: '1.5.0', baseVersion: '1.4.0' }
    ),
  ],
]

// jest-compatible path
if (typeof describe === 'function' && typeof it === 'function') {
  describe('changelog-check', () => {
    for (const [name, fn] of tests) {
      it(name, fn)
    }
  })
}

// Standalone path: `node scripts/changelog-check.test.cjs`
if (require.main === module) {
  ;(async () => {
    let passed = 0
    let failed = 0
    for (const [name, fn] of tests) {
      try {
        await fn()
        console.log('  ✓', name)
        passed++
      } catch (e) {
        console.error('  ✗', name)
        console.error('   ', e.message)
        failed++
      }
    }
    console.log('\n' + passed + ' passed, ' + failed + ' failed')
    process.exit(failed === 0 ? 0 : 1)
  })()
}

// @ts-nocheck
/**
 * Tests for scripts/version-bump.cjs (Phase 172, VER-02 / D-01 / D-03 / D-04).
 *
 * Standalone + jest-compatible: `node scripts/version-bump.test.cjs` runs the
 * assertions via the node `assert` module and exits 0/1; jest can also pick it
 * up because the file defines `test()` wrappers when `describe`/`it` are present.
 *
 * Stubs `fs.readFileSync` / `fs.writeFileSync` via the require-cache-clear +
 * injection pattern from `license-check-self.test.cjs`. The bump script reads
 * 6 package.json files + CHANGELOG.md and writes them back — the stub captures
 * the writes so tests can assert on the written content.
 *
 * 12 scenarios per the PLAN <behavior> blocks:
 *  1. happy path (1.4.0 → 1.5.0): all 6 pkg version → 1.5.0; CHANGELOG renamed
 *  2. invalid SemVer (1.4, no patch) → exit 1, no writes
 *  3. leading-v strip (v1.5.0 → 1.5.0) → exit 0
 *  4. pre-release (1.5.0-alpha.1) → exit 0
 *  5. idempotent (already 1.4.0, no [Unreleased]) → exit 0, no-op
 *  6. missing version arg → exit 1, usage message
 *  7. CHANGELOG missing [Unreleased] header → exit 1
 *  8. a missing Tauri manifest is a hard error → exit 1 (never skipped)
 *  9. FILES carries both Tauri manifests; the template is not a manifest
 * 10. happy path: four template project tags move, infra pins untouched
 * 11. atomicity: a template with three project tags writes nothing
 * 12. idempotency: two consecutive bumps are byte-identical
 */

const assert = require('node:assert')

// Build a fresh module per scenario by clearing the require cache and injecting
// stubbed `fs.readFileSync` + `fs.writeFileSync`. The stub serves fixture
// content for the 6 package.json files + CHANGELOG.md, and captures writes.
function makeScript(stubBuilder) {
  const realFs = require('node:fs')
  const orig = {
    readFileSync: realFs.readFileSync,
    writeFileSync: realFs.writeFileSync,
  }
  const writes = {}
  const stub = stubBuilder(orig, writes)
  if (stub.readFileSync) realFs.readFileSync = stub.readFileSync
  if (stub.writeFileSync) realFs.writeFileSync = stub.writeFileSync
  delete require.cache[require.resolve('./version-bump.cjs')]
  let exitCode = null
  const origExit = process.exit
  process.exit = (code) => {
    exitCode = code
  }
  let mod
  let mainCode = null
  try {
    mod = require('./version-bump.cjs')
    if (typeof mod.main === 'function') mainCode = mod.main(stub.__argv)
  } finally {
    process.exit = origExit
    realFs.readFileSync = orig.readFileSync
    realFs.writeFileSync = orig.writeFileSync
  }
  return { mod, exitCode, mainCode, writes }
}

const PKG_FILES = [
  'package.json',
  'packages/shared/package.json',
  'packages/server/package.json',
  'packages/frontend/package.json',
  'packages/collector/package.json',
  'packages/widget/package.json',
]
const TAURI_JSON = 'src-tauri/tauri.conf.json'
const TAURI_TOML = 'src-tauri/Cargo.toml'
const TEMPLATE = 'templates/compose/simmetric-chat.yaml'

// The four project images the Coolify template pins to the release version,
// in the order the real template declares them (frontend, server, collector,
// widget). The two infrastructure images are deliberately absent: they are
// not versioned by the bump (D-08).
const PROJECT_IMAGE_REPOS = [
  'simmetric-chat-frontend-coolify',
  'simmetric-chat-server',
  'simmetric-chat-collector',
  'simmetric-chat-widget',
]

/**
 * Build a template fixture that reproduces the real image lines: `count`
 * project images carrying `version`, plus the two pinned infrastructure
 * images the bump must leave byte-identical.
 * @param {string} version
 * @param {number} [count] number of project image lines (default 4)
 * @returns {string}
 */
function templateFixture(version, count = PROJECT_IMAGE_REPOS.length) {
  const lines = ['# Simmetric Chat template fixture', 'services:']
  for (let i = 0; i < count; i++) {
    lines.push('  service' + (i + 1) + ':')
    lines.push('    image: ghcr.io/studio-simos/' + PROJECT_IMAGE_REPOS[i] + ':' + version)
    lines.push('    environment:')
    lines.push('      - FIXTURE=1')
    lines.push('')
  }
  lines.push('  postgres:')
  lines.push('    image: pgvector/pgvector:0.8.7-pg19')
  lines.push('')
  lines.push('  redis:')
  lines.push('    image: redis:7.4.12-alpine')
  lines.push('')
  return lines.join('\n')
}

function stubTauriFile(rel, pkgVersion) {
  if (rel === TAURI_JSON) {
    return JSON.stringify({ productName: 'Simmetric Chat', version: pkgVersion })
  }
  return `[package]\nname = "simmetric-chat"\nversion = "${pkgVersion}"\n\n[lib]\nname = "simmetric_chat_lib"\n`
}
// Sort longest-first so 'packages/shared/package.json' matches BEFORE the
// shorter 'package.json' suffix (which would otherwise capture every write).
const PKG_FILES_LONGEST = PKG_FILES.slice().sort((a, b) => b.length - a.length)

// Build a stub fs that serves the 6 package.json fixtures + CHANGELOG fixture.
// `pkgVersion` is the version ALL 6 package.json files carry before the bump.
// `changelog` is the CHANGELOG.md content. `argv` is the CLI args passed to main().
// `templateContent` is the Coolify template fixture (defaults to a four-project
// image template at `pkgVersion`). `writes` captures all writeFileSync calls
// keyed by file suffix.
function stubFromFixture(pkgVersion, changelog, argv, templateContent) {
  const template = templateContent === undefined ? templateFixture(pkgVersion) : templateContent
  return (orig, writes) => {
    const builder = {
      __argv: argv,
      readFileSync: (file, enc) => {
        // Match the full template suffix before the short package.json suffixes.
        if (file.endsWith(TEMPLATE)) {
          return template
        }
        for (const rel of PKG_FILES_LONGEST) {
          if (file.endsWith(rel)) {
            // Return a package.json with the given version + a license field
            return JSON.stringify({
              name: rel.replace('/package.json', '').replace('package.json', 'root'),
              version: pkgVersion,
              license: 'AGPL-3.0-or-later',
            })
          }
        }
        for (const rel of [TAURI_JSON, TAURI_TOML]) {
          if (file.endsWith(rel)) {
            return stubTauriFile(rel, pkgVersion)
          }
        }
        if (file.endsWith('CHANGELOG.md')) {
          return changelog
        }
        return orig.readFileSync(file, enc)
      },
      writeFileSync: (file, content) => {
        // Capture writes by suffix (longest-first match) so the test can assert per-file
        if (file.endsWith(TEMPLATE)) {
          writes[TEMPLATE] = content
          return
        }
        for (const rel of PKG_FILES_LONGEST) {
          if (file.endsWith(rel)) {
            writes[rel] = content
            return
          }
        }
        for (const rel of [TAURI_JSON, TAURI_TOML]) {
          if (file.endsWith(rel)) {
            writes[rel] = content
            return
          }
        }
        if (file.endsWith('CHANGELOG.md')) {
          writes['CHANGELOG.md'] = content
          return
        }
        writes[file] = content
      },
    }
    return builder
  }
}

const UNRELEASED_HEADER = '## [Unreleased]\n'
// D-11: a real bump requires at least one bullet under [Unreleased].
const UNRELEASED_WITH_BULLET = '## [Unreleased]\n\n### Added\n- item\n'
const HEADERS_ONLY_UNRELEASED = '## [Unreleased]\n\n### Added\n### Changed\n'

function scenario(name, setup, expectedExit, assertWrites) {
  return async () => {
    const { mod, mainCode, exitCode, writes } = makeScript(setup)
    const code = mainCode !== null ? mainCode : exitCode
    assert.strictEqual(
      code,
      expectedExit,
      name + ': expected exit ' + expectedExit + ', got ' + code
    )
    if (typeof assertWrites === 'function') {
      assertWrites(writes, mod)
    }
  }
}

const today = new Date().toISOString().slice(0, 10)

const tests = [
  [
    '1. happy path: bump 1.4.0 → 1.5.0 → exit 0, all 6 pkgs + CHANGELOG renamed',
    scenario(
      'happy',
      stubFromFixture(
        '1.4.0',
        '# Changelog\n\n---\n\n## [Unreleased]\n\n### Added\n- item\n\n---\n\n## [v1.4] — 2026-08-27\n\n### Changed\n- thing\n',
        ['1.5.0']
      ),
      0,
      (writes) => {
        for (const rel of PKG_FILES) {
          assert.ok(writes[rel], 'expected write for ' + rel)
          const pkg = JSON.parse(writes[rel])
          assert.strictEqual(pkg.version, '1.5.0', rel + ' version should be 1.5.0')
        }
        assert.ok(writes[TAURI_JSON], 'expected a tauri.conf.json write')
        assert.strictEqual(
          JSON.parse(writes[TAURI_JSON]).version,
          '1.5.0',
          'tauri.conf.json version should be 1.5.0'
        )
        assert.ok(writes[TAURI_TOML], 'expected a Cargo.toml write')
        assert.match(
          writes[TAURI_TOML],
          /\[package\][\s\S]*?version = "1\.5\.0"/,
          'Cargo.toml [package] version should be 1.5.0'
        )
        assert.ok(writes['CHANGELOG.md'], 'expected CHANGELOG write')
        const cl = writes['CHANGELOG.md']
        assert.ok(cl.indexOf('## [Unreleased]') !== -1, 'CHANGELOG has [Unreleased]')
        assert.ok(
          cl.indexOf('## [v1.5.0] — ' + today) !== -1,
          'CHANGELOG has [v1.5.0] — ' + today
        )
        // New [Unreleased] should be ABOVE the renamed section
        assert.ok(
          cl.indexOf('## [Unreleased]') < cl.indexOf('## [v1.5.0]'),
          '[Unreleased] above [v1.5.0]'
        )
      }
    ),
  ],
  [
    '2. invalid SemVer (1.4, no patch) → exit 1, no writes',
    scenario(
      'invalid-semver',
      stubFromFixture('1.4.0', UNRELEASED_HEADER, ['1.4']),
      1,
      (writes) => {
        for (const rel of PKG_FILES) {
          assert.ok(!writes[rel], 'no write expected for ' + rel + ' on validation failure')
        }
        assert.ok(!writes['CHANGELOG.md'], 'no CHANGELOG write on validation failure')
      }
    ),
  ],
  [
    '3. leading-v strip (v1.5.0 → 1.5.0) → exit 0',
    scenario(
      'leading-v-strip',
      stubFromFixture('1.4.0', UNRELEASED_WITH_BULLET, ['v1.5.0']),
      0,
      (writes) => {
        const pkg = JSON.parse(writes['package.json'])
        assert.strictEqual(pkg.version, '1.5.0', 'v stripped → 1.5.0')
      }
    ),
  ],
  [
    '4. pre-release (1.5.0-alpha.1) → exit 0',
    scenario(
      'prerelease',
      stubFromFixture('1.4.0', UNRELEASED_WITH_BULLET, ['1.5.0-alpha.1']),
      0,
      (writes) => {
        const pkg = JSON.parse(writes['package.json'])
        assert.strictEqual(pkg.version, '1.5.0-alpha.1')
      }
    ),
  ],
  [
    '5. idempotent (already 1.4.0, no [Unreleased]) → exit 0, no CHANGELOG duplicate',
    scenario(
      'idempotent',
      stubFromFixture('1.4.0', '# Changelog\n\n## [v1.4.0] — 2026-08-27\n\n### Changed\n- x\n', [
        '1.4.0',
      ]),
      0,
      (writes) => {
        // package.json writes are acceptable (idempotent overwrite) — assert no DUPLICATE section in CHANGELOG
        if (writes['CHANGELOG.md']) {
          const cl = writes['CHANGELOG.md']
          const unreleasedCount = (cl.match(/## \[Unreleased\]/g) || []).length
          assert.ok(unreleasedCount <= 1, 'no duplicate [Unreleased] section')
        }
      }
    ),
  ],
  [
    '6. missing version arg → exit 1, usage message',
    scenario('missing-arg', stubFromFixture('1.4.0', UNRELEASED_HEADER, []), 1),
  ],
  [
    '7. CHANGELOG missing [Unreleased] header → exit 1',
    scenario(
      'missing-unreleased',
      stubFromFixture('1.4.0', '# Changelog\n\n## [v1.4] — 2026-08-27\n\n### Changed\n- x\n', [
        '1.5.0',
      ]),
      1
    ),
  ],
  [
    '8. a missing Tauri manifest is a hard error → exit 1 (never skipped)',
    scenario(
      'missing-tauri',
      (orig, writes) => {
        const builder = stubFromFixture('1.4.0', UNRELEASED_WITH_BULLET, ['1.5.0'])(orig, writes)
        const read = builder.readFileSync
        builder.readFileSync = (file, enc) => {
          if (file.endsWith(TAURI_TOML)) {
            const error = new Error('ENOENT: no such file')
            error.code = 'ENOENT'
            throw error
          }
          return read(file, enc)
        }
        return builder
      },
      1
    ),
  ],
  [
    '9. FILES carries both Tauri manifests; the template is not a manifest',
    async () => {
      const mod = require('./version-bump.cjs')
      assert.ok(mod.FILES.includes(TAURI_JSON), 'FILES must include ' + TAURI_JSON)
      assert.ok(mod.FILES.includes(TAURI_TOML), 'FILES must include ' + TAURI_TOML)
      assert.ok(!mod.FILES.includes(TEMPLATE), 'the template is not a manifest')
      assert.strictEqual(
        mod.TEMPLATE,
        TEMPLATE,
        'TEMPLATE must point at the Coolify template'
      )
      assert.strictEqual(
        typeof mod.bumpTemplateImages,
        'function',
        'bumpTemplateImages must be exported'
      )
    },
  ],
  [
    '10. template happy path: four project tags move, infra pins untouched',
    scenario(
      'template-happy',
      stubFromFixture('1.4.0', UNRELEASED_WITH_BULLET, ['1.5.0'], templateFixture('1.4.0')),
      0,
      (writes, mod) => {
        assert.ok(writes[TEMPLATE], 'expected a template write')
        const out = writes[TEMPLATE]
        for (const repo of PROJECT_IMAGE_REPOS) {
          assert.ok(
            out.includes('image: ghcr.io/studio-simos/' + repo + ':1.5.0'),
            repo + ' must carry the 1.5.0 tag'
          )
        }
        assert.strictEqual(
          (
            out.match(/ghcr\.io\/studio-simos\/simmetric-chat-[a-z-]+:1\.5\.0/g) || []
          ).length,
          4,
          'exactly four project image tags move'
        )
        assert.ok(
          out.includes('image: pgvector/pgvector:0.8.7-pg19'),
          'pgvector infrastructure pin must stay untouched'
        )
        assert.ok(
          out.includes('image: redis:7.4.12-alpine'),
          'redis infrastructure pin must stay untouched'
        )
        // The pure rewrite is exported and fails loud below four matches.
        assert.strictEqual(typeof mod.bumpTemplateImages, 'function')
        assert.strictEqual(
          typeof mod.bumpTemplateImages(templateFixture('1.4.0'), '1.5.0'),
          'string',
          'four matches return the rewritten string'
        )
        assert.strictEqual(
          mod.bumpTemplateImages(templateFixture('1.4.0', 3), '1.5.0'),
          null,
          'three matches return null'
        )
      }
    ),
  ],
  [
    '11. atomicity: a template with three project tags writes nothing',
    scenario(
      'template-atomic',
      stubFromFixture('1.4.0', UNRELEASED_WITH_BULLET, ['1.5.0'], templateFixture('1.4.0', 3)),
      1,
      (writes) => {
        for (const rel of PKG_FILES) {
          assert.ok(!writes[rel], 'no manifest write expected for ' + rel)
        }
        assert.ok(!writes[TAURI_JSON], 'no tauri.conf.json write expected')
        assert.ok(!writes[TAURI_TOML], 'no Cargo.toml write expected')
        assert.ok(!writes[TEMPLATE], 'no template write expected')
        assert.ok(!writes['CHANGELOG.md'], 'no CHANGELOG write expected')
      }
    ),
  ],
  [
    '12. idempotency: two consecutive bumps are byte-identical',
    async () => {
      const first = makeScript(
        stubFromFixture('1.4.0', UNRELEASED_WITH_BULLET, ['1.5.0'], templateFixture('1.4.0'))
      )
      assert.strictEqual(first.mainCode, 0, 'first bump must exit 0')
      const firstTemplate = first.writes[TEMPLATE]
      assert.ok(firstTemplate, 'first bump must write the template')
      const firstChangelog = first.writes['CHANGELOG.md']
      assert.ok(firstChangelog, 'first bump must write the CHANGELOG')

      // The second run starts from the state the first run left on disk.
      const second = makeScript(
        stubFromFixture('1.5.0', firstChangelog, ['1.5.0'], firstTemplate)
      )
      assert.strictEqual(second.mainCode, 0, 'second bump must exit 0')
      const secondTemplate = second.writes[TEMPLATE]
      assert.ok(secondTemplate, 'second bump still rewrites the template')
      assert.strictEqual(
        secondTemplate,
        firstTemplate,
        'the second template write must equal the first'
      )

      const secondChangelog = second.writes['CHANGELOG.md'] || firstChangelog
      assert.strictEqual(
        (secondChangelog.match(/## \[v1\.5\.0\] —/g) || []).length,
        1,
        'no duplicate [v1.5.0] release heading'
      )

      for (const content of [firstTemplate, secondTemplate]) {
        assert.ok(
          content.includes('image: pgvector/pgvector:0.8.7-pg19'),
          'pgvector pin survives both runs'
        )
        assert.ok(
          content.includes('image: redis:7.4.12-alpine'),
          'redis pin survives both runs'
        )
      }
    },
  ],
  [
    '13. D-11 empty [Unreleased] with target absent → exit 1 and zero writes',
    scenario(
      'empty-unreleased-no-writes',
      stubFromFixture('1.4.0', UNRELEASED_HEADER, ['1.5.0'], templateFixture('1.4.0')),
      1,
      (writes) => {
        for (const rel of PKG_FILES) {
          assert.ok(!writes[rel], 'no manifest write expected for ' + rel)
        }
        assert.ok(!writes[TAURI_JSON], 'no tauri.conf.json write expected')
        assert.ok(!writes[TAURI_TOML], 'no Cargo.toml write expected')
        assert.ok(!writes[TEMPLATE], 'no template write expected')
        assert.ok(!writes['CHANGELOG.md'], 'no CHANGELOG write expected')
        assert.strictEqual(Object.keys(writes).length, 0, 'no file writes at all')
      }
    ),
  ],
  [
    '14. D-11 headers-only [Unreleased] (no bullets) → exit 1 and zero writes',
    scenario(
      'headers-only-unreleased-no-writes',
      stubFromFixture('1.4.0', HEADERS_ONLY_UNRELEASED, ['1.5.0'], templateFixture('1.4.0')),
      1,
      (writes) => {
        assert.strictEqual(Object.keys(writes).length, 0, 'no file writes at all')
      }
    ),
  ],
  [
    '15. D-11 idempotent: existing target version + empty [Unreleased] → exit 0, no CHANGELOG write',
    scenario(
      'idempotent-empty-unreleased-existing-target',
      stubFromFixture(
        '1.5.0',
        '# Changelog\n\n## [Unreleased]\n\n## [v1.5.0] — 2026-12-20\n\n### Added\n- shipped thing\n',
        ['1.5.0'],
        templateFixture('1.5.0')
      ),
      0,
      (writes) => {
        assert.ok(!writes['CHANGELOG.md'], 'idempotent rerun must not rewrite the CHANGELOG')
      }
    ),
  ],
]

// jest-compatible path
if (typeof describe === 'function' && typeof it === 'function') {
  describe('version-bump', () => {
    for (const [name, fn] of tests) {
      it(name, fn)
    }
  })
}

// Standalone path: `node scripts/version-bump.test.cjs`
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
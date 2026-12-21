#!/usr/bin/env node
/**
 * Version bump script (Phase 172, VER-02 / D-01 / D-03 / D-04).
 *
 * `pnpm version:bump <version>` updates the `version` field in ALL 6
 * package.json files (root + 5 packages, per D-01), `src-tauri/tauri.conf.json`
 * and `src-tauri/Cargo.toml` (TAURI-04), and renames the CHANGELOG.md
 * `## [Unreleased]` section to `## [vX.Y.Z] — YYYY-MM-DD`, inserting a fresh
 * empty `## [Unreleased]` section above it (per D-03).
 *
 * Validation (per D-04): the version is validated against a SemVer regex
 * (`^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$`) AFTER stripping a leading `v` if
 * present. Invalid input exits 1 BEFORE any file write (fail-loud, no partial
 * writes — T-172-01 mitigation).
 *
 * Idempotency: if all 8 manifests already carry the target version,
 * re-writing them is harmless. The CHANGELOG replace targets ONLY
 * `## [Unreleased]` — a re-run where `[Unreleased]` was already renamed leaves
 * nothing to replace, so no duplicate `[vX.Y.Z]` section is created.
 *
 * Plain-Node CJS Script Pattern: zero deps (only `node:fs` / `node:path`; NO
 * `child_process` — the bump writes files, it does not read git tags),
 * `main(argv)` returns the exit code (the thin `if (require.main === module)`
 * wrapper performs the actual exit), `module.exports` for testability. Paths
 * resolve relative to `__dirname` (NOT `process.cwd()`), so the script is
 * location-independent.
 *
 * Testability: tests import `{ main, FILES, CHANGELOG, SEMVER_RE }` and assert
 * on the returned code, stubbing `fs.readFileSync` / `fs.writeFileSync` via
 * the require-cache-clear + injection pattern from `license-check-self.test.cjs`.
 */

const fs = require('node:fs')
const path = require('node:path')

const FILES = [
  'package.json',
  'packages/shared/package.json',
  'packages/server/package.json',
  'packages/frontend/package.json',
  'packages/collector/package.json',
  'packages/widget/package.json',
  // The Tauri version must move in lockstep with the packages: the desktop
  // bundle reports it, and an in-app updater (if an operator ever enables one)
  // compares it before replacing the artifact (TAURI-04, D-10).
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
]

const CHANGELOG = 'CHANGELOG.md'

// The Coolify Service template pins the four project images to the release
// version. It is NOT a manifest (it carries no `version` field): the bump
// treats it as a separate, fail-loud rewrite (D-08). `coolify-template-check`
// remains the independent verifier of tag === package.json.
const TEMPLATE = 'templates/compose/simmetric-chat.yaml'

const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/

// Only the four project images carry the `ghcr.io/studio-simos/` prefix: the
// pgvector and redis infrastructure images are structurally unreachable, so a
// bump can never move them (D-08).
const PROJECT_IMAGE_RE =
  /^([ \t]+image:\s+ghcr\.io\/studio-simos\/(simmetric-chat-(?:frontend-coolify|server|collector|widget)):)(\S+)([ \t]*)$/gm

/**
 * Rewrite the tag of every project image in the Coolify template. Returns
 * `null` unless exactly four project image lines matched — a short template is
 * the invariant breach the fail-loud contract exists for (the caller aborts
 * before writing anything).
 * @param {string} content template contents
 * @param {string} version target version
 * @returns {string|null}
 */
function bumpTemplateImages(content, version) {
  let count = 0
  const updated = content.replace(PROJECT_IMAGE_RE, (_match, head, _repo, _tag, tail) => {
    count += 1
    return head + version + tail
  })
  return count === 4 ? updated : null
}

/**
 * Rewrite the `version` inside the Cargo `[package]` section only — never a
 * dependency's inline version table. Returns `null` when the section has no
 * version field (the caller fails loud rather than skipping the file).
 * @param {string} content Cargo.toml contents
 * @param {string} version target version
 * @returns {string|null}
 */
function bumpCargoToml(content, version) {
  const start = content.indexOf('[package]')
  if (start === -1) return null
  const nextSection = content.indexOf('\n[', start + '[package]'.length)
  const end = nextSection === -1 ? content.length : nextSection
  const section = content.slice(start, end)
  // A same-version bump is valid (idempotent): only a missing field is null.
  if (!/^\s*version\s*=\s*"[^"]*"/m.test(section)) return null
  const updated = section.replace(
    /^(\s*version\s*=\s*")[^"]*(")/m,
    '$1' + version + '$2'
  )
  return content.slice(0, start) + updated + content.slice(end)
}

/**
 * Count bullet lines (`- ` / `* `) under `## [Unreleased]`, scanning from the
 * header to the next `## [` header or EOF. Category headers and blank lines do
 * not count. Returns 0 when the header is absent.
 * @param {string} changelog full CHANGELOG.md content
 * @returns {number}
 */
function countUnreleasedBullets(changelog) {
  const headerIdx = changelog.indexOf('## [Unreleased]')
  if (headerIdx === -1) return 0
  const fromHeader = changelog.slice(headerIdx + '## [Unreleased]'.length)
  const nextHeaderMatch = fromHeader.match(/^## \[/m)
  const section =
    nextHeaderMatch === null ? fromHeader : fromHeader.slice(0, nextHeaderMatch.index)
  let count = 0
  for (const line of section.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) count++
  }
  return count
}

/**
 * Bump the version in all 6 package.json files + rename the CHANGELOG
 * `[Unreleased]` section. Returns the exit code (0 = success, 1 = failure).
 * Does NOT call `process.exit` — the CLI wrapper does that.
 * @param {string[]} argv CLI args (the wrapper passes `process.argv.slice(2)`)
 * @returns {number} 0 on success, 1 on validation/IO failure
 */
function main(argv) {
  if (!Array.isArray(argv)) argv = []
  const requested = argv[0]
  if (!requested) {
    console.error('Usage: pnpm version:bump <version>')
    return 1
  }

  // Strip a leading `v` if present (per D-04)
  const version = requested.replace(/^v/, '')

  // Validate SemVer BEFORE any write (fail-loud, no partial writes — T-172-01)
  if (!SEMVER_RE.test(version)) {
    console.error(
      'Invalid SemVer: ' + version + ' (expected X.Y.Z[-pre], e.g. 1.5.0)'
    )
    return 1
  }

  // Compute EVERY update before the first fs.writeFileSync. A template failure
  // must never leave the manifests at the new version and the template at the
  // old one (T-266-10).
  const updates = []

  // 1. Compute every manifest (6 package.json + 2 Tauri files).
  for (const rel of FILES) {
    const file = path.resolve(__dirname, '..', rel)
    let content
    try {
      content = fs.readFileSync(file, 'utf8')
    } catch (e) {
      console.error('✗ ' + rel + ': cannot read — ' + e.message)
      return 1
    }

    let updated
    if (rel.endsWith('.json')) {
      try {
        JSON.parse(content)
      } catch (e) {
        console.error('✗ ' + rel + ': cannot parse — ' + e.message)
        return 1
      }
      // Replace the version value in place so the manifest's formatting is
      // preserved (a JSON.stringify round-trip reflowed tauri.conf.json's
      // compact arrays for a one-value change). The first `"version"` key is
      // the top-level one in every manifest this script writes.
      const versionField = /("version"\s*:\s*")[^"]*(")/
      if (!versionField.test(content)) {
        console.error('✗ ' + rel + ': no top-level version field to bump')
        return 1
      }
      updated = content.replace(versionField, '$1' + version + '$2')
    } else if (rel.endsWith('Cargo.toml')) {
      updated = bumpCargoToml(content, version)
      if (updated === null) {
        console.error('✗ ' + rel + ': no [package] version field to bump')
        return 1
      }
    } else {
      console.error('✗ ' + rel + ': unsupported manifest type')
      return 1
    }

    updates.push({ rel, content: updated })
  }

  // 2. Compute the template rewrite. A short template aborts the whole bump
  //    before a single manifest is written.
  const templatePath = path.resolve(__dirname, '..', TEMPLATE)
  let templateContent
  try {
    templateContent = fs.readFileSync(templatePath, 'utf8')
  } catch (e) {
    console.error('✗ ' + TEMPLATE + ': cannot read — ' + e.message)
    return 1
  }
  const templateUpdated = bumpTemplateImages(templateContent, version)
  if (templateUpdated === null) {
    console.error(
      '✗ ' +
        TEMPLATE +
        ': expected exactly four project image lines (ghcr.io/studio-simos/simmetric-chat-*)'
    )
    return 1
  }

  // 3. Compute the CHANGELOG outcome (per D-03) before writing.
  const clPath = path.resolve(__dirname, '..', CHANGELOG)
  let changelog
  try {
    changelog = fs.readFileSync(clPath, 'utf8')
  } catch (e) {
    console.error('✗ CHANGELOG.md: cannot read — ' + e.message)
    return 1
  }

  let changelogUpdate = null // null = idempotent no-op
  let changelogDate = null
  const unreleasedIdx = changelog.indexOf('## [Unreleased]')
  if (unreleasedIdx === -1) {
    // No [Unreleased] section — this is the idempotent case (already renamed)
    // OR a real error (CHANGELOG malformed). If the target version header
    // already exists, treat as no-op; if NOT, it's a real error.
    const versionHeader = '## [v' + version + '] —'
    if (changelog.indexOf(versionHeader) === -1) {
      console.error(
        '✗ CHANGELOG.md missing "## [Unreleased]" section header — cannot rename'
      )
      return 1
    }
  } else {
    const versionHeader = '## [v' + version + '] —'
    if (changelog.indexOf(versionHeader) === -1) {
      // D-11: refuse to rename an empty [Unreleased] into an empty release
      // section. This runs before any fs.writeFileSync, so the bump aborts
      // atomically with zero file writes.
      const bullets = countUnreleasedBullets(changelog)
      if (bullets === 0) {
        console.error(
          '✗ CHANGELOG.md: "## [Unreleased]" has no entries — refusing to create an empty [v' +
            version +
            '] release section (no files written)'
        )
        console.error(
          '  Add at least one bullet under ## [Unreleased] before running pnpm version:bump'
        )
        return 1
      }
      changelogDate = new Date().toISOString().slice(0, 10)
      const replacement =
        '## [Unreleased]\n\n## [v' + version + '] — ' + changelogDate
      changelogUpdate =
        changelog.slice(0, unreleasedIdx) +
        replacement +
        changelog.slice(unreleasedIdx + '## [Unreleased]'.length)
    }
  }

  // 4. Write every computed file.
  for (const { rel, content } of updates) {
    try {
      fs.writeFileSync(path.resolve(__dirname, '..', rel), content)
    } catch (e) {
      console.error('✗ ' + rel + ': cannot write — ' + e.message)
      return 1
    }
    console.log('✓ ' + rel + ': version → ' + version)
  }

  try {
    fs.writeFileSync(templatePath, templateUpdated)
  } catch (e) {
    console.error('✗ ' + TEMPLATE + ': cannot write — ' + e.message)
    return 1
  }
  console.log('✓ ' + TEMPLATE + ': 4 project image tags → ' + version)

  if (changelogUpdate !== null) {
    try {
      fs.writeFileSync(clPath, changelogUpdate)
    } catch (e) {
      console.error('✗ CHANGELOG.md: cannot write — ' + e.message)
      return 1
    }
    console.log('✓ CHANGELOG.md: [Unreleased] → [v' + version + '] — ' + changelogDate)
  } else {
    console.log('· CHANGELOG.md: [v' + version + '] already present — no-op')
  }

  console.log(
    'Version bump complete: ' +
      version +
      ' (6 package.json + 2 Tauri + template + CHANGELOG)'
  )
  return 0
}

module.exports = {
  main,
  FILES,
  CHANGELOG,
  SEMVER_RE,
  bumpCargoToml,
  TEMPLATE,
  bumpTemplateImages,
}

// CLI entrypoint — only runs when invoked directly, not when required by tests.
if (require.main === module) {
  process.exit(main(process.argv.slice(2)))
}
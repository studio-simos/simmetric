#!/usr/bin/env node
/**
 * Changelog discipline verifier (Phase 173, CL-01 / D-01 / D-02 / D-03).
 *
 * Asserts three things about the repo's CHANGELOG.md:
 *
 * 1. CL-01 / D-01 / D-11 — a range touching source files must add at least one
 *    bullet (`- ` or `* ` prefixed line) under `## [Unreleased]`. Source files
 *    are `packages/<pkg>/src/**` (excluding `__tests__` dirs at ANY depth under
 *    `src/`) plus `packages/<pkg>/prisma/**`, `prisma/**`, `src-tauri/**`,
 *    `docker/**`, and `.github/workflows/**` (D-11 extended scope).
 *    Category headers (`### Added`) without bullets do NOT count as content.
 *    Test-only / docs-only changes (and changes outside that scope) need no entry.
 *
 * 2. CL-02 / D-03 — pragmatic Keep-a-Changelog 1.1.0 format validation of the
 *    project's ESTABLISHED conventions: the `## [Unreleased]` header exists,
 *    every other `## [` header matches `## [vX.Y.Z] — YYYY-MM-DD` (em-dash,
 *    `v` prefix, OPTIONAL patch component, optional ` — Title` suffix), and
 *    every `### ` category header is from the allowlist (incl. the custom
 *    `Breaking changes — operator action required` + `Infrastructure`).
 *    Version links at the bottom are NOT required. This is the SAME format
 *    `scripts/version-bump.cjs` generates (D-03) and `release.yml`'s awk
 *    extraction depends on (`## [TAG]` header shape staying stable).
 *
 * 3. Language (2026-12-05) — CHANGELOG.md is the VERBATIM source of the GitHub
 *    Release notes (`release.yml` → "Extract release notes from CHANGELOG.md"),
 *    so narrative prose must be English. A per-section heuristic strips
 *    non-prose spans (inline/fenced code, URLs, HTML comments, Markdown link
 *    targets) and quoted literals (verbatim UI/error strings), then flags a
 *    section carrying at least `ITALIAN_MIN_MARKERS` distinct Italian tokens.
 *    The check applies to the WHOLE file, including released sections.
 *
 * Diff-based range detection (D-02, hardened by D-11): the changed files come
 * from the FULL pushed/PR range, never from `HEAD~1`:
 *   - when `CHANGELOG_BASE_SHA` is a non-empty, non-zero SHA, run
 *     `git diff --name-only <base>...<head>` (head = `CHANGELOG_HEAD_SHA` or
 *     `HEAD`);
 *   - otherwise, for a PR (`GITHUB_BASE_REF` set) or push with no base, run
 *     `git diff --name-only origin/main...HEAD` (three-dot merge-base diff).
 * A git failure (missing `origin/main`, shallow history) is fail-LOUD exit 1 —
 * a gate that cannot see the diff must fail, never silently pass.
 *
 * Source-touch scope (D-11): `packages/<pkg>/src/**` excluding `__tests__` at
 * any depth, plus `packages/<pkg>/prisma/**`, root `prisma/**`, `src-tauri/**`,
 * `docker/**`, and `.github/workflows/**`.
 *
 * Release completeness (D-11): when the range touches source files, the
 * newest released section (the first `## [vX.Y.Z] — …` after `[Unreleased]`)
 * must contain at least one bullet. Historical sections are exempt.
 *
 * The gate is READ-ONLY: it never modifies CHANGELOG.md (the v1.5 section
 * rename happens in Phase 175 via `version:bump`).
 *
 * Exit-code contract (mirrors `version-check.cjs`):
 *   0 = format valid AND prose is English AND (no source-touching files OR
 *       [Unreleased] has bullets AND the newest released section has bullets)
 *   1 = format violation, OR Italian prose detected, OR source-touching range
 *       with empty [Unreleased] or empty newest released section, OR
 *       CHANGELOG.md unreadable, OR git diff failed
 *
 * Plain-Node CJS Script Pattern: zero deps (only `node:fs` / `node:path` /
 * `node:child_process`), `main()` returns the exit code (the thin
 * `if (require.main === module)` wrapper performs the actual exit),
 * `module.exports` for testability. Paths resolve relative to `__dirname`
 * (NOT `process.cwd()`), so the script is location-independent.
 *
 * Testability: tests require `{ main }` and assert on the returned code,
 * stubbing `fs.readFileSync` + `child_process.execSync` via the
 * require-cache-clear + injection pattern from `version-check.test.cjs`.
 */

const fs = require('node:fs')
const path = require('node:path')
const { execSync } = require('node:child_process')

const CHANGELOG = 'CHANGELOG.md'

// D-03: category allowlist (em-dash U+2014 in the Breaking-changes entry —
// copied verbatim from CHANGELOG.md line 85).
const CATEGORIES = [
  'Added',
  'Changed',
  'Fixed',
  'Removed',
  'Security',
  'Breaking changes — operator action required',
  'Infrastructure',
]

// D-03: released header format — em-dash, `v` prefix, OPTIONAL patch component
// (the current file's two-part `v1.4`/`v1.3` headers MUST match), optional
// ` — Title` suffix. The same format version-bump.cjs generates.
const RELEASED_HEADER_RE = /^## \[v\d+\.\d+(\.\d+)?\] — \d{4}-\d{2}-\d{2}( — .+)?$/

// D-02: the `packages/*/src/**` scope filter (extended by D-11 below).
const SRC_RE = /^packages\/[^/]+\/src\//

// D-02: the exclusion — matches `__tests__` at ANY depth under `src/`
// (e.g. `packages/server/src/__tests__/`, `packages/server/src/agent/__tests__/`,
// `packages/frontend/src/components/ui/__tests__/`). A top-level-only regex
// would false-positive exit 1 on test-only PRs touching nested test dirs.
const TESTS_RE = /^packages\/[^/]+\/src\/(?:[^/]+\/)*__tests__\//

// D-11: extended source-touch paths beyond `packages/*/src/**` — Prisma schema
// and migrations, the Tauri desktop shell, Docker images/compose, and CI
// workflows all change shipped behaviour and need a changelog entry.
const EXTRA_SOURCE_RES = [
  /^packages\/[^/]+\/prisma\//,
  /^prisma\//,
  /^src-tauri\//,
  /^docker\//,
  /^\.github\/workflows\//,
]

// D-11: SHA guards for the explicit base/head env. All-zeros means GitHub's
// "no previous commit" sentinel (new branch / manual dispatch); anything else
// must be a hex SHA so it cannot smuggle shell metacharacters into execSync.
const ZERO_SHA_RE = /^0+$/
const SHA_RE = /^[0-9a-f]{4,64}$/i

// Language gate (2026-12-05): CHANGELOG.md is the VERBATIM source of the
// GitHub Release notes (`release.yml` → "Extract release notes from
// CHANGELOG.md"), so every narrative sentence must be written in English.
// The check is a high-precision heuristic, not a language identifier: it
// strips all non-prose spans (inline/fenced code, URLs, HTML comments,
// Markdown link targets) and quoted literals (which may legitimately quote
// an Italian UI/error string verbatim), then counts DISTINCT Italian tokens.
// A section is flagged when at least ITALIAN_MIN_MARKERS distinct markers
// survive — one incidental token (a product name, an Italian label) does not
// fail the gate, a real Italian sentence does. Keep the list conservative:
// shared English words (`per`, `con`, `non`, `file`, `test`, `model`, ...)
// are deliberately absent.
const ITALIAN_MIN_MARKERS = 2
const ITALIAN_MARKERS = [
  // unmistakable function words / accented forms
  'è', 'più', 'già', 'però', 'perché', 'poiché', 'affinché', 'nonché', 'bensì', 'così',
  'cioè', 'città', 'virtù', 'può', 'ciò', 'sarà', 'hanno', 'sono', 'viene', 'vengono',
  'venga', 'della', 'delle', 'degli', 'dello', 'nella', 'nelle', 'negli', 'nello',
  'alla', 'alle', 'allo', 'agli', 'sulla', 'sulle', 'sullo', 'sugli',
  'dal', 'dai', 'dalla', 'dalle', 'dallo', 'dagli',
  'del', 'dei', 'al', 'sul', 'sui', 'nel', 'nei',
  'questo', 'questa', 'questi', 'queste', 'quello', 'quella', 'quelli', 'quelle',
  'anche', 'ancora', 'senza', 'ogni', 'quindi', 'ovvero', 'invece', 'durante',
  'attraverso', 'entro', 'oltre', 'sotto', 'sopra', 'nessun', 'nessuna',
  'alcun', 'alcuna', 'proprio', 'propria', 'stesso', 'stessa', 'stessi', 'stesse',
  'tramite', 'presso', 'qualora', 'altrimenti',
  // Italian changelog participles (Italian-only forms)
  'rimosso', 'rimossa', 'rimossi', 'rimosse', 'aggiunto', 'aggiunta', 'aggiunti', 'aggiunte',
  'corretto', 'corretta', 'corretti', 'corrette', 'risolto', 'risolta', 'risolti', 'risolte',
  'introdotto', 'introdotta', 'introdotti', 'introdotte', 'sostituito', 'sostituita',
  'sostituiti', 'sostituite', 'aggiornato', 'aggiornata', 'aggiornati', 'aggiornate',
  'eliminato', 'eliminata', 'eliminati', 'eliminate', 'spostato', 'spostata',
  'spostati', 'spostate', 'esteso', 'estesa', 'estesi', 'estese',
  'documentato', 'documentata', 'documentati', 'documentate',
  'verificato', 'verificata', 'verificati', 'verificate',
  'rinominato', 'rinominata', 'rinominati', 'rinominate',
  'abilitato', 'abilitata', 'disabilitato', 'disabilitata',
  'configurato', 'configurata', 'configurati', 'configurate',
  'implementato', 'implementata', 'implementati', 'implementate',
  // Italian nouns used throughout this changelog
  'correzione', 'correzioni', 'modifica', 'modifiche', 'aggiunta', 'aggiunte',
  'rimozione', 'rimozioni', 'aggiornamento', 'aggiornamenti', 'impostazioni',
  'impostazione', 'configurazione', 'configurazioni', 'documentazione',
  'migrazione', 'migrazioni', 'fornitore', 'fornitori', 'riga', 'righe',
  'colonna', 'colonne', 'tabella', 'tabelle', 'chiave', 'chiavi',
  'segreto', 'segreti', 'errore', 'errori', 'messaggio', 'messaggi',
  'permesso', 'permessi', 'richiesta', 'richieste',
  'risposta', 'risposte', 'verifica', 'verifiche', 'esecuzione', 'esecuzioni',
  'installazione', 'installazioni', 'autenticazione', 'autorizzazione',
  'cancellazione', 'creazione', 'lettura', 'scrittura', 'scritture',
  'pianificazione', 'salvataggio', 'caricamento', 'esportazione', 'importazione',
  'notifica', 'notifiche', 'pannello', 'pannelli', 'pagina', 'pagine',
  'sezione', 'sezioni', 'elenco', 'liste', 'lista', 'valore', 'valori',
  'campo', 'campi', 'pulsante', 'pulsanti', 'finestra', 'finestre',
  'barra', 'barre', 'icona', 'icone', 'immagine', 'immagini',
  'cartella', 'cartelle', 'progetto', 'progetti', 'azienda', 'aziende',
  'organizzazione', 'organizzazioni', 'licenza', 'licenze', 'ambiente', 'ambienti',
  'produzione', 'sviluppo', 'comando', 'comandi', 'pacchetto', 'pacchetti',
  'dipendenza', 'dipendenze', 'versione', 'versioni', 'modello', 'modelli',
  'rischio', 'rischi', 'difetto', 'difetti', 'comportamento', 'comportamenti',
  'esattamente', 'direttamente', 'silenziosamente', 'immediatamente',
  'attivazione', 'disattivazione', 'selezione', 'selezioni', 'invocazione',
  'traduzione', 'comparazione', 'comparazioni', 'funzione', 'funzioni',
  'registrazione', 'registrazioni', 'protezione', 'montaggio',
  'rimontaggio', 'riparazione', 'riparazioni', 'fallimento', 'fallimenti',
  'risoluzione', 'risoluzioni', 'validazione', 'intercettazione',
  'destinazione', 'destinazioni', 'definizione', 'definizioni',
  'partizione', 'partizioni', 'partizionamento', 'riallineamento',
  'rigenerazione', 'documento', 'documenti', 'argomento', 'argomenti',
  'informazioni', 'mutazione', 'mutazioni', 'esenzione', 'esenzioni',
  'motivazione', 'motivazioni', 'ricalibrazione', 'violazione', 'violazioni',
  'duplicazione', 'sostituzione', 'assegnazione', 'dichiarazione',
  'invalidazione', 'corruzione', 'restrizioni', 'conversazione',
  'conversazioni', 'spiegazione', 'misurazione', 'ordinamento',
  'arricchimento', 'estrazione',
]

// Non-prose spans that may legitimately contain Italian text: inline/fenced
// code, URLs, HTML comments, Markdown link targets, and quoted literals
// (straight, curly and guillemet) — the last ones are runtime UI/error
// strings quoted verbatim, not narrative prose.
const NON_PROSE_RES = [
  /```[\s\S]*?```/g,
  /`[^`\n]*`/g,
  /<!--[\s\S]*?-->/g,
  /https?:\/\/\S+/g,
  /«[^»]*»/g,
  /“[^”]*”/g,
  /"[^"]*"/gs,
]
const ITALIAN_SUFFIX_RE = /\b[a-zà-ù]+(?:zione|zioni|mente|ità|aggio|aggi|mento|menti)\b/gi

/**
 * Remove every non-prose span from a changelog fragment, leaving only the
 * narrative text the language heuristic should inspect.
 * @param {string} text
 * @returns {string}
 */
function stripNonProse(text) {
  let out = text
  for (const re of NON_PROSE_RES) out = out.replace(re, ' ')
  // Keep the visible label of a Markdown link, drop the target.
  return out.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
}

/**
 * Return the set of distinct Italian markers found in the narrative prose.
 * Markers are matched as whole words (accented letters included) plus the
 * unambiguous Italian suffixes (-zione, -zioni, -mente, -ità, -aggio,
 * -mento, -menti).
 * @param {string} text
 * @returns {Set<string>}
 */
function findItalianMarkers(text) {
  const prose = stripNonProse(text).toLowerCase()
  const found = new Set()
  for (const marker of ITALIAN_MARKERS) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp('(^|[^a-zà-ù])' + escaped + '(?![a-zà-ù])', 'i')
    if (re.test(prose)) found.add(marker)
  }
  for (const suffix of prose.match(ITALIAN_SUFFIX_RE) || []) {
    found.add(suffix.toLowerCase())
  }
  return found
}

/**
 * Scan each `## [` section (plus the preamble) and report sections whose
 * narrative prose carries at least `ITALIAN_MIN_MARKERS` distinct Italian
 * markers.
 * @param {string} changelog full CHANGELOG.md content
 * @returns {{ header: string, markers: string[] }[]}
 */
function findItalianSections(changelog) {
  const sections = []
  let current = { header: '(preamble)', lines: [] }
  for (const line of changelog.split('\n')) {
    if (line.startsWith('## [')) {
      sections.push(current)
      current = { header: line, lines: [] }
      continue
    }
    current.lines.push(line)
  }
  sections.push(current)

  const violations = []
  for (const section of sections) {
    const markers = findItalianMarkers(section.lines.join('\n'))
    if (markers.size >= ITALIAN_MIN_MARKERS) {
      violations.push({ header: section.header, markers: [...markers].sort() })
    }
  }
  return violations
}

/**
 * Count bullet lines under the `## [Unreleased]` section (D-01).
 * Scans from the `## [Unreleased]` line to the next `## [` header or EOF
 * (the section may be LAST — read to EOF). Counts lines whose trimmed form
 * starts with `- ` or `* ` (bullet lines). Category headers (`### ...`),
 * whitespace-only lines, and `---` separators do NOT count.
 * Returns 0 when the header is absent.
 * @param {string} changelog full CHANGELOG.md content
 * @returns {number} bullet count under [Unreleased]
 */
function countUnreleasedBullets(changelog) {
  const headerIdx = changelog.indexOf('## [Unreleased]')
  if (headerIdx === -1) return 0
  const fromHeader = changelog.slice(headerIdx + '## [Unreleased]'.length)
  // Next `## [` header after the [Unreleased] line, or EOF.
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
 * Parse `## [` sections and count bullet lines (`- ` / `* `) in each.
 * Category headers, blank lines and `---` separators do not count.
 * @param {string} changelog full CHANGELOG.md content
 * @returns {{ header: string, bullets: number }[]}
 */
function parseSections(changelog) {
  const sections = []
  let current = null
  for (const line of changelog.split('\n')) {
    if (line.startsWith('## [')) {
      if (current !== null) sections.push(current)
      current = { header: line, bullets: 0 }
      continue
    }
    if (current === null) continue
    const trimmed = line.trim()
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) current.bullets++
  }
  if (current !== null) sections.push(current)
  return sections
}

/**
 * Locate the newest released section: the first released header matching
 * `RELEASED_HEADER_RE` after `## [Unreleased]` (or the first released header
 * when `[Unreleased]` is absent). Historical sections are never inspected.
 * @param {string} changelog full CHANGELOG.md content
 * @returns {{ header: string, bullets: number }|null}
 */
function findNewestReleasedSection(changelog) {
  const sections = parseSections(changelog)
  const unreleasedIdx = sections.findIndex((section) =>
    section.header.startsWith('## [Unreleased]')
  )
  const candidates = unreleasedIdx === -1 ? sections : sections.slice(unreleasedIdx + 1)
  for (const section of candidates) {
    if (RELEASED_HEADER_RE.test(section.header)) return section
  }
  return null
}

/**
 * D-11 source-touch predicate: `packages/<pkg>/src/**` excluding `__tests__` at
 * any depth, plus Prisma schema/migrations, the Tauri shell, Docker and workflows.
 * @param {string} file repo-relative path from `git diff --name-only`
 * @returns {boolean}
 */
function isSourceFile(file) {
  if (SRC_RE.test(file)) return !TESTS_RE.test(file)
  return EXTRA_SOURCE_RES.some((re) => re.test(file))
}

/**
 * Parse a package.json string and return its `version` field, or null.
 * @param {string} content
 * @returns {string|null}
 */
function readPackageVersion(content) {
  try {
    const parsed = JSON.parse(content)
    return typeof parsed.version === 'string' ? parsed.version : null
  } catch {
    return null
  }
}

/**
 * Resolve the base commit of the same range getChangedFiles() diffs:
 * the explicit CHANGELOG_BASE_SHA when set (non-empty, non-zero), otherwise
 * the merge-base of origin/main and the head ref. Returns null when the base
 * cannot be resolved (no git, no origin/main, invalid SHA).
 * @returns {string|null}
 */
function getRangeBase() {
  const baseRaw = (process.env.CHANGELOG_BASE_SHA || '').trim()
  const headRaw = (process.env.CHANGELOG_HEAD_SHA || '').trim()
  const head = headRaw.length > 0 ? headRaw : 'HEAD'
  if (head !== 'HEAD' && !SHA_RE.test(head)) return null
  if (baseRaw.length > 0 && !ZERO_SHA_RE.test(baseRaw)) {
    if (!SHA_RE.test(baseRaw)) return null
    return baseRaw
  }
  try {
    const out = execSync('git merge-base origin/main ' + head, { encoding: 'utf8' }).trim()
    return SHA_RE.test(out) ? out : null
  } catch {
    return null
  }
}

/**
 * Release-bump range predicate (#release-bump): `pnpm version:bump` renames
 * `## [Unreleased]` into `## [vX.Y.Z] — date` and bumps the root package.json
 * to the same version, leaving `[Unreleased]` empty by Keep-a-Changelog
 * convention. The bump commit touches the Tauri manifests (covered by the
 * D-11 source-touch set), so without this exemption the release commit itself
 * fails the `[Unreleased]` rule on its own push range.
 *
 * A range is a release-bump range when the head root package.json version
 * equals the newest released section's version AND the base commit's
 * package.json version differs (the bump happened inside this range). After
 * the release commit is pushed, the next push has base version === head
 * version, so the normal `[Unreleased]` rule applies again. The newest
 * released section's non-empty check still runs — the release section is the
 * changelog entry for this range.
 * @param {string} headPkgVersion version from the working tree's package.json
 * @param {{header: string}|null} newestRelease
 * @returns {boolean}
 */
function isReleaseBumpRange(headPkgVersion, newestRelease) {
  if (!headPkgVersion || newestRelease === null) return false
  const match = newestRelease.header.match(/^## \[v(\d+\.\d+(?:\.\d+)?)(?:[^\]]*)\]/)
  if (!match) return false
  if (match[1] !== headPkgVersion) return false
  const base = getRangeBase()
  if (!base || !SHA_RE.test(base)) return false
  try {
    const basePkg = execSync('git show ' + base + ':package.json', { encoding: 'utf8' })
    const baseVersion = readPackageVersion(basePkg)
    return baseVersion !== null && baseVersion !== headPkgVersion
  } catch {
    return false
  }
}

/**
 * Validate the CHANGELOG format (CL-02 / D-03):
 *   (1) the literal `## [Unreleased]` header exists;
 *   (2) every other `## [` header matches `RELEASED_HEADER_RE`;
 *   (3) every `### ` category header is in `CATEGORIES`.
 * Version links at the bottom are NOT validated (D-03 item 4).
 * `ok` is true only when `errors` is empty.
 * @param {string} changelog full CHANGELOG.md content
 * @returns {{ ok: boolean, errors: string[] }}
 */
function validateFormat(changelog) {
  const errors = []
  if (!changelog.split('\n').includes('## [Unreleased]')) {
    errors.push('missing "## [Unreleased]" header')
  }
  for (const line of changelog.split('\n')) {
    if (!line.startsWith('## [')) continue
    if (line.startsWith('## [Unreleased]')) continue
    if (!RELEASED_HEADER_RE.test(line)) {
      errors.push('released header does not match "## [vX.Y.Z] — YYYY-MM-DD": ' + line)
    }
  }
  for (const line of changelog.split('\n')) {
    if (!line.startsWith('### ')) continue
    const category = line.slice('### '.length).trim()
    if (CATEGORIES.indexOf(category) === -1) {
      errors.push('unknown category header (allowlist: ' + CATEGORIES.join(', ') + '): ' + line)
    }
  }
  return { ok: errors.length === 0, errors }
}

/**
 * Compute the changed files of the current change (D-02, hardened by D-11):
 *   - explicit `CHANGELOG_BASE_SHA` (non-empty, not all zeros) and
 *     `CHANGELOG_HEAD_SHA` (default `HEAD`): `git diff --name-only <base>...<head>`
 *     (three-dot merge-base diff — the FULL pushed range, never `HEAD~1`);
 *   - otherwise `git diff --name-only origin/main...HEAD` (PR and fallback).
 * On execSync failure (missing `origin/main`, shallow history): prints a ✗
 * error + hint and returns `null` (fail-loud — a gate that cannot see the diff
 * must fail, never silently pass).
 * @returns {string[]|null} changed file paths, or null on git failure
 */
function getChangedFiles() {
  const baseRaw = (process.env.CHANGELOG_BASE_SHA || '').trim()
  const headRaw = (process.env.CHANGELOG_HEAD_SHA || '').trim()
  const head = headRaw.length > 0 ? headRaw : 'HEAD'
  let cmd
  if (baseRaw.length > 0 && !ZERO_SHA_RE.test(baseRaw)) {
    if (!SHA_RE.test(baseRaw)) {
      console.error('✗ invalid CHANGELOG_BASE_SHA (expected a hex SHA): ' + baseRaw)
      return null
    }
    if (head !== 'HEAD' && !SHA_RE.test(head)) {
      console.error('✗ invalid CHANGELOG_HEAD_SHA (expected a hex SHA or HEAD): ' + head)
      return null
    }
    cmd = 'git diff --name-only ' + baseRaw + '...' + head
  } else {
    // PR context (`GITHUB_BASE_REF` set) and the no-base fallback both use the
    // merge-base diff against origin/main.
    cmd = 'git diff --name-only origin/main...HEAD'
  }
  let out
  try {
    out = execSync(cmd, { encoding: 'utf8' })
  } catch (e) {
    console.error('✗ cannot compute changed files — ' + e.message)
    console.error('  Run with a full clone (fetch-depth: 0) or `git fetch origin main`')
    return null
  }
  return out
    .split('\n')
    .map((f) => f.trim())
    .filter((f) => f.length > 0)
}

/**
 * The changelog discipline gate. Returns the exit code (0 = pass, 1 = fail).
 * Does NOT call `process.exit` — the CLI wrapper does that.
 * @returns {number} 0 on pass, 1 on failure
 */
function main(options = {}) {
  const clPath = path.resolve(__dirname, '..', CHANGELOG)
  let changelog
  try {
    changelog = fs.readFileSync(clPath, 'utf8')
  } catch (e) {
    console.error('✗ cannot read ' + CHANGELOG + ' — ' + e.message)
    return 1
  }

  // CL-02 is unconditional: format errors are ALWAYS fatal.
  const format = validateFormat(changelog)
  if (!format.ok) {
    for (const err of format.errors) {
      console.error('✗ ' + CHANGELOG + ': ' + err)
    }
    return 1
  }

  // Language gate: the CHANGELOG is the verbatim source of the GitHub Release
  // notes, so Italian narrative prose is a release-notes defect, not a style
  // preference. Quoted literals and code are exempt (stripNonProse).
  const italianSections = findItalianSections(changelog)
  if (italianSections.length > 0) {
    for (const section of italianSections) {
      console.error(
        '✗ ' + CHANGELOG + ': Italian prose in ' + section.header +
          ' (markers: ' + section.markers.slice(0, 8).join(', ') +
          (section.markers.length > 8 ? ', …' : '') + ')'
      )
    }
    console.error('  Write the changelog and the release notes in English. Keep literal UI/error strings quoted verbatim.')
    return 1
  }

  // Language-only mode: Docs Guard runs this script on a docs-only push, where
  // the main CI workflow (and its src-diff discipline) is skipped and the
  // checkout has no usable base for `git diff` (fetch-depth: 1). Format and
  // language still run; the "src changed ⇒ [Unreleased] bullet" rule does not.
  const languageOnly =
    options.languageOnly !== undefined
      ? options.languageOnly
      : process.env.CHANGELOG_LANGUAGE_ONLY === '1'
  if (languageOnly) {
    console.log('✓ format valid and prose is English (language-only mode: src-diff rule skipped)')
    return 0
  }

  // The public release repository is a whole-tree SNAPSHOT: every sync commit
  // rewrites packages/*/src/** relative to HEAD~1, and [Unreleased] is
  // intentionally empty because `pnpm version:bump` moved those bullets into
  // the released section. The "diff touches src" heuristic is meaningless
  // there. The private repo tracks `.planning/`; the publication snapshot
  // excludes it (prepare-public-release.cjs EXCLUDE), which is the marker.
  // `options.publicationSnapshot` lets the unit test pin the dev behaviour
  // from either tree.
  const publicationSnapshot =
    options.publicationSnapshot !== undefined
      ? options.publicationSnapshot
      : !fs.existsSync(path.resolve(__dirname, '..', '.planning'))
  if (publicationSnapshot) {
    console.log(
      '· publication snapshot (no .planning/): the src-diff changelog rule does not apply; format is valid'
    )
    return 0
  }

  const changed = getChangedFiles()
  if (changed === null) return 1

  // D-11 scope filter: packages/*/src/** minus __tests__, plus prisma/, src-tauri/,
  // docker/ and .github/workflows/.
  const srcFiles = changed.filter((f) => isSourceFile(f))
  if (srcFiles.length === 0) {
    console.log(
      '✓ no source changes (packages/*/src/** excluding __tests__/, prisma/, src-tauri/, docker/, .github/workflows/) — changelog entry not required'
    )
    return 0
  }

  const bullets = countUnreleasedBullets(changelog)

  // D-11 release completeness: the NEWEST released section must carry at
  // least one bullet when the range touches sources. Historical empty sections
  // (v0.17–v0.19, v0.18.0, …) are intentionally exempt.
  const newestRelease = findNewestReleasedSection(changelog)
  if (newestRelease !== null && newestRelease.bullets === 0) {
    console.error(
      '✗ newest released section has no entries while this range touches source files: ' +
        newestRelease.header
    )
    console.error(
      '  Add at least one bullet to the newest released section in CHANGELOG.md'
    )
    return 1
  }

  if (bullets === 0) {
    // Release-bump exemption: version:bump renames [Unreleased] into the
    // newest released section and bumps package.json to the same version in
    // this same range. The release section is the changelog entry for it.
    let headPkgVersion = null
    try {
      headPkgVersion = readPackageVersion(
        fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')
      )
    } catch {
      headPkgVersion = null
    }
    if (isReleaseBumpRange(headPkgVersion, newestRelease)) {
      console.log(
        '✓ release-bump range: [Unreleased] is empty by convention — newest released section ' +
          newestRelease.header +
          ' carries ' +
          newestRelease.bullets +
          ' entries (package.json ' +
          headPkgVersion +
          ' bumped in this range) — changelog discipline satisfied'
      )
      return 0
    }
    console.error(
      '✗ [Unreleased] has no entries but this range touches source files'
    )
    console.error('  Add a bullet under ## [Unreleased] in CHANGELOG.md (e.g. under ### Added)')
    return 1
  }

  console.log('✓ [Unreleased] has ' + bullets + ' entries — changelog discipline satisfied')
  return 0
}

module.exports = { main }

// CLI entrypoint — only runs when invoked directly, not when required by tests.
if (require.main === module) {
  process.exit(main())
}

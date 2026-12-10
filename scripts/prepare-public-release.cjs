/**
 * Public-release preparation (PUB-01-01, D-01/D-02).
 *
 * Assembles a clean publication tree from the tracked files of this repo
 * (git ls-files — never cp -r, never a directory copy) minus an explicit
 * exclude list, then runs machine gates on the OUTPUT tree:
 *
 *   --check mode:
 *     (a) personal-data grep  — author name / sfoschi / /home/simmetric /
 *                               Simmetric Studio / protonmail → exit 1 on any hit
 *     (b) branding-token grep — simmetric-family tokens → report hit count and
 *                               continue (Phase 133 clears them; hard-fails
 *                               only from PUB-02 onward)
 *     (c) negative assertions  — no license-tools/ dir in the output; the
 *                               published .gitignore must not mention
 *                               license-tools or .planning
 *     (d) exclusion assertions — output tree lacks .planning/, node_modules,
 *                               storage, dist, vibe_loop.sh,
 *                               istruzioni-widget-apikey.txt, the generated
 *                               src-tauri/{target,binaries,runtime} trees,
 *                               test-widget.html, .claude/ while containing
 *                               the tracked root .env.example, the regenerated
 *                               .env.test and the desktop source under
 *                               src-tauri/ (AGPL source accompanies the binary)
 *
 * Why .cjs (not .ts): runs under plain Node (no tsx), mirroring
 * packages/server/scripts/check-build-freshness.cjs — the only plain-Node CJS
 * script in the repo and the established analog for fs-only tooling.
 *
 * Exit-code contract: 0 = clean assembly and gates pass; 1 = gate failure
 * (grep hit, missing file, or negative assertion).
 */

const fs = require('fs');
const path = require('path');

const TOOL = '[prepare-public-release]';

// Anchored exclude list — every entry is a repo-relative path or glob.
// Source: 132-RESEARCH.md §Publication Manifest Draft (verified tracked
// inventory 2026-08-11). `.env*` is excluded EXCEPT the tracked root
// .env.example and the regenerated `.env.test` (kept for unit-test/E2E parity).
const EXCLUDE = [
  '.planning/',
  '.git/',
  '.claude/',
  '.vscode/',
  '.omo/',
  '.codegraph',
  'graphify-out/',
  'node_modules/',
  '.pnpm-store/',
  '.turbo/',
  '.jest-cache/',
  'test-results/',
  '.tmp-e2e/',
  'storage/',
  'dist/',
  'dist-widget/',
  '*.tsbuildinfo',
  'license-tools/',
  // Phase 265 (TAURI-05): the desktop source ships in the AGPL publication
  // tree, but only the source. These three trees are generated at build time
  // (cargo target, the downloaded Node/PG binaries and the staged runtime
  // payload) and are gitignored; the explicit entries keep them out even if
  // one ever becomes tracked. The inverse hazard: removing the whole
  // `src-tauri/` entry without these would publish a build tree.
  'src-tauri/target/',
  'src-tauri/binaries/',
  'src-tauri/runtime/',
  'packages/server/scripts.claude/',
  'e2e/.tmp/',
  '*.db',
  '*.db-journal',
  '.migration-audit.json',
  'test-widget.html',
  'vibe_loop.sh',
  'docs/hf-cache-layout-verdict.md',
  // Internal porting/design records (frontend porting plans, specs and
  // acceptance notes, including paid-tier design). They document past
  // decisions, not the published product. The boundary manifest under
  // packages/frontend/docs/boundary/ stays published (tier-boundary contract).
  'packages/frontend/docs/superpowers/',
  'packages/server/scripts/istruzioni-widget-apikey.txt',
  // Phase 266 (v0.39.0): the WordPress static self-test is dev-only. Its first
  // versions in the replayed range carried the maintainer's name as a negative
  // fixture (fixed at 283ab3c01 to build it at runtime), and the filtered
  // history replays those trees, so the personal-data gate refuses to publish
  // them. Excluding the file keeps the public history clean without rewriting
  // 320 dev commits; the self-test still runs in the dev repo (`pnpm
  // check:scripts` globs `scripts/*.test.cjs`).
  'scripts/wordpress-plugin-static.test.cjs',
];

// Tracked env files that MUST survive the `.env*` exclusion.
// The root .env.example is THE single exhaustive template (server + collector
// + widget schema keys, per-package sections). The per-package .env.example
// files were removed in the Phase 177 cleanup.
const ENV_KEEP = [
  '.env.example',
  'packages/server/.env.test',
];

// Output-tree assertions (d). Kept as module-level constants so the self-test
// asserts the same list the gate enforces instead of restating it.
const MUST_BE_ABSENT = [
  '.planning',
  'node_modules',
  'storage',
  'dist',
  'vibe_loop.sh',
  'packages/server/scripts/istruzioni-widget-apikey.txt',
  'src-tauri/target',
  'src-tauri/binaries',
  'src-tauri/runtime',
  'test-widget.html',
  '.claude',
  'packages/frontend/docs/superpowers',
];

// The AGPL source must accompany the desktop binary (TAURI-05): an accidental
// over-exclusion of src-tauri/ fails loudly here.
const MUST_BE_PRESENT = [
  '.env.example',
  'packages/server/.env.test',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'src-tauri/src/lib.rs',
];

// Files whose personal-data tokens are INTENTIONAL and must be excluded from
// the personal-data grep (the LICENSE copyright notice is the project
// attribution — the grep gate's `:!LICENSE` analog; THIS SCRIPT
// itself carries the token list as its configuration, so it must also be
// excluded from the output-tree gate — the source-tree gate uses `:!.planning`
// `:!LICENSE` `:!scripts/prepare-public-release.cjs`. CLA.md names the
// maintainer by design (contribution-rights attribution) and ships in the
// public repo today — verified `public/main:CLA.md`).
const PERSONAL_GREP_EXCLUDE = ['LICENSE', 'NOTICE', 'CLA.md', 'scripts/prepare-public-release.cjs'];

// Personal-data tokens — the real safety net (D-02). Any hit on the output
// tree exits 1.
const PERSONAL_PATTERNS = [
  "Simone Foschi",
  "sfoschi",
  "/home/simmetric",
  "Studio Simos",
  "protonmail",
];

// The copyright attribution line names the rights holder by design (it is the
// project notice, like LICENSE/NOTICE themselves). It is exempted LINE-WISE,
// never file-wise: a personal-data token anywhere else in the same file still
// fails the gate. Backslashes are stripped before the test so the assertion
// regex in scripts/license-artifacts.test.cjs matches as well.
const ATTRIBUTION_LINE = /Copyright \(C\) 2026 Simone Foschi \(Simmetric Chat\)/i;
function isAttributionLine(line) {
  return ATTRIBUTION_LINE.test(line.replace(/\\/g, ''));
}

// Old-name branding tokens — the gate targets the OLD name (simos-chat),
// which should be 0 after Phase 133's rename. Reported, not fatal.
// The NEW name (simmetric-chat) is expected in the output tree — it's the
// correct post-rename state, not a gate target.
const BRANDING_PATTERNS = [
  'simos-chat',
  'simoschat',
  '@simos-chat',
  'simos.chat',
];

/**
 * Paths that legitimately CONTAIN the branding patterns because they are the
 * scanner's own needles. Excluded from the report so the tool cannot count
 * itself (the personal-data gate already uses the same exclusion idiom).
 */
const BRANDING_GREP_EXCLUDE = ['scripts/prepare-public-release.cjs'];

function isExcluded(relPath) {
  for (const ex of EXCLUDE) {
    if (ex.endsWith('/')) {
      if (relPath === ex.slice(0, -1) || relPath.startsWith(ex)) return true;
    } else if (ex.includes('*')) {
      const re = new RegExp('^' + ex.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      if (re.test(relPath)) return true;
    } else if (relPath === ex) {
      return true;
    }
  }
  return false;
}

function isEnvKept(relPath) {
  return ENV_KEEP.includes(relPath);
}

function isEnvExcluded(relPath) {
  const base = path.basename(relPath);
  return base === '.env' || base.startsWith('.env.');
}

/**
 * Split a path list into the publishable subset and the excluded subset,
 * preserving the input order. The replay script consumes this so a per-commit
 * tree cannot drift from the working-tree assembler.
 * @param {string[]} paths repo-relative paths
 * @returns {{kept: string[], skipped: string[]}}
 */
function selectTrackedPaths(paths) {
  const kept = [];
  const skipped = [];
  for (const rel of paths) {
    if (isExcluded(rel) || (isEnvExcluded(rel) && !isEnvKept(rel))) {
      skipped.push(rel);
    } else {
      kept.push(rel);
    }
  }
  return { kept, skipped };
}

/**
 * Filter the private lines out of the published `.gitignore`: the bare
 * `license-tools/` entry and every `.planning` entry (including sub-paths such
 * as `.planning/graphs/`). The private repo legitimately mentions both; the
 * published copy must not.
 * @param {string} text
 * @returns {string}
 */
function sanitizeGitignoreContent(text) {
  return text
    .split('\n')
    .filter((l) => !/^\s*license-tools\/?\s*$/.test(l) && !/^\s*\.planning(\/.*)?\s*$/.test(l))
    .join('\n');
}

/**
 * Apply the publication content rules to one tracked file's bytes.
 *
 * - `package.json` / `packages/server/package.json`: strip the private sibling
 *   `link:` dependencies; the optional enterprise peer declaration stays.
 * - `pnpm-workspace.yaml` / `pnpm-lock.yaml`: strip the private `link:` overrides
 *   and importer blocks.
 * - Any other path: unchanged.
 *
 * Returns the original text (and an empty `removed`) when nothing changes, so
 * an unchanged file is never rewritten.
 * @param {string} relPath repo-relative path
 * @param {string} text file content
 * @returns {{text: string, removed: string[]}}
 */
function sanitizeManifestContent(relPath, text) {
  if (relPath === 'package.json' || relPath === 'packages/server/package.json') {
    const pkg = JSON.parse(text);
    const removed = [];
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const deps = pkg[section];
      if (!deps) continue;
      for (const name of PRIVATE_LINK_PACKAGES) {
        if (Object.prototype.hasOwnProperty.call(deps, name)) {
          delete deps[name];
          removed.push(name);
        }
      }
    }
    if (removed.length === 0) return { text, removed: [] };
    const trailing = text.endsWith('\n') ? '\n' : '';
    return { text: JSON.stringify(pkg, null, 2) + trailing, removed };
  }
  if (relPath === 'pnpm-workspace.yaml' || relPath === 'pnpm-lock.yaml') {
    const next = stripPrivateLinks(text);
    if (next === text) return { text, removed: [] };
    return { text: next, removed: ['private link entries'] };
  }
  return { text, removed: [] };
}

// Private sibling packages resolved through `link:` in the dev workspace.
// The sibling repos are private and absent from the publication tree, where
// pnpm would materialise a dangling symlink and turbo's package traversal
// aborts with ENOENT (Coolify, 2026-12-03:
// /app/packages/server/node_modules/@simmetric-chat/saas: No such file or
// directory). Strip them from the published manifests; the optional
// enterprise peer declaration stays — it is the plugin seam, not a link.
const PRIVATE_LINK_PACKAGES = ['@simmetric-chat/enterprise', '@simmetric-chat/saas'];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PRIVATE_NAMES = PRIVATE_LINK_PACKAGES.map(escapeRegExp).join('|');
// YAML override lines (`'@simmetric-chat/saas': link:../simmetric-saas`) and
// JSON dependency lines (`"@simmetric-chat/saas": "link:../../../simmetric-saas"`).
const PRIVATE_LINK_LINE_RE = new RegExp(String.raw`^\s*['"]?(${PRIVATE_NAMES})['"]?:\s*"?link:`);
// pnpm-lock importers: a bare key followed by specifier/version link entries.
const PRIVATE_BLOCK_HEADER_RE = new RegExp(String.raw`^\s*['"]?(${PRIVATE_NAMES})['"]?:\s*$`);

function hasPrivateImporterBlock(lines, index) {
  return (
    PRIVATE_BLOCK_HEADER_RE.test(lines[index]) &&
    /^\s*specifier:\s*link:/.test(lines[index + 1] || '') &&
    /^\s*version:\s*link:/.test(lines[index + 2] || '')
  );
}

/** Remove every private sibling `link:` entry from a manifest or lockfile. */
function stripPrivateLinks(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const isBlock = hasPrivateImporterBlock(lines, i);
    if (!isBlock && !PRIVATE_LINK_LINE_RE.test(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    if (isBlock) i += 2;
    // Drop a comment block directly above that documents the removed entry.
    while (
      out.length > 0 &&
      /^\s*#/.test(out[out.length - 1]) &&
      /saas|enterprise/i.test(out[out.length - 1])
    ) {
      out.pop();
    }
  }
  return out.join('\n');
}

/**
 * Strip private sibling `link:` references from the assembled tree. Both the
 * working-tree assembler and the commit-history replay go through
 * `sanitizeManifestContent`, so the two cannot drift.
 * @param {string} outDir absolute path to the output tree
 * @returns {string[]} human-readable removals
 */
function sanitizePrivateLinks(outDir) {
  const removed = [];
  for (const rel of [
    'package.json',
    'packages/server/package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
  ]) {
    const file = path.join(outDir, rel);
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, 'utf8');
    const { text, removed: entries } = sanitizeManifestContent(rel, before);
    if (entries.length > 0) {
      fs.writeFileSync(file, text);
      for (const entry of entries) removed.push(`${rel}: ${entry}`);
    }
  }
  return removed;
}

/**
 * List private sibling `link:` references still present in the tree.
 * @param {string} outDir absolute path to the output tree
 * @returns {string[]} `file:line` hits
 */
function findPrivateLinks(outDir) {
  const hits = [];
  for (const rel of [
    'package.json',
    'packages/server/package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
  ]) {
    const file = path.join(outDir, rel);
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (PRIVATE_LINK_LINE_RE.test(line) || hasPrivateImporterBlock(lines, i)) {
        hits.push(`${rel}:${i + 1}`);
      }
    });
  }
  return hits;
}

/**
 * Assemble the publication tree: copy every tracked file (git ls-files) that
 * is not excluded into `outDir`, preserving relative paths.
 * @param {string} outDir absolute path to the output directory
 * @returns {{copied: number, skipped: string[]}}
 */
function assemble(outDir) {
  const { execSync } = require('child_process');
  const tracked = execSync('git ls-files', { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);

  const { kept, skipped } = selectTrackedPaths(tracked);
  let copied = 0;

  for (const rel of kept) {
    const src = path.resolve(rel);
    const dst = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    copied++;
  }
  return { copied, skipped };
}

/**
 * Run the output-tree gates. Returns an array of failure messages (empty =
 * all gates pass).
 * @param {string} outDir absolute path to the output tree
 * @returns {string[]}
 */
function runGates(outDir) {
  const failures = [];
  const { execFileSync } = require('child_process');

  // (a) personal-data grep — fatal (LICENSE/NOTICE excluded: intentional
  // copyright; the attribution line is exempt line-wise everywhere else)
  for (const pat of PERSONAL_PATTERNS) {
    try {
      const hits = execFileSync(
        'grep',
        ['-rl', '--include=*', '-e', pat, '.'],
        { cwd: outDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      const filtered = hits
        .split('\n')
        .filter((f) => !PERSONAL_GREP_EXCLUDE.some((x) => f === './' + x || f.endsWith('/' + x)))
        .filter((f) => {
          try {
            const text = fs.readFileSync(path.join(outDir, f), 'utf8');
            return text.split('\n').some((line) => line.includes(pat) && !isAttributionLine(line));
          } catch {
            return true;
          }
        })
        .join('\n');
      if (filtered) failures.push(`personal-data token "${pat}" found in output tree:\n${filtered}`);
    } catch {
      // grep exit 1 = no matches — expected
    }
  }

  // (b) branding-token grep — report only (Phase 133 clears).
  // The tool itself carries the four patterns as literals, so a naive scan
  // counts the scanner as a hit. Excluded by path (the PERSONAL_GREP_EXCLUDE
  // idiom above) and counted as UNIQUE files: a file matching two patterns is
  // one file to fix, not two.
  const brandingHits = new Set();
  for (const pat of BRANDING_PATTERNS) {
    try {
      const hits = execFileSync(
        'grep',
        ['-rl', '--include=*', '-e', pat, '.'],
        { cwd: outDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      for (const hit of hits.split('\n')) {
        if (!hit) continue;
        if (BRANDING_GREP_EXCLUDE.some((x) => hit === './' + x || hit.endsWith('/' + x))) continue;
        brandingHits.add(hit);
      }
    } catch {
      // no matches
    }
  }
  const brandingCount = brandingHits.size;
  console.log(`${TOOL} old-name branding-token hits in output tree: ${brandingCount} (expected 0 post-rename)`);

  // (c) negative assertions
  if (fs.existsSync(path.join(outDir, 'license-tools'))) {
    failures.push('license-tools/ present in output tree — must never ship');
  }
  const pubGitignore = path.join(outDir, '.gitignore');
  if (fs.existsSync(pubGitignore)) {
    // The private repo's .gitignore legitimately mentions license-tools
    // (line 65) and .planning — the PUBLISHED copy must not. Filter those
    // lines out of the copied file so the negative assertion holds.
    const gi = fs.readFileSync(pubGitignore, 'utf8');
    // Match the bare entry AND its sub-paths: `.gitignore` also pins the
    // regenerated graph artifacts under `.planning/graphs/`, so an exact-line
    // filter left the assertion below red for a private path that the
    // published copy cannot contain at all.
    const filtered = sanitizeGitignoreContent(gi);
    if (filtered !== gi) {
      fs.writeFileSync(pubGitignore, filtered);
      console.log(`${TOOL} filtered license-tools/.planning lines from published .gitignore`);
    }
    if (fs.readFileSync(pubGitignore, 'utf8').includes('license-tools')) {
      failures.push('published .gitignore mentions license-tools');
    }
    if (fs.readFileSync(pubGitignore, 'utf8').includes('.planning')) {
      failures.push('published .gitignore mentions .planning');
    }
  }

  // (d) exclusion assertions
  for (const p of MUST_BE_ABSENT) {
    if (fs.existsSync(path.join(outDir, p))) {
      failures.push(`excluded path present in output tree: ${p}`);
    }
  }
  for (const p of MUST_BE_PRESENT) {
    if (!fs.existsSync(path.join(outDir, p))) {
      failures.push(`required file missing from output tree: ${p}`);
    }
  }

  // (e) private sibling links — a `link:` target outside the published tree
  // makes pnpm materialise a dangling symlink and turbo abort the build.
  const privateLinks = findPrivateLinks(outDir);
  if (privateLinks.length > 0) {
    failures.push('private sibling link(s) present in output tree:\n' + privateLinks.join('\n'));
  }

  return failures;
}

function main() {
  const ROOT = path.resolve(__dirname, '..');
  const OUT = path.join(ROOT, '.public-release');

  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    console.error(`${TOOL} not inside a git worktree — refusing to run.`);
    process.exit(1);
  }

  const { copied, skipped } = assemble(OUT);
  console.log(`${TOOL} copied ${copied} tracked files to ${OUT}`);
  console.log(`${TOOL} skipped ${skipped.length} excluded paths`);

  const stripped = sanitizePrivateLinks(OUT);
  if (stripped.length > 0) {
    console.log(`${TOOL} stripped ${stripped.length} private sibling link reference(s): ${stripped.join(', ')}`);
  }

  const failures = runGates(OUT);
  if (failures.length) {
    console.error(`${TOOL} ${failures.length} gate failure(s):\n` + failures.join('\n'));
    process.exit(1);
  }
  console.log(`${TOOL} OK — publication tree is clean (personal-data gate, negative assertions, exclusions)`);
}

if (require.main === module) main();

module.exports = {
  assemble,
  runGates,
  isExcluded,
  isEnvKept,
  isEnvExcluded,
  selectTrackedPaths,
  sanitizeGitignoreContent,
  sanitizeManifestContent,
  stripPrivateLinks,
  isAttributionLine,
  sanitizePrivateLinks,
  findPrivateLinks,
  EXCLUDE,
  ENV_KEEP,
  MUST_BE_ABSENT,
  MUST_BE_PRESENT,
  PERSONAL_PATTERNS,
  PERSONAL_GREP_EXCLUDE,
  BRANDING_PATTERNS,
  PRIVATE_LINK_PACKAGES,
};

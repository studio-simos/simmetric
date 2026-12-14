#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/security-pins-check.cjs
 *
 * INVARIANT: every security fix whose shape a unit test cannot see (a CSP
 * header, a workflow permission scope, an allowlist, an inventory) has a
 * persistent static pin here. Without this gate, correcting a class once does
 * not stop it from silently returning; the pin makes the correction a
 * contract instead of a memory.
 *
 * Phase 252 / SEC-07 (D-09) — thirteen rules:
 *
 *   rule-1  app CSP header emitted in server.ts + nonce registrar imported;
 *           router.tsx reads the nonce getter (S-251-12 app half).
 *   rule-2  widget bootstrap mounts the per-widget CORS predicate (never bare
 *           cors()), the loader emits the scoped CSP header, and the builder
 *           never uses the implicit-origin keyword `'self'` (S-251-12).
 *   rule-3  release.yml has no workflow-level `contents: write`; the
 *           publishing job declares it (S-251-19).
 *   rule-4  ci.yml and docs-guard.yml verify the gitleaks checksum
 *           (`sha256sum -c`) (S-251-18).
 *   rule-5  the collector mounts no app-wide JSON parser and mounts CORS with
 *           `origin: false`, never a reflecting form (S-251-02/03).
 *   rule-6  both env files refuse the shared scaffolding placeholder
 *           (S-251-09).
 *   rule-7  the settings PUT emits the `config.updated` audit and the boot
 *           emits the workspace-role-grading warning (S-251-06/08).
 *   rule-8  the provider route has the endpoint-change guard, the delete-first
 *           revocation and the scoped `findFirst` read (S-251-07).
 *   rule-9  the persisted DLP metadata carries aggregated counts and neither
 *           sink file reads the textual field (S-251-04/05).
 *   rule-10 the 245 retroactive SECURITY artifact exists and declares its
 *           mode (SEC-04).
 *   rule-11 the collector egress-client inventory is an exact set of four
 *           files; no other source file carries a network primitive
 *           (S-251-17).
 *   rule-12 `.planning/` is not excluded from the publication secret audit,
 *           and the audit actually scans a real tree (>= 5000 files)
 *           (S-251-01).
 *   rule-13 the four S-251-14 routes declare no local `z.object` schema and
 *           the S-251-15 handlers use the explicit non-throwing validation
 *           (S-251-14/15).
 *
 * No allowlist of convenience: a rule that cannot pass is corrected or
 * removed, never waived.
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/security-pins-check.cjs
 * Exit 0 = every pin holds · Exit 1 = at least one drift.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

const RULES = [
  'rule-1 app CSP + nonce',
  'rule-2 widget CORS/CSP',
  'rule-3 release permissions',
  'rule-4 gitleaks checksum',
  'rule-5 collector parser/CORS',
  'rule-6 placeholder refusal',
  'rule-7 settings audit + grading warning',
  'rule-8 provider endpoint guard',
  'rule-9 DLP aggregated sinks',
  'rule-10 245 retroactive artifact',
  'rule-11 collector egress inventory',
  'rule-12 publication audit allowlist + floor',
  'rule-13 shared schemas / safeParse',
];

const COLLECTOR_EGRESS_ALLOWED = new Set([
  'packages/collector/src/routes/ingest.ts',
  'packages/collector/src/services/embeddings.ts',
  'packages/collector/src/services/ollamaClient.ts',
  'packages/collector/src/services/vectorStore.ts',
]);

// A network primitive that must only live in the four inventoried files.
const NETWORK_PRIMITIVE_RE =
  /(?:from|require\()\s*["'](?:axios|node:https?|undici|node-fetch)["']|\bfetch\s*\(|\baxios\.(?:get|post|put|patch|delete|request)\s*\(/;

/** The exact throwing-variant call the S-251-15 handlers must not use. */
const THROWING_PARSE_RE = /[A-Za-z_$][A-Za-z0-9_$]*\.parse\(/;

function read(rootDir, relPath) {
  try {
    return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
  } catch {
    return null;
  }
}

function requireFile(rootDir, relPath, rule, failures) {
  const content = read(rootDir, relPath);
  if (content === null) failures.push(`[${rule}] missing file: ${relPath}`);
  return content;
}

function requireMatch(content, relPath, regex, rule, what, failures) {
  if (content !== null && !regex.test(content)) {
    failures.push(`[${rule}] ${relPath}: ${what}`);
  }
}

function requireAbsent(content, relPath, regex, rule, what, failures) {
  if (content !== null && regex.test(content)) {
    failures.push(`[${rule}] ${relPath}: ${what}`);
  }
}

function jobBlock(yaml, jobName) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  if (start === -1) return null;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^  [A-Za-z0-9_-]+:$/.test(line) || /^  # ─/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

function walkSourceFiles(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      walkSourceFiles(full, out);
    } else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function findFileNamed(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileNamed(full, name);
      if (found) return found;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

function isGitRepo(rootDir) {
  const result = spawnSync('git', ['rev-parse', '--git-dir'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  return result.status === 0;
}

/**
 * Run every static pin over `rootDir`. Returns an array of
 * `[rule-N] file: detail` strings (empty = green).
 *
 * `notices` collects rules that do not apply because the scanned tree is the
 * PUBLICATION snapshot (`prepare-public-release.cjs` excludes `.planning/`).
 * The dev checkout keeps `.planning/`, so the rules still fail there.
 */
function checkPins(rootDir = REPO_ROOT, notices = []) {
  const failures = [];
  const hasPlanning = fs.existsSync(path.join(rootDir, '.planning'));

  // ── rule-1: app CSP + nonce ──────────────────────────────────────────────
  const appServer = requireFile(rootDir, 'packages/frontend/src/server.ts', 'rule-1', failures);
  requireMatch(appServer, 'packages/frontend/src/server.ts', /Content-Security-Policy/, 'rule-1', 'does not emit the CSP header', failures);
  requireMatch(appServer, 'packages/frontend/src/server.ts', /["']\.\/lib\/csp-nonce\.server["']/, 'rule-1', 'does not import the nonce registrar (./lib/csp-nonce.server)', failures);
  const router = requireFile(rootDir, 'packages/frontend/src/router.tsx', 'rule-1', failures);
  requireMatch(router, 'packages/frontend/src/router.tsx', /\bcurrentNonce\s*\(/, 'rule-1', 'does not read the nonce getter (currentNonce)', failures);

  // ── rule-2: widget CORS predicate + CSP builder ──────────────────────────
  const widgetIndex = requireFile(rootDir, 'packages/widget/src/index.ts', 'rule-2', failures);
  requireAbsent(widgetIndex, 'packages/widget/src/index.ts', /\bcors\(\s*\)/, 'rule-2', 'mounts the permissive bare cors() middleware', failures);
  requireMatch(widgetIndex, 'packages/widget/src/index.ts', /widgetCors\(\)/, 'rule-2', 'does not mount the per-widget CORS predicate', failures);
  const widgetLoader = requireFile(rootDir, 'packages/widget/src/routes/loader.ts', 'rule-2', failures);
  requireMatch(widgetLoader, 'packages/widget/src/routes/loader.ts', /Content-Security-Policy/, 'rule-2', 'does not emit the CSP header', failures);
  requireMatch(widgetLoader, 'packages/widget/src/routes/loader.ts', /buildWidgetCsp\s*\(/, 'rule-2', 'does not build the scoped CSP (buildWidgetCsp)', failures);
  const widgetCsp = requireFile(rootDir, 'packages/widget/src/csp.ts', 'rule-2', failures);
  requireAbsent(widgetCsp, 'packages/widget/src/csp.ts', /'self'/, 'rule-2', "uses 'self' for an opaque-origin document", failures);

  // ── rule-3: release permissions ──────────────────────────────────────────
  const release = requireFile(rootDir, '.github/workflows/release.yml', 'rule-3', failures);
  if (release !== null) {
    requireAbsent(release, '.github/workflows/release.yml', /^  contents: write$/m, 'rule-3', 'grants contents:write at workflow level', failures);
    requireMatch(release, '.github/workflows/release.yml', /^\s{6}contents: write$/m, 'rule-3', 'no job declares contents:write', failures);
    const publishJob = jobBlock(release, 'github-release');
    if (!publishJob || !/^\s{4}permissions:/m.test(publishJob) || !/^\s{6}contents: write$/m.test(publishJob)) {
      failures.push('[rule-3] .github/workflows/release.yml: the github-release job does not declare contents:write');
    }
  }

  // ── rule-4: gitleaks checksum ────────────────────────────────────────────
  for (const workflow of ['.github/workflows/ci.yml', '.github/workflows/docs-guard.yml']) {
    const content = requireFile(rootDir, workflow, 'rule-4', failures);
    requireMatch(content, workflow, /sha256sum -c/, 'rule-4', 'does not verify the gitleaks binary checksum', failures);
  }

  // ── rule-5: collector parser order + CORS ────────────────────────────────
  const collectorIndex = requireFile(rootDir, 'packages/collector/src/index.ts', 'rule-5', failures);
  requireAbsent(collectorIndex, 'packages/collector/src/index.ts', /app\.use\(\s*express\.json\s*\(/, 'rule-5', 'mounts an app-wide JSON parser before the secret gate', failures);
  requireMatch(collectorIndex, 'packages/collector/src/index.ts', /cors\(\s*\{\s*origin:\s*false\s*\}\s*\)/, 'rule-5', 'does not mount CORS with origin:false', failures);

  // ── rule-6: shared placeholder refusal ───────────────────────────────────
  for (const envFile of ['packages/server/src/config/env.ts', 'packages/collector/src/config/env.ts']) {
    const content = requireFile(rootDir, envFile, 'rule-6', failures);
    requireMatch(content, envFile, /isPlaceholderSecret\s*\(/, 'rule-6', 'does not refuse the shared placeholder set', failures);
    requireMatch(content, envFile, /allowsPlaceholderSecrets\s*\(/, 'rule-6', 'does not honour the explicit override', failures);
  }

  // ── rule-7: settings audit + grading warning ─────────────────────────────
  const settingsRoute = requireFile(rootDir, 'packages/server/src/routes/settings.ts', 'rule-7', failures);
  requireMatch(settingsRoute, 'packages/server/src/routes/settings.ts', /logEvent\s*\(/, 'rule-7', 'does not audit the settings write (logEvent)', failures);
  requireMatch(settingsRoute, 'packages/server/src/routes/settings.ts', /config\.updated/, 'rule-7', 'does not emit the config.updated event', failures);
  // Phase 31 extracted the boot chain out of index.ts: index.ts delegates to
  // services/bootServer.ts, whose real-defaults factory (services/bootDefaults.ts)
  // binds the workspace-role-grading warning. Pin the module that actually
  // calls it, not the thin delegating entrypoint.
  const serverBoot = requireFile(rootDir, 'packages/server/src/services/bootDefaults.ts', 'rule-7', failures);
  requireMatch(serverBoot, 'packages/server/src/services/bootDefaults.ts', /workspaceRoleEnforcementWarning\s*\(/, 'rule-7', 'does not warn on a disabled role-grading flag at boot', failures);

  // ── rule-8: provider endpoint guard ──────────────────────────────────────
  const providersRoute = requireFile(rootDir, 'packages/server/src/routes/providers.ts', 'rule-8', failures);
  requireMatch(providersRoute, 'packages/server/src/routes/providers.ts', /provider\.endpoint_changed/, 'rule-8', 'does not emit provider.endpoint_changed', failures);
  requireMatch(providersRoute, 'packages/server/src/routes/providers.ts', /revokeUserProviderKeysForProvider\s*\(/, 'rule-8', 'does not revoke personal keys on an endpoint change', failures);
  requireMatch(providersRoute, 'packages/server/src/routes/providers.ts', /prisma\.provider\.findFirst\s*\(/, 'rule-8', 'does not use the tenant-scoped findFirst read', failures);

  // ── rule-9: DLP aggregated sinks ─────────────────────────────────────────
  const chatRoute = requireFile(rootDir, 'packages/server/src/routes/chat.ts', 'rule-9', failures);
  requireMatch(chatRoute, 'packages/server/src/routes/chat.ts', /dlpMatches:\s*finalDlpMatches/, 'rule-9', 'does not persist the aggregated dlpMatches', failures);
  requireAbsent(chatRoute, 'packages/server/src/routes/chat.ts', /matchedText/, 'rule-9', 'reads the textual DLP field at the sink', failures);
  const dlpPlugin = requireFile(rootDir, 'packages/server/src/filters/plugins/dlp.ts', 'rule-9', failures);
  requireAbsent(dlpPlugin, 'packages/server/src/filters/plugins/dlp.ts', /matchedText/, 'rule-9', 'reads the textual DLP field at the sink', failures);

  // ── rule-10: 245 retroactive artifact ────────────────────────────────────
  // `.planning/` is excluded from the publication tree by design. Absent
  // directory = not applicable; an EXISTING planning tree missing the
  // artifact is still a dev-tree regression and fails.
  if (!hasPlanning) {
    notices.push('[rule-10] skipped: .planning/ is not part of the publication tree');
  } else {
    const securityArtifact = findFileNamed(path.join(rootDir, '.planning'), '245-SECURITY.md');
    if (!securityArtifact) {
      failures.push('[rule-10] .planning: 245-SECURITY.md does not exist');
    } else {
      const content = fs.readFileSync(securityArtifact, 'utf8');
      if (!/^register_authored_at_plan_time: false$/m.test(content)) {
        failures.push(`[rule-10] ${path.relative(rootDir, securityArtifact)}: does not declare register_authored_at_plan_time: false`);
      }
    }
  }

  // ── rule-11: collector egress inventory (exact set) ──────────────────────
  const collectorSrc = path.join(rootDir, 'packages/collector/src');
  const withPrimitive = new Set();
  for (const file of walkSourceFiles(collectorSrc, [])) {
    if (NETWORK_PRIMITIVE_RE.test(fs.readFileSync(file, 'utf8'))) {
      withPrimitive.add(path.relative(rootDir, file).split(path.sep).join('/'));
    }
  }
  for (const file of withPrimitive) {
    if (!COLLECTOR_EGRESS_ALLOWED.has(file)) {
      failures.push(`[rule-11] ${file}: network primitive outside the egress inventory`);
    }
  }
  for (const file of COLLECTOR_EGRESS_ALLOWED) {
    if (!withPrimitive.has(file)) {
      failures.push(`[rule-11] ${file}: inventoried egress client no longer contains a network primitive`);
    }
  }

  // ── rule-12: publication audit allowlist + real-tree floor ───────────────
  const auditScript = read(rootDir, 'scripts/audit-publication-secrets.cjs');
  if (auditScript === null) {
    failures.push('[rule-12] missing file: scripts/audit-publication-secrets.cjs');
  } else {
    const block = auditScript.match(/const FILE_ALLOWLIST = \[([\s\S]*?)\n\];/);
    if (!block) {
      failures.push('[rule-12] scripts/audit-publication-secrets.cjs: FILE_ALLOWLIST is not parseable');
    } else {
      const entries = [...block[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      const planningProbe = '.planning/phases/252-example/example.md';
      for (const entry of entries) {
        if (planningProbe === entry || planningProbe.startsWith(entry) || planningProbe.includes(entry)) {
          failures.push(`[rule-12] scripts/audit-publication-secrets.cjs: allowlist entry "${entry}" excludes the planning artifacts`);
        }
      }
    }
    if (isGitRepo(rootDir)) {
      const run = spawnSync('node', [path.join(rootDir, 'scripts/audit-publication-secrets.cjs')], {
        cwd: rootDir,
        encoding: 'utf8',
      });
      const output = `${run.stdout || ''}${run.stderr || ''}`;
      const scanned = /(\d+) tracked files scanned/.exec(output);
      // The 5000-file floor proves the dev audit walks `.planning/` too. The
      // publication snapshot excludes it, so only its own (nonzero) count is
      // meaningful there.
      const floor = hasPlanning ? 5000 : 1;
      if (run.status !== 0) {
        failures.push('[rule-12] the publication secret audit exits non-zero on the real tree');
      } else if (!scanned || Number(scanned[1]) < floor) {
        failures.push(`[rule-12] the publication secret audit scanned only ${scanned ? scanned[1] : 'an unknown number of'} files (floor ${floor}) — the planning tree is not being scanned`);
      }
    }
  }

  // ── rule-13: shared schemas + non-throwing validation ────────────────────
  for (const route of ['htmlSnippets', 'archives', 'internalWidget', 'settings']) {
    const relPath = `packages/server/src/routes/${route}.ts`;
    const content = requireFile(rootDir, relPath, 'rule-13', failures);
    requireAbsent(content, relPath, /z\.object\(/, 'rule-13', 'declares a local z.object schema', failures);
  }
  for (const route of ['projects', 'workspaces', 'roles', 'chatCrud']) {
    const relPath = `packages/server/src/routes/${route}.ts`;
    const content = requireFile(rootDir, relPath, 'rule-13', failures);
    requireAbsent(content, relPath, THROWING_PARSE_RE, 'rule-13', 'validates a body with the throwing .parse() variant', failures);
  }
  const authService = requireFile(rootDir, 'packages/server/src/services/authService.ts', 'rule-13', failures);
  requireAbsent(authService, 'packages/server/src/services/authService.ts', /registerSchema\.parse\s*\(/, 'rule-13', 'validates registration with the throwing .parse() variant', failures);
  requireMatch(authService, 'packages/server/src/services/authService.ts', /parseBody\(\s*registerSchema/, 'rule-13', 'does not validate registration through parseBody(registerSchema)', failures);

  return failures;
}

function main() {
  const notices = [];
  const failures = checkPins(REPO_ROOT, notices);

  for (const notice of notices) console.log(`  · ${notice}`);

  if (failures.length) {
    console.error(`✗ security pin gate — ${failures.length} drift(s):`);
    for (const failure of failures) console.error(`  ${failure}`);
    console.error('\nFix the pinned surface; a pin is a contract, never an allowlist.');
    process.exit(1);
  }

  console.log(`✓ security pin gate: ${RULES.length} rules hold, 0 drift`);
  for (const rule of RULES) console.log(`  ✓ ${rule}`);
  console.log('security pin gate: OK');
}

if (require.main === module) main();

module.exports = { checkPins, RULES, COLLECTOR_EGRESS_ALLOWED };

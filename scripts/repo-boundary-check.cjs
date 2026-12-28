#!/usr/bin/env node
/**
 * Repo boundary gate (Phase 220 — SPLIT-02, SC-4, D-04).
 *
 * The community (AGPL) code must not reference the private plugin packages
 * outside the sanctioned loader seams and documented contract-level sites.
 * This gate formalizes the invariant that 220-RESEARCH.md F1 verified manually
 * (the sweep found ZERO unallowed references — the gate starts GREEN and
 * REINFORCES it: a new reference must consciously extend the allowlist below,
 * with a reason, or CI fails).
 *
 * Scans every git-tracked text file EXCEPT:
 *   - `.planning/`             — private GSD artifacts, stripped from every public copy
 *                                (scripts/prepare-public-release.cjs EXCLUDE list); planning
 *                                docs legitimately name the sibling repos for handoff.
 *   - `packages/shared/dist/`  — tracked GENERATED mirror of allowlisted
 *                                packages/shared/src comment sites.
 *
 * Patterns (FULL literals — partial patterns like `simmetric-` would produce
 * false positives on ordinary repo-name mentions):
 *   `@simmetric-chat/enterprise` · `@simmetric-chat/saas` · `simmetric-license-tool`
 *   `../simmetric-enterprise` · `../simmetric-saas` · `../simmetric-license-tool`
 *
 * Exit code: 0 = no violation outside the allowlist; 1 = ≥1 violation printed as
 * `file:line: pattern → snippet`. Extending the allowlist = conscious, reviewable
 * boundary decision with a documented reason (no silent passes — D-05 precedent).
 */

const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const PRIVATE_PATTERNS = [
  '@simmetric-chat/enterprise',
  '@simmetric-chat/saas',
  'simmetric-license-tool',
  '../simmetric-enterprise',
  '../simmetric-saas',
  '../simmetric-license-tool',
]

// Structural skips — not violations by definition.
const SKIP_PREFIXES = [
  '.planning/', // private planning artifacts — stripped from every public copy
  'packages/shared/dist/', // tracked GENERATED mirror of packages/shared/src
  'scripts/repo-boundary-check.cjs', // this gate (its own pattern literals)
  'scripts/repo-boundary-check.test.cjs', // the self-test (tmp fixtures carry the pattern literals by design)
  'scripts/tier-boundary-check.cjs', // sibling TIER gate (its own pattern literals — quick 261026-1ib)
  'scripts/tier-boundary-check.test.cjs', // the tier self-test (tmp fixtures carry the literals by design)
  'scripts/coolify-template-check.cjs', // negative-pattern gate: lists the plugin package names the Community template must never carry
]

/**
 * Allowlist: tracked files legitimately naming the private packages.
 * Every entry carries a reason. Anything else fails the gate.
 */
const ALLOWLIST_FILES = {
  // ── The two loader seams (THE require.resolve points — never more) ──
  'packages/server/src/services/enterpriseLoader.ts': 'the enterprise require.resolve seam itself (SC-2)',
  'packages/server/src/services/saasLoader.ts': 'the saas require.resolve seam itself (SC-2)',
  // ── Native-wins resolver list (contract-level package names, Phase 202) ──
  'packages/server/src/services/pluginManagerService.ts': 'protected native packages list (:383-384)',
  // ── Shared-kernel contract comments ──
  'packages/shared/src/schemas/plugin.schema.ts': 'contract docs naming EnterprisePlugin/SaaSPlugin',
  'packages/shared/src/schemas/index.ts': 'knip-barrel note: SaaSPlugin consumed by simmetric-saas/src/index.ts (:274-279)',
  'packages/shared/src/schemas/sso.schema.ts': 'cross-note to the enterprise oidcClient (:156)',
  // ── License split doctrine ──
  'packages/server/src/services/license-public-key.ts': 'documented key split: private half lives only in the tool repo',
  'packages/server/src/services/licenseService.ts': 'verify-side docs may reference the minting repo',
  'packages/server/scripts/smoke-license-e2e.ts': 'license smoke harness (verify-side only)',
  'scripts/license-artifacts.test.cjs': 'license artifact gates reference the verify/mint split',
  // ── Prisma by-design fragments (community dir) ──
  'packages/server/prisma/schema-saas.prisma': 'SaaS billing fragment lives in the community prisma dir BY DESIGN (schema-enterprise.prisma precedent, D-04-143)',
  'packages/server/prisma/migrations/20260928095328_saas_billing_models_additive/migration.sql': 'additive billing migration comment (historical record, additive-only discipline)',
  'packages/server/prisma/migrations/20261119120000_saas_auth_lifecycle/migration.sql': 'additive auth-lifecycle migration comment (Phase 12, historical record, additive-only discipline)',
  'packages/server/prisma/migrations/20261119150000_saas_privacy_ledger/migration.sql': 'additive privacy-ledger migration comment (Phase 13, historical record, additive-only discipline)',
  'packages/server/prisma/migrations/20261126120000_saas_email_unique_lower/migration.sql': 'additive HARDEN-04/05/06 migration comment (sibling phase 19, historical record, additive-only discipline)',
  // ── Workspace/dependency manifests (dev-machine links) ──
  'package.json': '"@simmetric-chat/enterprise": link:../simmetric-enterprise (:55) — local dev link; siblings stripped from public copies',
  'packages/server/package.json': 'optional peer/dep declarations naming the plugin packages (contract-level)',
  'pnpm-workspace.yaml': 'catalog link entries for the two private packages (Phase 142 D-04 documented in-file)',
  'pnpm-lock.yaml': 'lockfile mirror of the workspace links (generated)',
  'knip.json': 'knip ignores sibling-consumed exports (contract surface)',
  // ── Publication assembler (names what it strips) ──
  'scripts/prepare-public-release.cjs': 'strips the private sibling link deps from the published tree — it must name them (2026-12-03 Coolify build fix)',
  'scripts/prepare-public-release.test.cjs': 'self-test fixture for the publication sanitizer — its assertions name the private link deps the sanitizer strips (same basis as the script entry)',
  'scripts/oxlint-migration.test.cjs': 'CAT-01 self-test pins the private sibling link: deps the publication sanitizer strips (same basis as prepare-public-release.test.cjs)',
  'scripts/replay-public-history.test.cjs': 'self-test fixtures for the v0.38.0+ commit-history replay — the private link targets are built from PRIVATE_LINK_PACKAGES to assert the same sanitizer (same basis as the prepare-test entry)',
  // ── Boot wiring (loader CALL SITES, not new seams) ──
  'packages/server/src/index.ts': 'boot order calls loadEnterprisePlugin/loadSaaSPlugin (documented mount chain)',
  'packages/server/src/services/bootServer.ts': 'boot order calls loadEnterprisePlugin/loadSaaSPlugin (Phase 31 extraction of the index.ts mount chain — same basis as the index.ts entry)',
  'packages/server/src/__tests__/bootOrder.test.ts': 'boot-order invariant pins the plugin-load chain',
  // ── Tests exercising the seam machinery (their job is to load the real contract) ──
  'packages/server/src/__tests__/enterpriseLoader.test.ts': 'loader fixture/mock of the private contract',
  'packages/server/src/__tests__/fixtures/enterpriseMockBootstrap.ts': 'mock fixture implementing the shared contract',
  'packages/server/src/__tests__/fixtures/bootRaceBootstrap.ts': 'boot-race test fixture mocking the require.resolve seam for the private contracts (same basis as enterpriseMockBootstrap.ts)',
  'packages/server/src/__tests__/managedLoader.test.ts': 'native-wins resolver list asserted',
  'packages/server/src/__tests__/pluginAuthBoundary.test.ts': 'plugin auth-boundary tests (contract level)',
  'packages/server/src/__tests__/pluginManager.test.ts': 'plugin-manager native-wins tests',
  'packages/server/src/__tests__/pluginPublicRoutesRegression.test.ts': 'regression pins over the plugin mount contract',
  'packages/server/src/__tests__/pluginRoutes.test.ts': 'plugin route pins (contract level)',
  'packages/server/src/__tests__/saasLoader.test.ts': 'saas loader fixture/mock of the private contract',
  'packages/frontend/src/__tests__/PluginPage.test.tsx': 'frontend mock of the plugin-manager page data (contract-level)',
  // ── Docs, policy & release/legal artifacts (public-safe by doctrine rule 5) ──
  'docs/ENTERPRISE_PLUGIN.md': 'integration contract documentation (only-seam invariant)',
  'docs/ENTERPRISE_LAUNCH.md': 'launch/delivery runbook naming the private repo',
  'docs/ENTERPRISE_LICENSE_TERMS.md': 'enterprise license terms (Phase 168 decision)',
  'docs/DEPLOYMENT.md': 'enterprise/llmster deployment prose (contract level)',
  'docs/COOLIFY.md': 'deployment runbook: the two plugin mount contracts (:63/:79) and tenant-license minting (:129) — contract level, public-safe by doctrine rule 5',
  // docs/E2E_TELEGRAM_FRESH_STACK_RUNBOOK.md no longer needs an entry: Phase 247
  // restored the connector fake-kit to community e2eHelpers.ts, so the runbook
  // names no private path and the entry was removed rather than reworded.
  'docs/ARCHITECTURE.md': 'architecture doc: plugin architecture section',
  'docs/API.md': 'contractual endpoint references (/api/enterprise/*)',
  'docs/LDAP.md': 'enterprise LDAP plugin documentation',
  'docs/SERVICES.md': 'service docs naming plugin-owned services',
  'docs/REPO_BOUNDARIES.md': 'THIS boundary matrix (Phase 220 deliverable — contract-level only)',
  // docs/REPO_SPLIT_HANDOFF.md moved to .planning/handoffs/ (internal handoff,
  // outside both the publication tree and this gate's scan).
  'AGENTS.md': 'agent instructions reference the sibling repos (handoff doctrine)',
  'CLAUDE.md': 'project identity (private sibling plugin repo) + pointer to the never-publish / two-repo policy in AGENTS.md',
  'CONTRIBUTING.md': 'contributor docs describing the plugin/dual-license model',
  'LICENSE_EE.md': 'enterprise license terms (Phase 168 decision)',
  'LICENSE-COMMERCIAL.md': 'root symlink to packages/shared/LICENSE-COMMERCIAL.md — dual-license grant naming the plugin repos as licensees (contract level)',
  'NOTICE': 'dual-license NOTICE (AGPL + enterprise terms)',
  'packages/shared/LICENSE-COMMERCIAL.md': 'dual-license grant for the shared import kernel — names the three proprietary plugin repos as licensees',
  'CHANGELOG.md': 'changelog records boundary/handoff history',
  '.github/workflows/ci.yml': 'workflow comments reference the enterprise-gated spec self-skip (license tier prose)',
  '.github/workflows/release.yml': 'release pipeline referencing sibling-side artifacts (contract level)',
  'docker/docker-compose.yml': 'compose comments describing the enterprise/llmster posture',
  'docker/docker-compose.coolify.yml': '(:10) comment explains the relative ../../simmetric-enterprise mount ABSENCE on customer hosts',
  'scripts/verify-doc-commands.cjs': 'doc-verifier skip-lists may name sibling-adjacent commands',
  'e2e/plugin-manager.spec.ts': 'e2e fixture naming the private package for the managed-loader mock',
  'e2e/widget-embed.spec.ts': 'e2e fixture naming the private package (branding/loader mock)',
  'packages/server/README.md': 'server air-gap install prose referencing the enterprise tarball (contract level)',
  'packages/shared/AGENTS.md': 'shared-package agent notes referencing the sibling consumer (knip-barrel doctrine)',
  'scripts/tauri/spike-matrix.cjs': 'the phase-265 desktop harness writes throwaway private-package stubs to prove the community artifact boots without them (TAURI-01, 265-04)',
}

const TEXT_EXT =
  /\.(c|m|j|t)sx?$|\.md$|\.ya?ml$|\.json$|\.cjs$|\.sql$|\.txt$|\.snap$|\.html$|\.css$|\.svg$|\.toml$/i
const BINARY_EXT =
  /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|wav|mp3|mp4|wasm|node|traineddata)$/i

/**
 * Pure scan (self-testable): counts as violation any occurrence of a pattern in
 * a tracked text file that is neither structurally skipped nor allowlisted.
 * @returns {{violations: Array<{file, line, pattern, text}>, scanned: number}}
 */
function scanFiles(rootDir, files) {
  const violations = []
  let scanned = 0
  for (const rel of files) {
    const norm = rel.replace(/\\/g, '/')
    if (!TEXT_EXT.test(norm) || BINARY_EXT.test(norm)) continue
    if (SKIP_PREFIXES.some((p) => norm.startsWith(p))) continue
    if (Object.prototype.hasOwnProperty.call(ALLOWLIST_FILES, norm)) continue
    let content
    try {
      content = fs.readFileSync(path.resolve(rootDir, rel), 'utf8')
    } catch {
      continue
    }
    scanned++
    content.split('\n').forEach((lineText, idx) => {
      for (const pat of PRIVATE_PATTERNS) {
        if (lineText.includes(pat)) {
          violations.push({
            file: norm,
            line: idx + 1,
            pattern: pat,
            text: lineText.trim().slice(0, 200),
          })
          break // first pattern per line is enough
        }
      }
    })
  }
  return { violations, scanned }
}

function main() {
  const root = path.resolve(__dirname, '..')
  let files
  try {
    files = execSync('git ls-files', { cwd: root, encoding: 'utf8' })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  } catch {
    console.error('✗ repo-boundary-check: `git ls-files` failed — run inside the repo work tree')
    process.exit(1)
  }
  const { violations, scanned } = scanFiles(root, files)
  if (violations.length > 0) {
    console.error(`✗ repo boundary violation(s): ${violations.length} (scanned ${scanned} tracked text files)`)
    for (const v of violations.slice(0, 60)) {
      console.error(`   ${v.file}:${v.line}: ${v.pattern} → ${v.text.slice(0, 140)}`)
    }
    if (violations.length > 60) console.error(`   … and ${violations.length - 60} more`)
    console.error('   Contract-level + intentional? → extend ALLOWLIST_FILES in scripts/repo-boundary-check.cjs WITH A REASON.')
    process.exit(1)
  }
  console.log(
    `✓ repo boundary gate: ${scanned} tracked text files scanned, 0 private-symbol references outside the allowlist (${Object.keys(ALLOWLIST_FILES).length} allowlisted files; skip-prefixes: ${SKIP_PREFIXES.join(' ')})`
  )
}

module.exports = { PRIVATE_PATTERNS, SKIP_PREFIXES, scanFiles }

if (require.main === module) main()
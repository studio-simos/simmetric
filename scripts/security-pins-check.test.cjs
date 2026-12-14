#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/security-pins-check.cjs (Phase 252 / SEC-07, D-09).
 *
 * Asserts, with exit codes 0/1:
 *   (a) a synthetic tree that satisfies all thirteen rules produces zero
 *       failures;
 *   (b) the gate is GREEN on the real repository;
 *   (c) ONE negative fixture per rule — a copy of the clean tree with a single
 *       surface broken — produces a failure whose message names that rule.
 *
 * Each case prints exactly one `PASS <label>` line. The gate's own contract
 * requires that line literally: a case without it is not counted.
 *
 * Rule 12's dynamic arm (the >= 5000-file floor) is exercised only by the
 * real-repo run — the synthetic tree is not a git repository, so the gate
 * correctly skips the floor there.
 *
 * Auto-discovered by scripts/run-script-selftests.cjs (`scripts/*.test.cjs`).
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gatePath = path.join(__dirname, 'security-pins-check.cjs');
const { checkPins, RULES } = require(gatePath);

const SRC = 'packages/collector/src';

const CLEAN_FILES = {
  'packages/frontend/src/server.ts':
    'import "./lib/csp-nonce.server";\nimport { nonceStore } from "./lib/csp-nonce.server";\nconst HEADER = "Content-Security-Policy";\n',
  'packages/frontend/src/router.tsx':
    'export function routerNonce() {\n  return currentNonce();\n}\n',
  'packages/widget/src/index.ts':
    'import { widgetCors } from "./cors";\napp.use(widgetCors());\n',
  'packages/widget/src/routes/loader.ts':
    'const widgetOrigin = "https://example.test";\nres.setHeader("Content-Security-Policy", buildWidgetCsp(widgetOrigin, []));\n',
  'packages/widget/src/csp.ts':
    "export function buildWidgetCsp(origin: string): string {\n  return 'script-src ' + origin;\n}\n",
  '.github/workflows/release.yml': [
    'name: Release',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  github-release:',
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: write',
    '    steps: []',
    '  docker-images:',
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    '      packages: write',
    '  verify-release:',
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    '',
  ].join('\n'),
  '.github/workflows/ci.yml': 'steps:\n  - run: sha256sum -c gitleaks.checksums\n',
  '.github/workflows/docs-guard.yml': 'steps:\n  - run: sha256sum -c gitleaks.checksums\n',
  'packages/collector/src/index.ts': 'app.use(cors({ origin: false }));\n',
  'packages/server/src/config/env.ts':
    'const ok = (v: string) => !isPlaceholderSecret(v) || allowsPlaceholderSecrets(process.env.NODE_ENV, process.env.ALLOW_PLACEHOLDER_SECRETS);\n',
  'packages/collector/src/config/env.ts':
    'const ok = (v: string) => !isPlaceholderSecret(v) || allowsPlaceholderSecrets(process.env.NODE_ENV, process.env.ALLOW_PLACEHOLDER_SECRETS);\n',
  'packages/server/src/routes/settings.ts':
    'logEvent("system_config", entry.key, "config.updated", req.userId ?? null, {});\n',
  'packages/server/src/services/bootDefaults.ts':
    'const enforcementWarning = workspaceRoleEnforcementWarning(value);\n',
  'packages/server/src/routes/providers.ts':
    'const current = await prisma.provider.findFirst({ where: { id } });\nconst revokedUserKeys = await revokeUserProviderKeysForProvider(id);\nawait logEvent("provider", id, "provider.endpoint_changed", req.userId ?? null, event);\n',
  'packages/server/src/filters/plugins/dlp.ts':
    'export interface DlpMatchCount {\n  type: string;\n  count: number;\n}\n',
  'packages/server/src/routes/chat.ts':
    'const metadata = JSON.stringify({ dlpMatches: finalDlpMatches });\n',
  '.planning/milestones/v0.32-phases/245-example/245-SECURITY.md':
    '---\nphase: "245"\nregister_authored_at_plan_time: false\n---\n',
  'scripts/audit-publication-secrets.cjs':
    'const FILE_ALLOWLIST = [\n  "e2e/lib/",\n];\nconst files = listFiles();\n',
  [`${SRC}/routes/ingest.ts`]: 'import axios from "axios";\n',
  [`${SRC}/services/embeddings.ts`]: 'const response = await fetch(url);\n',
  [`${SRC}/services/ollamaClient.ts`]: 'fetch(input, { signal });\n',
  [`${SRC}/services/vectorStore.ts`]: 'import axios from "axios";\n',
  'packages/server/src/routes/projects.ts':
    'const parsed = createProjectSchema.safeParse(req.body);\n',
  'packages/server/src/routes/workspaces.ts':
    'const parsed = createWorkspaceSchema.safeParse(req.body);\n',
  'packages/server/src/routes/roles.ts':
    'const parsed = createRoleSchema.safeParse(req.body);\n',
  'packages/server/src/routes/chatCrud.ts':
    'const parsed = renameChatSchema.safeParse(req.body);\n',
  'packages/server/src/services/authService.ts':
    'const validated = parseBody(registerSchema, input);\n',
  'packages/server/src/routes/htmlSnippets.ts': 'import { htmlSnippetCreateSchema } from "@simmetric-chat/shared";\n',
  'packages/server/src/routes/archives.ts': 'import { createArchiveSchema } from "@simmetric-chat/shared";\n',
  'packages/server/src/routes/internalWidget.ts': 'const parsed = widgetChatRequestSchema.safeParse(req.body);\n',
};

function writeTree(rootDir) {
  for (const [relPath, content] of Object.entries(CLEAN_FILES)) {
    const full = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function copyTree(source) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'security-pins-copy-'));
  fs.cpSync(source, target, { recursive: true });
  return target;
}

function expectRule(treeRoot, rule) {
  const failures = checkPins(treeRoot);
  const hit = failures.find((failure) => failure.startsWith(`[${rule}]`));
  assert.ok(
    hit,
    `expected a [${rule}] failure, got: ${failures.length ? failures.join(' | ') : '(none)'}`,
  );
}

function overwrite(treeRoot, relPath, content) {
  fs.writeFileSync(path.join(treeRoot, relPath), content);
}

const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'security-pins-clean-'));
writeTree(cleanRoot);

const copies = [];
function brokenCopy() {
  const copy = copyTree(cleanRoot);
  copies.push(copy);
  return copy;
}

try {
  // (a) the clean synthetic tree satisfies every rule
  const cleanFailures = checkPins(cleanRoot);
  assert.deepStrictEqual(cleanFailures, [], `clean tree must be green: ${cleanFailures.join(' | ')}`);
  console.log('PASS clean-tree satisfies all thirteen rules');

  // (b) the gate is green on the real repository, and the inventory is intact
  assert.strictEqual(RULES.length, 13, 'the gate must expose thirteen rules');
  const realRun = execFileSync('node', [gatePath], { encoding: 'utf8' });
  assert.match(realRun, /security pin gate: OK/, 'real run must print the green summary');
  console.log('PASS real-repo gate exits 0 with thirteen rules');

  // (c) one negative fixture per rule
  let tree = brokenCopy();
  overwrite(
    tree,
    'packages/frontend/src/server.ts',
    'const HEADER = "Content-Security-Policy";\n',
  );
  expectRule(tree, 'rule-1');
  console.log('PASS negative-rule-1');

  tree = brokenCopy();
  overwrite(tree, 'packages/widget/src/index.ts', 'app.use(cors());\n');
  expectRule(tree, 'rule-2');
  console.log('PASS negative-rule-2');

  tree = brokenCopy();
  overwrite(
    tree,
    '.github/workflows/release.yml',
    'name: Release\npermissions:\n  contents: read\njobs:\n  github-release:\n    runs-on: ubuntu-latest\n    steps: []\n',
  );
  expectRule(tree, 'rule-3');
  console.log('PASS negative-rule-3');

  tree = brokenCopy();
  overwrite(tree, '.github/workflows/ci.yml', 'steps:\n  - run: curl -sSfL url -o gitleaks.tgz\n');
  expectRule(tree, 'rule-4');
  console.log('PASS negative-rule-4');

  tree = brokenCopy();
  overwrite(
    tree,
    'packages/collector/src/index.ts',
    'app.use(express.json());\napp.use(cors({ origin: false }));\n',
  );
  expectRule(tree, 'rule-5');
  console.log('PASS negative-rule-5');

  tree = brokenCopy();
  overwrite(tree, 'packages/server/src/config/env.ts', 'const ok = true;\n');
  expectRule(tree, 'rule-6');
  console.log('PASS negative-rule-6');

  tree = brokenCopy();
  overwrite(tree, 'packages/server/src/services/bootDefaults.ts', 'const enforcementWarning = null;\n');
  expectRule(tree, 'rule-7');
  console.log('PASS negative-rule-7');

  tree = brokenCopy();
  overwrite(
    tree,
    'packages/server/src/routes/providers.ts',
    'const current = await prisma.provider.findFirst({ where: { id } });\n',
  );
  expectRule(tree, 'rule-8');
  console.log('PASS negative-rule-8');

  tree = brokenCopy();
  overwrite(
    tree,
    'packages/server/src/filters/plugins/dlp.ts',
    'export interface DlpMatchCount {\n  type: string;\n  count: number;\n  matchedText: string;\n}\n',
  );
  expectRule(tree, 'rule-9');
  console.log('PASS negative-rule-9');

  tree = brokenCopy();
  fs.rmSync(path.join(tree, '.planning/milestones/v0.32-phases/245-example/245-SECURITY.md'));
  expectRule(tree, 'rule-10');
  console.log('PASS negative-rule-10');

  tree = brokenCopy();
  fs.writeFileSync(path.join(tree, SRC, 'services/rogueEgress.ts'), 'fetch("https://evil.test");\n');
  expectRule(tree, 'rule-11');
  console.log('PASS negative-rule-11');

  tree = brokenCopy();
  overwrite(
    tree,
    'scripts/audit-publication-secrets.cjs',
    'const FILE_ALLOWLIST = [\n  ".planning/",\n];\nconst files = listFiles();\n',
  );
  expectRule(tree, 'rule-12');
  console.log('PASS negative-rule-12');

  tree = brokenCopy();
  overwrite(
    tree,
    'packages/server/src/routes/settings.ts',
    'const local = z.object({ key: z.string() });\nlogEvent("system_config", entry.key, "config.updated", req.userId ?? null, {});\n',
  );
  expectRule(tree, 'rule-13');
  console.log('PASS negative-rule-13');
} finally {
  fs.rmSync(cleanRoot, { recursive: true, force: true });
  for (const copy of copies) fs.rmSync(copy, { recursive: true, force: true });
}

console.log('Self-Check: PASSED');

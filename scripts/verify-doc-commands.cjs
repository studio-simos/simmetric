#!/usr/bin/env node
/**
 * scripts/verify-doc-commands.cjs
 *
 * Phase 136 (PUB-05-01, D-01) — verification gate for shell commands
 * embedded in the 9 canonical docs + INDEX + WIDGET.
 *
 * CI runs this with `--dry-run` (parse + denylist only): several documented
 * commands clone repos, build images, run migrations and write `.env`, so
 * executing them on a runner is not safe. The full run is a manual local
 * check; the Docs Guard workflow (.github/workflows/docs-guard.yml) owns the
 * automated arm.
 *
 * What it does:
 *   1. Extracts fenced ```bash and ```sh code blocks from each doc via regex.
 *   2. Splits each block into individual command lines.
 *   3. SKIP_PATTERNS: commands that require a running server/DB/Docker/Ollama/Redis
 *      are skipped with a logged note (not run).
 *   4. DENYLIST: commands the script will NEVER run, even if they don't match
 *      SKIP_PATTERNS — sudo, rm -rf, curl|sh, wget|sh, nc, ssh, scp, chmod 777.
 *      A denylist match is a hard error (exit 1) so a malicious doc command
 *      can never silently execute in CI (T-136-01).
 *   5. Runnable commands are executed via execSync in the repo root with a
 *      60s timeout; non-zero exit is a failure.
 *   6. Prints a summary and exits 0 on success / 1 on any failure or denylist hit.
 *
 * Zero external dependencies — only node:fs, node:child_process, node:path.
 * The repo root is ESM ("type": "module"), so this file uses .cjs (CommonJS).
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

// --dry-run: list the commands that WOULD be run, skipped, and denied, but
// execute nothing. Useful for CI sanity checks and for the plan's verify gate
// (which needs to confirm the script parses the docs correctly without
// paying the multi-minute cost of actually running pnpm install/build/test).
const DRY_RUN = process.argv.includes('--dry-run');

const DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  'docs/INDEX.md',
  'docs/ARCHITECTURE.md',
  'docs/GETTING_STARTED.md',
  'docs/DEVELOPMENT.md',
  'docs/TESTING.md',
  'docs/CONFIGURATION.md',
  'docs/API.md',
  'docs/DEPLOYMENT.md',
  'docs/WIDGET.md',
];

// Commands that require a running service / DB / Docker / Ollama / Redis.
// Skipped with a logged note — NOT run. Use RegExp literals (ripgrep-style
// alternations don't apply here; each entry is its own pattern).
const SKIP_PATTERNS = [
  /docker compose/,
  /pnpm dev/,
  /pnpm --filter \w+ dev/,
  /curl http:\/\/localhost/,
  /curl http:\/\/127\.0\.0\.1/,
  /curl -X POST http:\/\/localhost/,
  /curl -N http:\/\/localhost/,
  /psql /,
  /prisma migrate/,
  /pnpm db:migrate/,
  /pnpm db:seed/,
  /ollama pull/,
  /ollama run/,
  /ollama serve/,
  /ollama list/,
  /docker exec/,
  /docker run/,
  /docker logs/,
  /docker stats/,
  /docker stop/,
  /docker compose/,
  /redis-cli/,
  /pnpm test:e2e/,
  /pnpm test:integration/,
  /pnpm --filter server test --/,
  /pnpm --filter server test:integration/,
  /pnpm --filter collector test:integration/,
  /smoke:/,
  /pnpm smoke:/,
  /kill /,
  /sudo /,
  /pnpm tauri:dev/,
  /pnpm tauri:build/,
  /pnpm tauri /,
  /prisma migrate reset/,
  /npx prisma migrate reset/,
  /redis-cli ping/,
];

// Commands the script will NEVER run, even if they don't match SKIP_PATTERNS.
// A denylist match is a HARD ERROR (exit 1) — T-136-01 mitigation.
//
// 261207-f98: the owner-only public-history publication path must never sit in
// a fenced doc block — a full local `verify-doc-commands` run would execute it.
// Hard errors (not SKIP_PATTERNS) are the point: the docs keep the owner-only
// runbook in prose or inline code. The entry-point patterns deny ANY reference
// to the two publication scripts, not just the flag alias.
const DENYLIST = [
  /sudo /,
  /rm -rf/,
  /rm -r /,
  /chmod 777/,
  /curl.*\| sh/,
  /curl.*\| bash/,
  /wget.*\| sh/,
  /wget.*\| bash/,
  /nc /,
  /ssh /,
  /scp /,
  /:(){ :|:& };:/, // fork bomb
  /history:replay/,
  /replay-public-history/,
  /sync-public-release/,
  /--confirm-publish/, // exact flag
  // Broad rule: NO `--confirm-*` flag may appear in a fenced command. The raw
  // text alone is bypassable by quoting/expansion (`--conf"irm"-publish`,
  // `--confirm-${X}publish`), so denylistHit also matches the normalized line.
  // No legitimate block carries such a flag (verified: docs use it in prose or
  // inline code only). The rule is intentionally broad and bounded (no `.*`).
  /--confirm-/,
];

// Defense-in-depth cap: a fenced line longer than this is denied outright,
// before any regex runs on it (no unbounded scan of attacker-controlled input).
const MAX_SHELL_LINE = 2048;

/**
 * Normalise a shell line for denylist matching so quoting and expansion cannot
 * hide a forbidden token from the raw-text check:
 *   - remove single quotes, double quotes and backslashes;
 *   - remove `${...}`, `$(...)` and backtick substitutions;
 *   - collapse runs of whitespace.
 * Input is capped at MAX_SHELL_LINE; denylistHit denies an over-long line before
 * calling this, so the cap here only bounds direct callers.
 *
 * Residual risk (accepted, not fixed here): the full non-dry-run mode still
 * EXECUTES the documented commands by design. That is a maintainer-only action
 * and the pre-existing threat model; this denylist is defense-in-depth, not a
 * sandbox.
 */
function normalizeShellLine(line) {
  let out = String(line).slice(0, MAX_SHELL_LINE);
  // Nested substitutions are rare; a small fixed loop handles the realistic
  // depth without risking a pathological input loop.
  for (let i = 0; i < 8; i += 1) {
    const next = out
      .replace(/`[^`]*`/g, '')
      .replace(/\$\([^()]*\)/g, '')
      .replace(/\$\{[^}]*\}/g, '');
    if (next === out) break;
    out = next;
  }
  return out
    .replace(/['"\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when a fenced command matches the DENYLIST either as raw text or after
 * quote/expansion normalisation. An over-long line is denied outright and no
 * regex runs on it. SKIP_PATTERNS keep their raw matching (skip semantics do
 * not change).
 */
function denylistHit(cmd) {
  const text = String(cmd);
  if (text.length > MAX_SHELL_LINE) return true;
  return matchesAny(text, DENYLIST) || matchesAny(normalizeShellLine(text), DENYLIST);
}

// Heuristic: a line is a shell command (not a config snippet or comment) if it
// starts with a known command prefix or an export/ENV assignment. Lines
// starting with # are comments; blank lines are skipped.
const COMMAND_PREFIXES = [
  'pnpm', 'npm', 'npx', 'node', 'git', 'docker', 'cp', 'mkdir', 'curl', 'psql',
  'ollama', 'corepack', 'kill', 'ss', 'redis-cli', 'prisma', 'cd ', 'export ',
  'DATABASE_URL=', 'JWT_SECRET=', 'COLLECTOR_SECRET=', 'LICENSE_KEY=',
  'ENCRYPTION_KEY=', 'REDIS_URL=', 'OLLAMA_BASE_URL=', 'LLM_PROVIDER=',
  'SERVER_URL=', 'COLLECTOR_URL=', 'WIDGET_API_KEY=', 'HF_CACHE_DIR=',
  'XENOVA_CACHE_DIR=', 'STORAGE_PATH=', 'EMBEDDING_PROVIDER=', 'VECTOR_DB_PROVIDER=',
  'LLM_MODEL=', 'SEED_BOOTSTRAP_ADMIN=', 'ALLOW_REGISTRATION=', 'NODE_ENV=',
  'DISABLE_TELEMETRY=', 'LOG_LEVEL=', 'SMTP_HOST=', 'VAPID_SUBJECT=',
  'SCIM_BEARER_TOKEN=', 'AGENT_WALLCLOCK_TIMEOUT_MS=', 'OPENAI_API_KEY=',
];

function isShellCommand(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return false;
  // Inline env-var assignment before a command: FOO=bar pnpm ...
  if (/^[\w_]+=\S+\s+\w/.test(trimmed)) return true;
  for (const prefix of COMMAND_PREFIXES) {
    if (trimmed.startsWith(prefix)) return true;
  }
  return false;
}

function matchesAny(cmd, patterns) {
  return patterns.some((re) => re.test(cmd));
}

// Extract fenced ```bash / ```sh blocks from a markdown file.
function extractBashBlocks(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const blocks = [];
  const lines = content.split('\n');
  let inBlock = false;
  let blockLines = [];
  let blockStartLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```(bash|sh)\b/.test(line)) {
      inBlock = true;
      blockLines = [];
      blockStartLine = i + 2; // 1-indexed line of first content line
      continue;
    }
    if (inBlock && /^```/.test(line)) {
      inBlock = false;
      blocks.push({ startLine: blockStartLine, lines: blockLines });
      continue;
    }
    if (inBlock) blockLines.push(line);
  }
  return blocks;
}

function main() {
  let ran = 0;
  let skipped = 0;
  let denied = 0;
  let failures = 0;
  const failureDetails = [];
  const skipDetails = [];
  const denyDetails = [];

  for (const doc of DOCS) {
    const abs = path.join(REPO_ROOT, doc);
    if (!fs.existsSync(abs)) {
      console.error(`WARN: doc not found: ${doc}`);
      continue;
    }
    const blocks = extractBashBlocks(abs);
    for (const block of blocks) {
      for (let i = 0; i < block.lines.length; i++) {
        const raw = block.lines[i];
        if (!isShellCommand(raw)) continue;
        const cmd = raw.trim();
        // Strip a leading "$ " prompt if present
        const cleanCmd = cmd.replace(/^\$\s+/, '');
        const lineRef = `${doc}:${block.startLine + i}`;

        // Denylist only: raw text plus a quote/expansion-normalized form.
        // SKIP_PATTERNS below keep their raw matching on purpose.
        if (denylistHit(cleanCmd)) {
          denied++;
          denyDetails.push(`${lineRef}: ${cleanCmd}`);
          continue;
        }

        if (matchesAny(cleanCmd, SKIP_PATTERNS)) {
          skipped++;
          skipDetails.push(`SKIP (requires running service): ${lineRef}: ${cleanCmd}`);
          continue;
        }

        ran++;
        if (DRY_RUN) {
          console.log(`  [dry-run] would run: ${lineRef}: ${cleanCmd}`);
          continue;
        }
        try {
          execSync(cleanCmd, {
            cwd: REPO_ROOT,
            stdio: 'pipe',
            timeout: 60000,
          });
        } catch (err) {
          failures++;
          const code = err.status ?? 'signal';
          failureDetails.push(`${lineRef}: FAILED (exit ${code}) — ${cleanCmd}`);
        }
      }
    }
  }

  console.log('--- verify-doc-commands.cjs summary ---');
  const modeLabel = DRY_RUN ? ' [dry-run]' : '';
  console.log(`${modeLabel} Ran ${ran} commands, skipped ${skipped}, denied ${denied}. ${failures} failures.`);
  if (skipDetails.length) {
    console.log('\nSkipped (requires running service):');
    for (const s of skipDetails) console.log(`  ${s}`);
  }
  if (denyDetails.length) {
    console.log('\nDENYLIST matches (review the doc — these must not be auto-run):');
    for (const d of denyDetails) console.log(`  ${d}`);
  }
  if (failureDetails.length) {
    console.log('\nFailures:');
    for (const f of failureDetails) console.log(`  ${f}`);
  }

  if (failures > 0 || denied > 0) {
    console.error('\nverify-doc-commands: FAIL');
    return 1;
  }
  console.log('\nverify-doc-commands: OK');
  return 0;
}

module.exports = { normalizeShellLine, denylistHit, MAX_SHELL_LINE };

// CLI entrypoint — only runs when invoked directly, not when required by tests.
if (require.main === module) {
  process.exit(main());
}
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 140 (EPA-01) — Boot-order invariant test (D-08, D-13).
 *
 * Source-string assertion: reads `packages/server/src/index.ts` as UTF-8
 * and asserts that `loadEnterprisePlugin(app)` appears AFTER
 * `await prisma.$connect()` and `initLicense()`, and BEFORE the
 * `if (env.NODE_ENV === "production")` scheduler block.
 *
 * Pattern adapted verbatim from
 * `packages/frontend/src/__tests__/mainImportOrder.test.ts` (the
 * established source-string test convention in this repo).
 *
 * This test FAILS the build if someone reorders the boot sequence and
 * breaks the D-08 invariant (plugin must load after prisma+license and
 * before schedulers). That is its sole purpose.
 */

const fs = require("fs");
const path = require("path");

function readIndexTsSource(): string {
  return fs.readFileSync(
    path.resolve(__dirname, "../index.ts"),
    "utf8",
  );
}

// Phase 202 (PLGM-04, D-06): gracefulShutdown moved VERBATIM to
// services/shutdownSequence.ts — the teardown-order pins read BOTH sources
// (the body's new home + index.ts handler lines).
function readShutdownSequenceSource(): string {
  return fs.readFileSync(
    path.resolve(__dirname, "../services/shutdownSequence.ts"),
    "utf8",
  );
}

// Phase 31 (FLOW-02, D-10/Pitfall 1): the awaited pre-bind chain moved to
// services/bootServer.ts, and its real-defaults factory to
// services/bootDefaults.ts. Each pin still reads the REAL file that owns
// the anchored line — no pin is deleted because its anchor moved.
function readBootServerSource(): string {
  return fs.readFileSync(
    path.resolve(__dirname, "../services/bootServer.ts"),
    "utf8",
  );
}

function readBootDefaultsSource(): string {
  return fs.readFileSync(
    path.resolve(__dirname, "../services/bootDefaults.ts"),
    "utf8",
  );
}

function lineNumberOfFirstMatch(lines: string[], pattern: RegExp): number {
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i]!)) return i + 1; // 1-based
  }
  return -1;
}

// Phase 1 (web-studio risk spike, CORE-01) — scan CODE only.
//
// The sources assert on here carry docblocks that name the calls in prose
// ("`shutdownManagedPlugins()` runs BEFORE `shutdownSaaSPlugin()`"), so a
// plain first-match scan reads the comment, not the sequence — and a
// reordering of the real calls would still pass. Blank out block comments
// (preserving line count) and strip trailing `//` comments before scanning.
//
// Phase 2 (CORE-02): promoted from a local in the CORE-01 describe so the
// webstudio boot-order describe reuses it verbatim instead of duplicating it.
function codeOnlyLines(src: string): string[] {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""))
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ""));
}

describe("index.ts boot order (D-08)", () => {
  // Phase 31 (FLOW-02, D-10): the awaited chain (connect/initLicense/the
  // loaders) now lives in services/bootServer.ts. The
  // NODE_ENV===production scheduler block stayed in index.ts, but it runs
  // POST-bind inside startPostBindWork(), fired from onListening — so the
  // "loader before scheduler" comparison is now structural: the loader
  // precedes server.listen() in the boot module, and index.ts hands the
  // scheduler work off via onListening.
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);
  const bootLines = readBootServerSource().split(/\r?\n/);

  // Regex matches both `loadEnterprisePlugin(app)` and
  // `await loadEnterprisePlugin(app)` (per RESEARCH Open Question 1/A3).
  const loaderLine = lineNumberOfFirstMatch(
    bootLines,
    /loadEnterprisePlugin\s*\(\s*app\s*\)/,
  );
  // PITFALL 3: initLicense() is synchronous — no `await`. Regex must NOT
  // require `await`.
  const initLicenseLine = lineNumberOfFirstMatch(bootLines, /initLicense\s*\(\s*\)/);
  const prismaConnectLine = lineNumberOfFirstMatch(
    bootLines,
    /await\s+prisma\.\$connect\s*\(\s*\)/,
  );
  const listenLine = lineNumberOfFirstMatch(bootLines, /^\s*server\.listen\s*\(/);
  const onListeningLine = lineNumberOfFirstMatch(lines, /^\s*const\s+onListening\s*=/);
  const postBindInvokeLine = lineNumberOfFirstMatch(
    lines,
    /void\s+startPostBindWork\s*\(\s*\)/,
  );

  test("loadEnterprisePlugin(app) is present in the boot chain", () => {
    expect(loaderLine).toBeGreaterThan(0);
  });

  test("loadEnterprisePlugin(app) runs AFTER await prisma.$connect()", () => {
    expect(prismaConnectLine).toBeGreaterThan(0);
    expect(loaderLine).toBeGreaterThan(prismaConnectLine);
  });

  test("loadEnterprisePlugin(app) runs AFTER initLicense()", () => {
    expect(initLicenseLine).toBeGreaterThan(0);
    expect(loaderLine).toBeGreaterThan(initLicenseLine);
  });

  test("loadEnterprisePlugin(app) runs BEFORE server.listen() — the scheduler block fires post-bind from onListening", () => {
    expect(listenLine).toBeGreaterThan(0);
    expect(loaderLine).toBeLessThan(listenLine);
    // index.ts still owns the post-bind scheduler work: onListening invokes it.
    expect(onListeningLine).toBeGreaterThan(0);
    expect(postBindInvokeLine).toBeGreaterThan(onListeningLine);
  });

  test("shutdownEnterprisePlugin is called in gracefulShutdown BEFORE prisma.$disconnect()", () => {
    // Phase 202 (D-06): the gracefulShutdown body lives in
    // services/shutdownSequence.ts — the teardown pins read that source.
    const seqLines = readShutdownSequenceSource().split(/\r?\n/);
    const shutdownPluginLine = lineNumberOfFirstMatch(
      seqLines,
      /shutdownEnterprisePlugin\s*\(\s*\)/,
    );
    const prismaDisconnectLine = lineNumberOfFirstMatch(
      seqLines,
      /await\s+prisma\.\$disconnect\s*\(\s*\)/,
    );
    expect(shutdownPluginLine).toBeGreaterThan(0);
    expect(prismaDisconnectLine).toBeGreaterThan(0);
    // Both the call and the prisma.$disconnect must be inside
    // gracefulShutdown. The shutdown call must precede the disconnect.
    expect(shutdownPluginLine).toBeLessThan(prismaDisconnectLine);
  });
});

// Phase 152 (WIZ-02, D-04, RESEARCH Pitfall 1): the setup_wizard_mode
// derivation MUST run AFTER seedConfigDefaults (the row must exist) and
// BEFORE seedBootstrapAdmin (the skip guard reads the derived value).
// Reordering reopens the seed-vs-wizard race: if derivation runs after
// seedBootstrapAdmin, the seeder creates admin/admin123 before the wizard
// mode is derived, so the wizard never shows on a truly fresh install.
describe("index.ts boot order — setup_wizard_mode (Phase 152, WIZ-02)", () => {
  // Phase 31 (FLOW-02): the seed chain moved to services/bootServer.ts; the
  // service import lives in the bootDefaults.ts factory.
  const src = readBootServerSource();
  const lines = src.split(/\r?\n/);

  const seedConfigDefaultsLine = lineNumberOfFirstMatch(
    lines,
    /await\s+seedConfigDefaults\s*\(\s*\)/,
  );
  const ensureSetupWizardModeLine = lineNumberOfFirstMatch(
    lines,
    /await\s+ensureSetupWizardMode\s*\(\s*\)/,
  );
  const seedBootstrapAdminLine = lineNumberOfFirstMatch(
    lines,
    /await\s+seedBootstrapAdmin\s*\(\s*\)/,
  );

  test("ensureSetupWizardMode() is present in the boot chain", () => {
    expect(ensureSetupWizardModeLine).toBeGreaterThan(0);
  });

  test("ensureSetupWizardMode() runs AFTER seedConfigDefaults()", () => {
    expect(seedConfigDefaultsLine).toBeGreaterThan(0);
    expect(ensureSetupWizardModeLine).toBeGreaterThan(seedConfigDefaultsLine);
  });

  test("ensureSetupWizardMode() runs BEFORE seedBootstrapAdmin()", () => {
    expect(seedBootstrapAdminLine).toBeGreaterThan(0);
    expect(ensureSetupWizardModeLine).toBeLessThan(seedBootstrapAdminLine);
  });

  test("ensureSetupWizardMode is imported from systemConfigService", () => {
    const importLine = lineNumberOfFirstMatch(
      readBootDefaultsSource().split(/\r?\n/),
      /import\s*\{[^}]*ensureSetupWizardMode[^}]*\}\s*from\s*["'](?:\.\/services\/|\.\/)systemConfigService["']/,
    );
    expect(importLine).toBeGreaterThan(0);
  });
});

// Phase 162 (ENC-01, D-01): the server must FAIL LOUD at boot when
// ENCRYPTION_KEY is unset in production — logger.error + process.exit(1),
// replacing the Phase 157 advisory logger.warn. Phase 31 (FLOW-02, D-04): the
// guard now runs BEFORE `const server = createServer(app)` and before the
// `bootServer(...)` call, so a rejected boot never allocates the http.Server
// and the port is never opened. The
// message must mention ENCRYPTION_KEY, scryptSync (the legacy fallback
// mechanism that rotating JWT_SECRET would invalidate), and point at
// docs/ENCRYPTION_KEY_ROTATION.md. The guard uses env.ENCRYPTION_KEY (the
// getEnv() Zod-validated cached path), NOT process.env.ENCRYPTION_KEY
// (Pitfall 3: index.ts is the validated entry point). Source-string
// assertion — fails the build if the block is reordered, loses the
// required tokens, or reverts to logger.warn.
describe("index.ts boot order — ENCRYPTION_KEY hard-default (Phase 162, ENC-01)", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  // The hard-default guard line: `if (env.NODE_ENV === "production" && !env.ENCRYPTION_KEY)`
  // — match the ENCRYPTION_KEY token co-located with `production` on an `if (` guard
  // line (NOT a comment — the Phase 162 comment also contains both tokens).
  const encryptionKeyWarningLine = lineNumberOfFirstMatch(
    lines,
    /^\s*if\b.*(?:ENCRYPTION_KEY.*production|production.*ENCRYPTION_KEY)/,
  );
  // Phase 31 (FLOW-02, D-04): the guard precedes BOTH the server allocation
  // and the awaited boot chain.
  const createServerLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+server\s*=\s*createServer\s*\(\s*app\s*\)/,
  );
  const bootServerCallLine = lineNumberOfFirstMatch(
    lines,
    /^\s*(?:void\s+)?bootServer\s*\(/,
  );

  test("ENCRYPTION_KEY production hard-default block is present in index.ts", () => {
    expect(encryptionKeyWarningLine).toBeGreaterThan(0);
  });

  test("ENCRYPTION_KEY hard-default fires BEFORE const server = createServer(app) (D-04 placement)", () => {
    expect(createServerLine).toBeGreaterThan(0);
    expect(encryptionKeyWarningLine).toBeLessThan(createServerLine);
  });

  test("ENCRYPTION_KEY hard-default fires BEFORE the bootServer( call (D-04 — no bind on a rejected boot)", () => {
    expect(bootServerCallLine).toBeGreaterThan(0);
    expect(encryptionKeyWarningLine).toBeLessThan(bootServerCallLine);
  });

  test("ENCRYPTION_KEY block uses logger.error + process.exit(1) (Phase 162 escalation, not Phase 157 warn)", () => {
    // Extract the source substring of the ENCRYPTION_KEY block: from the
    // guard line up to (but not including) the createServer line (the REDIS
    // advisory now lives in services/bootServer.ts, not below this block).
    const blockStart = encryptionKeyWarningLine - 1; // 0-based index
    const blockEnd = createServerLine - 1;
    const block = lines.slice(blockStart, blockEnd).join("\n");
    expect(block).toContain("logger.error");
    expect(block).toContain("process.exit(1)");
    // The Phase 157 logger.warn is GONE from this block.
    expect(block).not.toContain("logger.warn");
  });

  test("ENCRYPTION_KEY hard-default message names ENCRYPTION_KEY, scryptSync/scrypt, and the runbook path (content invariant)", () => {
    expect(src).toContain("ENCRYPTION_KEY");
    expect(src).toContain("scryptSync");
    expect(src).toContain("ENCRYPTION_KEY_ROTATION.md");
  });

  test("ENCRYPTION_KEY guard uses env.ENCRYPTION_KEY (getEnv() path), not process.env.ENCRYPTION_KEY (Pitfall 3)", () => {
    const guardLine = lines[encryptionKeyWarningLine - 1]!;
    expect(guardLine).toContain("env.ENCRYPTION_KEY");
    expect(guardLine).not.toContain("process.env.ENCRYPTION_KEY");
  });

  test("REDIS_URL advisory moved with the boot chain — present in bootServer.ts AFTER $connect (Phase 161 ordering preserved across files)", () => {
    const bootLines = readBootServerSource().split(/\r?\n/);
    const redisUrlWarningLine = lineNumberOfFirstMatch(
      bootLines,
      /^\s*if\b.*(?:REDIS_URL.*production|production.*REDIS_URL)/,
    );
    const prismaConnectLine = lineNumberOfFirstMatch(
      bootLines,
      /await\s+prisma\.\$connect\s*\(\s*\)/,
    );
    expect(redisUrlWarningLine).toBeGreaterThan(0);
    expect(prismaConnectLine).toBeGreaterThan(0);
    expect(redisUrlWarningLine).toBeGreaterThan(prismaConnectLine);
  });
});

// Phase 161 (DR-04): the server must emit a logger.warn at boot when
// REDIS_URL is unset in production. Phase 31 (FLOW-02, D-04): the advisory
// moved with the boot chain into services/bootServer.ts, immediately AFTER
// `await prisma.$connect()` and BEFORE the first seed call (a failed DB
// connection is fatal and never reaches it). The message must mention
// REDIS_URL and "single-instance" (D-02 content). It must use `env.REDIS_URL`
// (the getEnv() cached, Zod-validated path that redisService.ts consumes) NOT
// `process.env.REDIS_URL`. Logs the key NAME only — never the value (V7
// Logging, T-161-12). Source-string assertion — fails the build if the block
// is reordered or its wording loses the required tokens.
describe("index.ts boot order — REDIS_URL warning (Phase 161, DR-04)", () => {
  const src = readBootServerSource();
  const lines = src.split(/\r?\n/);

  // The warning guard line: `if (env.NODE_ENV === "production" && !env.REDIS_URL)`
  // — match the REDIS_URL token co-located with `production` on an `if (` guard
  // line (NOT a comment).
  const redisUrlWarningLine = lineNumberOfFirstMatch(
    lines,
    /^\s*if\b.*(?:REDIS_URL.*production|production.*REDIS_URL)/,
  );
  const prismaConnectLine = lineNumberOfFirstMatch(
    lines,
    /await\s+prisma\.\$connect\s*\(\s*\)/,
  );
  // The first seed step after the advisory — `await seedDatabase();`.
  const firstSeedLine = lineNumberOfFirstMatch(
    lines,
    /^\s*await\s+seedDatabase\s*\(\s*\)/,
  );

  test("REDIS_URL production warning block is present in bootServer.ts", () => {
    expect(redisUrlWarningLine).toBeGreaterThan(0);
  });

  test("REDIS_URL warning fires AFTER await prisma.$connect() (D-04 placement — a failed connection never reaches it)", () => {
    expect(prismaConnectLine).toBeGreaterThan(0);
    expect(redisUrlWarningLine).toBeGreaterThan(prismaConnectLine);
  });

  test("REDIS_URL warning fires BEFORE the first seed call (D-04 placement)", () => {
    expect(firstSeedLine).toBeGreaterThan(0);
    expect(redisUrlWarningLine).toBeLessThan(firstSeedLine);
  });

  test("ENCRYPTION_KEY guard stays in index.ts BEFORE createServer; REDIS advisory in the boot module (both guards kept their new placement)", () => {
    const indexLines = readIndexTsSource().split(/\r?\n/);
    const encryptionKeyWarningLine = lineNumberOfFirstMatch(
      indexLines,
      /^\s*if\b.*(?:ENCRYPTION_KEY.*production|production.*ENCRYPTION_KEY)/,
    );
    const createServerLine = lineNumberOfFirstMatch(
      indexLines,
      /^\s*const\s+server\s*=\s*createServer\s*\(\s*app\s*\)/,
    );
    expect(encryptionKeyWarningLine).toBeGreaterThan(0);
    expect(createServerLine).toBeGreaterThan(0);
    expect(encryptionKeyWarningLine).toBeLessThan(createServerLine);
  });

  test("warning message mentions REDIS_URL + single-instance (D-02 content)", () => {
    expect(src).toContain("REDIS_URL");
    expect(src).toContain("single-instance");
  });

  test("warning uses getEnv().REDIS_URL (env.REDIS_URL) not process.env.REDIS_URL (Zod-validated, cached path)", () => {
    expect(src).toContain("env.REDIS_URL");
    // The DR-04 warning guard must NOT read process.env.REDIS_URL directly.
    // Find the DR-04 guard line and assert it uses env.REDIS_URL not process.env.
    const redisUrlGuardLine = lines[redisUrlWarningLine - 1]!;
    expect(redisUrlGuardLine).toContain("env.REDIS_URL");
    expect(redisUrlGuardLine).not.toContain("process.env.REDIS_URL");
  });
});

// Phase 164 (SCALE-04, Q-01/Q-04, D-03/D-04): pg-boss job-queue boot-order
// invariants. Source-string assertion — reads index.ts and asserts:
//   - startJobQueue() runs AFTER await prisma.$connect() (D-03)
//   - startJobQueue() runs BEFORE the NODE_ENV==="production" scheduler block (D-03)
//   - stopJobQueue() runs AFTER shutdownMCPConnections() (the last of the 7
//     scheduler shutdowns) and BEFORE shutdownEnterprisePlugin() +
//     prisma.$disconnect() (D-04 — drains in-flight jobs while the DB is up).
// Reuses the module-level readIndexTsSource() + lineNumberOfFirstMatch()
// helpers (defined above — do NOT redefine). Fails the build if the boot
// sequence is reordered and breaks the invariants.
describe("index.ts boot order — pg-boss (Phase 164, Q-01/Q-04)", () => {
  // Phase 31 (FLOW-02): the connect/heal/start chain moved to
  // services/bootServer.ts; the production scheduler block stayed in index.ts
  // as post-bind work, so "before the scheduler block" is now expressed as
  // "before the server.listen() bind" in the boot module.
  const src = readBootServerSource();
  const lines = src.split(/\r?\n/);

  const prismaConnectLine = lineNumberOfFirstMatch(
    lines,
    /await\s+prisma\.\$connect\s*\(\s*\)/,
  );
  // Match the `await startJobQueue();` call site (NOT the import line, NOT the
  // function definition in jobQueue.ts, NOT comment lines). The `await` prefix
  // excludes the import and the definition; comment lines that mention
  // `startJobQueue` without `await` are also excluded.
  const jobQueueStartLine = lineNumberOfFirstMatch(
    lines,
    /await\s+startJobQueue\s*\(\s*\)/,
  );
  // pgboss-queue-pkey-duplicate: the self-heal's own contract is "run once per
  // boot BEFORE any pg-boss work". Repairing after `boss.start()` meant the
  // start had already bootstrapped pg-boss's queues against the corrupted
  // index, and since the start latch does not retry, the repair landed on a
  // queue that stayed offline until a restart.
  const pgbossHealLine = lineNumberOfFirstMatch(
    lines,
    /await\s+healPgbossQueueDuplicates\s*\(\s*\)/,
  );
  const listenLine = lineNumberOfFirstMatch(lines, /^\s*server\.listen\s*\(/);
  // Phase 202 (D-06): the shutdown body moved to services/shutdownSequence.ts —
  // the teardown-order pins read THAT source (the `await\s+` prefix convention
  // is preserved verbatim).
  const seqLines = readShutdownSequenceSource().split(/\r?\n/);
  // `await shutdownMCPConnections();` — the `await` prefix excludes comment
  // lines that mention the function name in prose.
  const shutdownMCPConnectionsLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+shutdownMCPConnections\s*\(\s*\)/,
  );
  const jobQueueStopLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+stopJobQueue\s*\(\s*\)/,
  );
  // `await shutdownEnterprisePlugin();` — the `await` prefix excludes the
  // comment that mentions the function name in prose.
  const shutdownEnterpriseLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+shutdownEnterprisePlugin\s*\(\s*\)/,
  );
  const prismaDisconnectLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+prisma\.\$disconnect\s*\(\s*\)/,
  );

  test("startJobQueue() call site is present in the boot chain", () => {
    expect(jobQueueStartLine).toBeGreaterThan(0);
  });

  test("startJobQueue() runs AFTER await prisma.$connect() (D-03)", () => {
    expect(prismaConnectLine).toBeGreaterThan(0);
    expect(jobQueueStartLine).toBeGreaterThan(prismaConnectLine);
  });

  test("the pgboss queue self-heal runs BEFORE startJobQueue()", () => {
    expect(pgbossHealLine).toBeGreaterThan(0);
    expect(pgbossHealLine).toBeLessThan(jobQueueStartLine);
  });

  test("startJobQueue() runs BEFORE the server.listen() bind (scheduler block now fires post-bind)", () => {
    expect(listenLine).toBeGreaterThan(0);
    expect(jobQueueStartLine).toBeLessThan(listenLine);
  });

  test("stopJobQueue() call site is present in the gracefulShutdown body (shutdownSequence.ts — Phase 202 D-06 extraction)", () => {
    expect(jobQueueStopLine).toBeGreaterThan(0);
  });

  test("stopJobQueue() runs BEFORE await prisma.$disconnect() (D-04 — drain while DB is up)", () => {
    expect(prismaDisconnectLine).toBeGreaterThan(0);
    expect(jobQueueStopLine).toBeLessThan(prismaDisconnectLine);
  });

  test("stopJobQueue() runs BEFORE shutdownEnterprisePlugin() (D-04)", () => {
    expect(shutdownEnterpriseLine).toBeGreaterThan(0);
    expect(jobQueueStopLine).toBeLessThan(shutdownEnterpriseLine);
  });

  test("stopJobQueue() runs AFTER shutdownMCPConnections() (D-04 — after MCP teardown)", () => {
    expect(shutdownMCPConnectionsLine).toBeGreaterThan(0);
    expect(jobQueueStopLine).toBeGreaterThan(shutdownMCPConnectionsLine);
  });
});

// Phase 165 (SCALE-04, Q-02/Q-03): scheduler-init-async boot-order
// invariants. Source-string assertion — reads index.ts and asserts:
//   - all 8 init*Scheduler() calls are preceded by `await` (Pitfall 4 — the
//     `await\s+` prefix excludes import lines + comment lines that mention
//     the function name in prose)
//   - the 8 init calls run AFTER `await startJobQueue()` (pg-boss must be up
//     first — T-165-12)
//   - the 7 per-scheduler shutdown* calls are ABSENT from the source
//     (removed from gracefulShutdown; pg-boss stopJobQueue drains workers —
//     T-165-14)
//   - stopJobQueue is still present (Phase 164 preserved, not removed)
//   - the 2 non-migrated 10s pollers (initOcrPipelineScheduler,
//     initSynthesisPipelineScheduler) are still present and NOT awaited
//     (D-01 — they stay sync setInterval)
// Reuses the module-level readIndexTsSource() + lineNumberOfFirstMatch()
// helpers (defined above — do NOT redefine). Fails the build if the boot
// sequence is reordered and breaks the invariants.
describe("index.ts boot order — scheduler init async (Phase 165, Q-02)", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  // Pitfall 4: the `await\s+` prefix excludes import lines (`import { init... }`)
  // and comment lines that mention the function name in prose. Each test
  // asserts the call site (the awaited invocation) is present in the source.
  const initMCPReaperLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initMCPReaperScheduler\s*\(\s*\)/,
  );
  const initSynthesisReaperLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initSynthesisReaperScheduler\s*\(\s*\)/,
  );
  const initVectorCleanupLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initVectorCleanupScheduler\s*\(\s*\)/,
  );
  const initMCPHealthCheckLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initMCPHealthCheckScheduler\s*\(\s*\)/,
  );
  const initUploadDraftReaperLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initUploadDraftReaperScheduler\s*\(\s*\)/,
  );
  const initChatMessageReaperLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initChatMessageReaperScheduler\s*\(\s*\)/,
  );
  const initFidelitySamplingLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initFidelitySamplingScheduler\s*\(\s*\)/,
  );
  const initWikiConsistencyLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initWikiConsistencyScheduler\s*\(\s*\)/,
  );
  // Phase 31 (FLOW-02): startJobQueue moved to services/bootServer.ts — read
  // it there; the scheduler inits stayed in index.ts as post-bind work.
  const bootLines = readBootServerSource().split(/\r?\n/);
  const jobQueueStartLine = lineNumberOfFirstMatch(
    bootLines,
    /await\s+startJobQueue\s*\(\s*\)/,
  );
  const listenLine = lineNumberOfFirstMatch(bootLines, /^\s*server\.listen\s*\(/);
  // Phase 31 (FLOW-02, D-02): the production scheduler block now lives in
  // startPostBindWork(), invoked from onListening. Anchor the owner + wiring.
  const postBindFnLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+startPostBindWork\s*=\s*async/,
  );
  const onListeningLine = lineNumberOfFirstMatch(lines, /^\s*const\s+onListening\s*=/);
  const postBindInvokeLine = lineNumberOfFirstMatch(
    lines,
    /void\s+startPostBindWork\s*\(\s*\)/,
  );
  // Phase 202 (D-06): the stopJobQueue call site lives in the extracted
  // gracefulShutdown body (shutdownSequence.ts) — read that source.
  const jobQueueStopLine = lineNumberOfFirstMatch(
    readShutdownSequenceSource().split(/\r?\n/),
    /await\s+stopJobQueue\s*\(\s*\)/,
  );

  test("initMCPReaperScheduler is awaited (async pg-boss registration)", () => {
    expect(initMCPReaperLine).toBeGreaterThan(0);
  });

  test("initSynthesisReaperScheduler is awaited (async pg-boss registration)", () => {
    expect(initSynthesisReaperLine).toBeGreaterThan(0);
  });

  test("initVectorCleanupScheduler is awaited (async pg-boss registration)", () => {
    expect(initVectorCleanupLine).toBeGreaterThan(0);
  });

  test("initMCPHealthCheckScheduler is awaited (async pg-boss registration)", () => {
    expect(initMCPHealthCheckLine).toBeGreaterThan(0);
  });

  test("initUploadDraftReaperScheduler is awaited (async pg-boss registration)", () => {
    expect(initUploadDraftReaperLine).toBeGreaterThan(0);
  });

  test("initChatMessageReaperScheduler is awaited (async pg-boss registration)", () => {
    expect(initChatMessageReaperLine).toBeGreaterThan(0);
  });

  test("initFidelitySamplingScheduler is awaited (async pg-boss registration, Plan 04)", () => {
    expect(initFidelitySamplingLine).toBeGreaterThan(0);
  });

  test("initWikiConsistencyScheduler is awaited (async pg-boss registration)", () => {
    expect(initWikiConsistencyLine).toBeGreaterThan(0);
  });

  test("initImageRetentionScheduler is awaited (Phase 264, IMG-03 daily reaper)", () => {
    const line = lineNumberOfFirstMatch(
      lines,
      /await\s+initImageRetentionScheduler\s*\(\s*\)/,
    );
    expect(line).toBeGreaterThan(0);
  });

  test("scheduler inits run AFTER startJobQueue (pg-boss must be up first — T-165-12)", () => {
    // startJobQueue() runs pre-bind in bootServer.ts; the scheduler inits run
    // post-bind from onListening, so jobQueue must precede the listen bind.
    expect(jobQueueStartLine).toBeGreaterThan(0);
    expect(listenLine).toBeGreaterThan(0);
    expect(jobQueueStartLine).toBeLessThan(listenLine);
    // The inits live INSIDE startPostBindWork, which onListening invokes.
    expect(postBindFnLine).toBeGreaterThan(0);
    expect(initMCPReaperLine).toBeGreaterThan(postBindFnLine);
    expect(onListeningLine).toBeGreaterThan(0);
    expect(postBindInvokeLine).toBeGreaterThan(onListeningLine);
  });

  test("gracefulShutdown no longer calls shutdownMCPReaper (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownMCPReaper\s*\(\s*\)/);
  });

  test("gracefulShutdown no longer calls shutdownSynthesisReaper (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownSynthesisReaper\s*\(\s*\)/);
  });

  test("gracefulShutdown no longer calls shutdownVectorCleanup (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownVectorCleanup\s*\(\s*\)/);
  });

  test("gracefulShutdown no longer calls shutdownMCPHealthCheck (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownMCPHealthCheck\s*\(\s*\)/);
  });

  test("gracefulShutdown no longer calls shutdownUploadDraftReaper (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownUploadDraftReaper\s*\(\s*\)/);
  });

  test("gracefulShutdown no longer calls shutdownChatMessageReaper (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownChatMessageReaper\s*\(\s*\)/);
  });

  test("gracefulShutdown no longer calls shutdownWikiConsistency (T-165-14)", () => {
    expect(src).not.toMatch(/await\s+shutdownWikiConsistency\s*\(\s*\)/);
  });

  test("stopJobQueue is still present in gracefulShutdown (Phase 164 preserved)", () => {
    expect(jobQueueStopLine).toBeGreaterThan(0);
  });

  test("the 2 non-migrated 10s pollers are still present and NOT awaited (D-01)", () => {
    // OCR + synthesis pipeline pollers stay sync setInterval (D-01 — 10s
    // latency-sensitive, cron min granularity is 1min). Assert presence:
    expect(src).toMatch(/initOcrPipelineScheduler\s*\(\s*\)/);
    expect(src).toMatch(/initSynthesisPipelineScheduler\s*\(\s*\)/);
    // Assert NOT awaited (D-01 — they must not gain an await prefix):
    expect(src).not.toMatch(/await\s+initOcrPipelineScheduler/);
    expect(src).not.toMatch(/await\s+initSynthesisPipelineScheduler/);
  });
});

// Phase 195 (MCPO-01 D-12): the OAuth refresh scheduler is awaited in the
// production block AFTER initDlpBackfillScheduler() and BEFORE the
// initializeMCPConnections() fire-and-forget. Source-string assertion —
// fails the build if the insert position drifts (boot-order invariant).
describe("index.ts boot order — mcp-oauth-refresh scheduler (Phase 195, D-12)", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  const dlpBackfillLine = lineNumberOfFirstMatch(lines, /await\s+initDlpBackfillScheduler\s*\(\s*\)/);
  const oauthRefreshLine = lineNumberOfFirstMatch(lines, /await\s+initMCPOAuthRefreshScheduler\s*\(\s*\)/);
  const initializeMCPLine = lineNumberOfFirstMatch(lines, /initializeMCPConnections\s*\(\s*\)\s*\.catch/);
  const schedulerBlockLine = lineNumberOfFirstMatch(
    lines,
    /if\s*\(\s*env\.NODE_ENV\s*===\s*["']production["']\s*\)/,
  );
  // Phase 31 (FLOW-02, D-02): the production block is post-bind work inside
  // startPostBindWork, invoked from onListening.
  const postBindFnLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+startPostBindWork\s*=\s*async/,
  );
  const onListeningLine = lineNumberOfFirstMatch(lines, /^\s*const\s+onListening\s*=/);
  const postBindInvokeLine = lineNumberOfFirstMatch(
    lines,
    /void\s+startPostBindWork\s*\(\s*\)/,
  );

  test("initMCPOAuthRefreshScheduler is awaited (async pg-boss registration)", () => {
    expect(oauthRefreshLine).toBeGreaterThan(0);
  });

  test("initMCPOAuthRefreshScheduler runs AFTER initDlpBackfillScheduler (D-12 insert position)", () => {
    expect(dlpBackfillLine).toBeGreaterThan(0);
    expect(oauthRefreshLine).toBeGreaterThan(dlpBackfillLine);
  });

  test("initMCPOAuthRefreshScheduler runs BEFORE the initializeMCPConnections fire-and-forget", () => {
    expect(initializeMCPLine).toBeGreaterThan(0);
    expect(oauthRefreshLine).toBeLessThan(initializeMCPLine);
  });

  test("initMCPOAuthRefreshScheduler is inside the production-only scheduler block of startPostBindWork", () => {
    expect(schedulerBlockLine).toBeGreaterThan(0);
    expect(oauthRefreshLine).toBeGreaterThan(schedulerBlockLine);
    expect(postBindFnLine).toBeGreaterThan(0);
    expect(oauthRefreshLine).toBeGreaterThan(postBindFnLine);
    expect(onListeningLine).toBeGreaterThan(0);
    expect(postBindInvokeLine).toBeGreaterThan(onListeningLine);
  });
});

// Phase 200 (ECCO-06, D-09): the connector health-check scheduler is awaited
// in the production block immediately after initMCPOAuthRefreshScheduler().
// Source-string assertion — fails the build if the insert position drifts
// (boot-order invariant, same shape as the mcp-oauth-refresh pins above).
describe("index.ts boot order — connector-health scheduler (Phase 200, D-09)", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  const connectorHealthLine = lineNumberOfFirstMatch(lines, /await\s+initConnectorHealthCheckScheduler\s*\(\s*\)/);
  const oauthRefreshLine = lineNumberOfFirstMatch(lines, /await\s+initMCPOAuthRefreshScheduler\s*\(\s*\)/);
  const schedulerBlockLine = lineNumberOfFirstMatch(
    lines,
    /if\s*\(\s*env\.NODE_ENV\s*===\s*["']production["']\s*\)/,
  );
  // Phase 31 (FLOW-02, D-02): the production block is post-bind work inside
  // startPostBindWork, invoked from onListening.
  const postBindFnLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+startPostBindWork\s*=\s*async/,
  );

  test("initConnectorHealthCheckScheduler is awaited (async pg-boss registration)", () => {
    expect(connectorHealthLine).toBeGreaterThan(0);
  });

  test("initConnectorHealthCheckScheduler runs AFTER initMCPOAuthRefreshScheduler (D-09 insert position)", () => {
    expect(oauthRefreshLine).toBeGreaterThan(0);
    expect(connectorHealthLine).toBeGreaterThan(oauthRefreshLine);
  });

  test("initConnectorHealthCheckScheduler is inside the production-only scheduler block of startPostBindWork (mcpHealthCheck precedent)", () => {
    expect(schedulerBlockLine).toBeGreaterThan(0);
    expect(connectorHealthLine).toBeGreaterThan(schedulerBlockLine);
    expect(postBindFnLine).toBeGreaterThan(0);
    expect(connectorHealthLine).toBeGreaterThan(postBindFnLine);
  });
});

// Phase 195 (MCPO-01 D-07/Pitfall 2): the PUBLIC OAuth callback router mounts
// at /api/mcp-connections BEFORE the admin-gated mcpRoutes — Express matches
// app.use in registration order, and mcpRoutes' router-level
// authMiddleware+tenant+requireAdmin would 401 the IdP browser redirect
// before any handler ran. Source-string assertion — fails the build if the
// mount order drifts.
describe("index.ts mount order — mcpOAuthCallbackRouter before mcpRoutes (Phase 195, D-07)", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  const callbackRouterLine = lineNumberOfFirstMatch(
    lines,
    /app\.use\s*\(\s*["']\/api\/mcp-connections["']\s*,\s*mcpOAuthCallbackRouter\s*\)/,
  );
  const adminRouterLine = lineNumberOfFirstMatch(
    lines,
    /app\.use\s*\(\s*["']\/api\/mcp-connections["']\s*,\s*mcpRoutes\s*\)/,
  );

  test("mcpOAuthCallbackRouter mount is present in createApp()", () => {
    expect(callbackRouterLine).toBeGreaterThan(0);
  });

  test("mcpOAuthCallbackRouter mounts BEFORE mcpRoutes (Pitfall 2)", () => {
    expect(adminRouterLine).toBeGreaterThan(0);
    expect(callbackRouterLine).toBeLessThan(adminRouterLine);
  });

  test("mcpOAuthCallbackRouter is imported in index.ts", () => {
    expect(
      lineNumberOfFirstMatch(lines, /import\s+mcpOAuthCallbackRouter\s+from\s+["']\.\/routes\/mcpOAuthCallback["']/)
    ).toBeGreaterThan(0);
  });
});

// Phase 186 (SAAS-05, D-10): SaaS plugin boot-order + reverse-teardown
// invariants. Source-string assertion — reads index.ts and asserts:
//   - await loadSaaSPlugin(app) appears AFTER loadEnterprisePlugin and
//     BEFORE mountCatchAlls (plugin routes registered before the catch-alls
//     — T-186-06: catch-alls stay LAST)
//   - await shutdownSaaSPlugin() appears BEFORE shutdownEnterprisePlugin()
//     (D-10 reverse load order) and both BEFORE prisma.$disconnect()
//   - the SaaS load stays BEFORE the production scheduler block (both
//     plugin loads precede it)
//   - probe edge (T-186-08, mechanism (b)): both plugin loads are DIRECT
//     awaited statements in the boot block (`await\s+` prefix convention) —
//     a register throw in loadSaaSPlugin exits the process BEFORE control
//     can continue on to the catch-all mount line (mechanism (a) — the
//     loader-core-level register-throw → __PROCESS_EXIT__ test — lives in
//     saasLoader.test.ts; the sequential-await structure here makes
//     "exit before mount" structural: an exit inside the awaited load can
//     never continue past it).
// Reuses the module-level readIndexTsSource() + lineNumberOfFirstMatch()
// helpers (defined above — do NOT redefine). Fails the build if the boot
// sequence is reordered and breaks the invariants.
describe("index.ts boot order — SaaS plugin (Phase 186, SAAS-05 D-10)", () => {
  // Phase 31 (FLOW-02): the loader chain + catch-all mount moved to
  // services/bootServer.ts; the production scheduler block stayed in index.ts
  // as post-bind work ("before the scheduler block" → "before the bind").
  const src = readBootServerSource();
  const lines = src.split(/\r?\n/);

  const enterpriseLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadEnterprisePlugin\s*\(\s*app\s*\)/,
  );
  const saasLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadSaaSPlugin\s*\(\s*app\s*\)/,
  );
  const catchAllsLine = lineNumberOfFirstMatch(
    lines,
    // Anchor at statement start: the call site is a bare statement (sync),
    // not awaited — a plain-name regex would first hit the createApp() doc
    // comment that mentions the call ("mounted by mountCatchAlls(app)").
    // The ^\s* prefix excludes `//` comment lines (Phase 165 convention).
    /^\s*mountCatchAlls\s*\(\s*app\s*\)/,
  );
  const listenLine = lineNumberOfFirstMatch(lines, /^\s*server\.listen\s*\(/);
  // Phase 202 (D-06): the shutdown body moved to shutdownSequence.ts — the
  // teardown pins read THAT source.
  const seqLines = readShutdownSequenceSource().split(/\r?\n/);
  const shutdownSaaSLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+shutdownSaaSPlugin\s*\(\s*\)/,
  );
  const shutdownEnterpriseLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+shutdownEnterprisePlugin\s*\(\s*\)/,
  );
  const prismaDisconnectLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+prisma\.\$disconnect\s*\(\s*\)/,
  );

  test("loadSaaSPlugin(app) is present as an awaited boot step", () => {
    expect(saasLine).toBeGreaterThan(0);
  });

  test("loadSaaSPlugin(app) runs AFTER loadEnterprisePlugin(app) (D-10)", () => {
    expect(enterpriseLine).toBeGreaterThan(0);
    expect(saasLine).toBeGreaterThan(enterpriseLine);
  });

  test("loadSaaSPlugin(app) runs BEFORE mountCatchAlls(app) (T-186-06 — catch-alls stay LAST)", () => {
    expect(catchAllsLine).toBeGreaterThan(0);
    expect(saasLine).toBeLessThan(catchAllsLine);
  });

  test("loadSaaSPlugin(app) runs BEFORE the server.listen() bind (both plugin loads precede it)", () => {
    expect(listenLine).toBeGreaterThan(0);
    expect(saasLine).toBeLessThan(listenLine);
  });

  test("loadSaaSPlugin(app) is a direct awaited statement in the boot block (probe-edge mechanism (b) — T-186-08)", () => {
    // The await\s+ prefix proves the load is a sequential awaited step in
    // the boot block: an exit (process.exit(1) on register throw, proven at
    // loader-core level in saasLoader.test.ts) inside it cannot continue on
    // to the catch-all mount — no half-mounted route surface.
    expect(lines[saasLine - 1]).toMatch(/^\s*await\s+loadSaaSPlugin\s*\(\s*app\s*\)/);
  });

  test("shutdownSaaSPlugin is called in gracefulShutdown BEFORE shutdownEnterprisePlugin (D-10 reverse load order)", () => {
    expect(shutdownSaaSLine).toBeGreaterThan(0);
    expect(shutdownEnterpriseLine).toBeGreaterThan(0);
    expect(shutdownSaaSLine).toBeLessThan(shutdownEnterpriseLine);
  });

  test("both plugin shutdowns run BEFORE prisma.$disconnect (teardown can still hit the DB)", () => {
    expect(prismaDisconnectLine).toBeGreaterThan(0);
    expect(shutdownSaaSLine).toBeLessThan(prismaDisconnectLine);
    expect(shutdownEnterpriseLine).toBeLessThan(prismaDisconnectLine);
  });
});

// Phase 2 (CORE-02) — the `webstudio` facade in the REAL boot chain.
//
// The facade loads after SaaS and before the managed plugins; the core-owned
// `'upgrade'` listener stays after the managed load because it aggregates
// `allLoaders` (which includes the webstudio loader created at module load).
// Source-string assertion: any reordering that would change which middleware
// sees which request becomes a red test (T-2-01).
// Reuses the module-level readIndexTsSource() + lineNumberOfFirstMatch() +
// codeOnlyLines() helpers (do NOT redefine them).
describe("webstudio loader boot order (CORE-02)", () => {
  // Phase 31 (FLOW-02): the loader chain moved to services/bootServer.ts; the
  // dedicated facade import lives in the bootDefaults.ts factory.
  const src = readBootServerSource();
  const rawLines = src.split(/\r?\n/);
  const lines = codeOnlyLines(src);

  const enterpriseLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadEnterprisePlugin\s*\(\s*app\s*\)/,
  );
  const saasLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadSaaSPlugin\s*\(\s*app\s*\)/,
  );
  const webstudioLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadWebStudioPlugin\s*\(\s*app\s*\)/,
  );
  const managedLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadManagedPlugins\s*\(\s*app\s*\)/,
  );
  // Statement-start anchors — a plain-name regex would first hit a comment.
  const attachLine = lineNumberOfFirstMatch(
    lines,
    /^\s*attachUpgradeDispatcher\s*\(/,
  );
  const catchAllsLine = lineNumberOfFirstMatch(
    lines,
    /^\s*mountCatchAlls\s*\(\s*app\s*\)/,
  );

  test("loadWebStudioPlugin(app) is present as a direct awaited boot step", () => {
    expect(webstudioLine).toBeGreaterThan(0);
    expect(rawLines[webstudioLine - 1]).toMatch(
      /^\s*await\s+loadWebStudioPlugin\s*\(\s*app\s*\)/,
    );
  });

  test("runs AFTER loadSaaSPlugin(app) and BEFORE loadManagedPlugins(app) (CORE-02)", () => {
    expect(saasLine).toBeGreaterThan(0);
    expect(managedLine).toBeGreaterThan(0);
    expect(webstudioLine).toBeGreaterThan(saasLine);
    expect(webstudioLine).toBeLessThan(managedLine);
  });

  test("runs AFTER loadEnterprisePlugin(app)", () => {
    expect(enterpriseLine).toBeGreaterThan(0);
    expect(webstudioLine).toBeGreaterThan(enterpriseLine);
  });

  // quick 261026-1yv (decision 3A): loadWebStudioPlugin now reads the tier
  // flag through `isFeatureEnabled` → `getLicenseInfo()`, which lazily
  // initializes when the cache is empty. initLicense() still runs FIRST in the
  // boot block, so the read is a cache hit and cannot throw at boot. Pin the
  // ordering so a future move of the loader above initLicense turns red.
  test("initLicense() runs BEFORE loadWebStudioPlugin(app) — the tier-flag read depends on it", () => {
    const initLicenseLine = lineNumberOfFirstMatch(lines, /initLicense\s*\(\s*\)/);
    expect(initLicenseLine).toBeGreaterThan(0);
    expect(webstudioLine).toBeGreaterThan(initLicenseLine);
  });

  test("runs BEFORE attachUpgradeDispatcher and mountCatchAlls(app)", () => {
    expect(attachLine).toBeGreaterThan(0);
    expect(catchAllsLine).toBeGreaterThan(0);
    expect(webstudioLine).toBeLessThan(attachLine);
    expect(webstudioLine).toBeLessThan(catchAllsLine);
  });

  test("attachUpgradeDispatcher stays AFTER loadManagedPlugins (it aggregates allLoaders)", () => {
    expect(managedLine).toBeGreaterThan(0);
    expect(attachLine).toBeGreaterThan(managedLine);
  });

  test("the boot comment names loadWebStudioPlugin and bootDefaults.ts imports the dedicated facade", () => {
    // Raw lines: codeOnlyLines() blanks the comment this test is about.
    const preceding = rawLines.slice(Math.max(0, webstudioLine - 20), webstudioLine - 1);
    expect(preceding.some((l) => /loadWebStudioPlugin/.test(l))).toBe(true);
    expect(readBootDefaultsSource()).toMatch(
      /from\s+["']\.\/webstudioLoader["']/,
    );
  });
});

// Phase 193 (LDAP-01, D-13): the community composite login route mounts
// AFTER both plugin loads and BEFORE mountCatchAlls — the defer-then-serve
// window. The enterprise LDAP route (mounted via the plugin loader) next()s
// fallback-eligible requests on this SAME /api/auth path; the composite
// router is the sole local-auth fallback arm. Source-string assertion —
// fails the build if the mount is reordered (before the plugins = enterprise
// requests would double-handle; after the catch-alls = deferred requests
// would 404 instead of falling back).
describe("index.ts boot order — authLdapComposite mount (Phase 193, D-13)", () => {
  // Phase 31 (FLOW-02): the loader chain, the composite mount and the
  // catch-alls moved to services/bootServer.ts; the factory import lives in
  // the bootDefaults.ts factory.
  const src = readBootServerSource();
  const lines = src.split(/\r?\n/);

  const enterpriseLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadEnterprisePlugin\s*\(\s*app\s*\)/,
  );
  const saasLine = lineNumberOfFirstMatch(
    lines,
    /await\s+loadSaaSPlugin\s*\(\s*app\s*\)/,
  );
  const compositeLine = lineNumberOfFirstMatch(
    lines,
    /app\.use\s*\(\s*["']\/api\/auth["']\s*,\s*createAuthLdapCompositeRouter\s*\(\s*\)\s*\)/,
  );
  const catchAllsLine = lineNumberOfFirstMatch(
    lines,
    /^\s*mountCatchAlls\s*\(\s*app\s*\)/,
  );

  test("createAuthLdapCompositeRouter mount is present in the boot chain", () => {
    expect(compositeLine).toBeGreaterThan(0);
  });

  test("the composite mount runs AFTER loadEnterprisePlugin (defer receiver, not competitor)", () => {
    expect(enterpriseLine).toBeGreaterThan(0);
    expect(compositeLine).toBeGreaterThan(enterpriseLine);
  });

  test("the composite mount runs AFTER loadSaaSPlugin", () => {
    expect(saasLine).toBeGreaterThan(0);
    expect(compositeLine).toBeGreaterThan(saasLine);
  });

  test("the composite mount runs BEFORE mountCatchAlls (deferred requests must reach it, not the 404)", () => {
    expect(catchAllsLine).toBeGreaterThan(0);
    expect(compositeLine).toBeLessThan(catchAllsLine);
  });

  test("the composite router factory is imported in bootDefaults.ts", () => {
    const importLine = lineNumberOfFirstMatch(
      readBootDefaultsSource().split(/\r?\n/),
      /import\s*\{[^}]*createAuthLdapCompositeRouter[^}]*\}\s*from\s*["'](?:\.\/routes|\.\.\/routes)\/authLdapComposite["']/,
    );
    expect(importLine).toBeGreaterThan(0);
  });
});

// Phase 199 (199-03, D-05/Pitfall 5): the DISCORD boot-registry lesson —
// index.ts must NOT side-effect-import the platform adapters or the gateway
// manager; the community init (Phase 247, D-04) registers them explicitly
// from the dev+prod scheduler cluster, right AFTER
// initConnectorPollScheduler(), via call-time require. Source-string
// assertion — fails the build if the wiring drifts (the 198-04 regression,
// discord edition).
describe("index.ts boot order — explicit connectors init (Phase 247, D-04)", () => {
  const src = readIndexTsSource();
  const lines = codeOnlyLines(src);

  // Phase 247 (D-04): the adapters are back in-tree, but index.ts stays
  // import-clean — initConnectors() lazy-requires them, so a direct
  // side-effect import regressing into index.ts would load `ws` (and every
  // adapter) at import time. The three ABSENT pins below are the guard.
  const telegramImportLine = lineNumberOfFirstMatch(
    lines,
    /import\s+["']\.\/services\/connectors\/telegram["']/,
  );
  const discordImportLine = lineNumberOfFirstMatch(
    lines,
    /import\s+["']\.\/services\/connectors\/discord["']/,
  );
  const gatewayImportLine = lineNumberOfFirstMatch(
    lines,
    /from\s+["']\.\/services\/connectors\/discordGateway["']/,
  );
  const pollInitLine = lineNumberOfFirstMatch(
    lines,
    /^\s*(?:await\s+)?initConnectorPollScheduler\s*\(\s*\)/,
  );
  const connectorsImportLine = lineNumberOfFirstMatch(
    lines,
    /from\s+["']\.\/services\/connectors\/initConnectors["']/,
  );
  const connectorsInitLine = lineNumberOfFirstMatch(
    lines,
    /^\s*initConnectors\s*\(\s*\)\s*;/,
  );
  const discordInitLine = lineNumberOfFirstMatch(
    lines,
    /^\s*initDiscordGateway\s*\(\s*\)\s*\.catch/,
  );
  // Phase 31 (FLOW-02, D-02): the connector init cluster lives in
  // startPostBindWork, invoked from onListening.
  const postBindFnLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+startPostBindWork\s*=\s*async/,
  );
  // Phase 247 (D-05): the shutdown body moved to shutdownSequence.ts — the
  // stopConnectors() teardown pin reads THAT source (it clears the 10s
  // reconciler tick and closes every gateway client before $disconnect).
  const seqLines = readShutdownSequenceSource().split(/\r?\n/);
  const stopConnectorsLine = lineNumberOfFirstMatch(
    seqLines,
    /^\s*stopConnectors\s*\(\s*\)\s*;/,
  );
  const pollSchedulerStopLine = lineNumberOfFirstMatch(
    seqLines,
    /^\s*stopConnectorPollScheduler\s*\(\s*\)\s*;/,
  );
  const prismaDisconnectLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+prisma\.\$disconnect\s*\(\s*\)/,
  );
  const enterpriseShutdownLine = lineNumberOfFirstMatch(
    seqLines,
    /shutdownEnterprisePlugin\s*\(\s*\)/,
  );

  test("NO platform adapter or gateway module is imported directly in index.ts (the init lazy-requires them)", () => {
    const ABSENT = -1; // lineNumberOfFirstMatch contract: no match → -1
    expect(telegramImportLine).toBe(ABSENT);
    expect(discordImportLine).toBe(ABSENT);
    expect(gatewayImportLine).toBe(ABSENT);
    expect(discordInitLine).toBe(ABSENT);
  });

  test("the poll scheduler stays community-side (generic orchestration)", () => {
    expect(pollInitLine).toBeGreaterThan(0);
  });

  test("initConnectors() is imported and called AFTER initConnectorPollScheduler() (D-04)", () => {
    expect(connectorsImportLine).toBeGreaterThan(0);
    expect(connectorsInitLine).toBeGreaterThan(0);
    expect(connectorsInitLine).toBeGreaterThan(pollInitLine);
    // Post-bind work: the cluster lives inside startPostBindWork.
    expect(postBindFnLine).toBeGreaterThan(0);
    expect(connectorsInitLine).toBeGreaterThan(postBindFnLine);
  });

  test("the plugin teardown runs BEFORE prisma.$disconnect (gateway close rides the EE teardown chain)", () => {
    expect(enterpriseShutdownLine).toBeGreaterThan(0);
    expect(prismaDisconnectLine).toBeGreaterThan(0);
    expect(enterpriseShutdownLine).toBeLessThan(prismaDisconnectLine);
  });

  test("stopConnectors() teardown sits BETWEEN the poll-scheduler stop and prisma.$disconnect (Phase 247 D-05)", () => {
    expect(pollSchedulerStopLine).toBeGreaterThan(0);
    expect(stopConnectorsLine).toBeGreaterThan(0);
    expect(prismaDisconnectLine).toBeGreaterThan(0);
    expect(stopConnectorsLine).toBeGreaterThan(pollSchedulerStopLine);
    expect(stopConnectorsLine).toBeLessThan(prismaDisconnectLine);
  });
});
// Phase 202 (PLGM-02/03/04, D-09/D-06): the plugin-manager boot wiring pins.
// Source-string assertion (the established convention in this file):
//   - resolveInstanceLicenseFromDB() sits between initLicense() and the
//     enterprise plugin load (Pitfall 1 — additive async boot step)
//   - loadManagedPlugins(app) sits after loadSaaSPlugin(app), before
//     authLdapComposite AND mountCatchAlls (research Open Q 2 chain)
//   - gracefulShutdown lives ONLY in shutdownSequence.ts — index.ts imports
//     it and points BOTH signal handlers at it (D-06 single path)
//   - teardown order in shutdownSequence.ts: managed → SaaS → enterprise →
//     prisma.$disconnect (D-09)
//   - the storage/plugins boot block: idempotent mkdir + `.tmp-*` orphan
//     sweep (Edge E6)
describe("index.ts boot order — plugin manager (Phase 202, PLGM-02/03/04)", () => {
  // Phase 31 (FLOW-02): the license/loader/mount chain (and the storage/plugins
  // fs block) moved to services/bootServer.ts. index.ts keeps the
  // gracefulShutdown import + signal handlers; shutdownSequence.ts keeps the
  // teardown.
  const src = readIndexTsSource();
  const bootSrc = readBootServerSource();
  const lines = bootSrc.split(/\r?\n/);
  const seqSrc = readShutdownSequenceSource();
  const seqLines = seqSrc.split(/\r?\n/);

  const initLicenseLine = lineNumberOfFirstMatch(lines, /initLicense\s*\(\s*\)/);
  const resolveInstanceLicenseLine = lineNumberOfFirstMatch(
    lines,
    /await\s+resolveInstanceLicenseFromDB\s*\(\s*\)/,
  );
  const enterpriseLine = lineNumberOfFirstMatch(
    lines,
    /loadEnterprisePlugin\s*\(\s*app\s*\)/,
  );
  const saasLine = lineNumberOfFirstMatch(lines, /await\s+loadSaaSPlugin\s*\(\s*app\s*\)/);
  const managedLine = lineNumberOfFirstMatch(lines, /await\s+loadManagedPlugins\s*\(\s*app\s*\)/);
  // Anchor at statement start (Phase 165 convention) — excludes comment lines
  // that mention the router in prose.
  const ldapCompositeLine = lineNumberOfFirstMatch(
    lines,
    /^\s*app\.use\("\/api\/auth",\s*createAuthLdapCompositeRouter\s*\(\s*\)\s*\)/,
  );
  const catchAllsLine = lineNumberOfFirstMatch(
    lines,
    /^\s*mountCatchAlls\s*\(\s*app\s*\)/,
  );

  const managedShutdownLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+shutdownManagedPlugins\s*\(\s*\)/,
  );
  const seqSaasLine = lineNumberOfFirstMatch(seqLines, /await\s+shutdownSaaSPlugin\s*\(\s*\)/);
  const seqEnterpriseLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+shutdownEnterprisePlugin\s*\(\s*\)/,
  );
  const seqDisconnectLine = lineNumberOfFirstMatch(
    seqLines,
    /await\s+prisma\.\$disconnect\s*\(\s*\)/,
  );

  test("resolveInstanceLicenseFromDB() is an awaited boot step (Pitfall 1 — additive async step)", () => {
    expect(resolveInstanceLicenseLine).toBeGreaterThan(0);
    expect(lines[resolveInstanceLicenseLine - 1]).toMatch(
      /^\s*await\s+resolveInstanceLicenseFromDB\s*\(\s*\)/,
    );
  });

  test("resolveInstanceLicenseFromDB() runs AFTER initLicense() and BEFORE the enterprise plugin load (D-07)", () => {
    expect(initLicenseLine).toBeGreaterThan(0);
    expect(enterpriseLine).toBeGreaterThan(0);
    expect(resolveInstanceLicenseLine).toBeGreaterThan(initLicenseLine);
    expect(resolveInstanceLicenseLine).toBeLessThan(enterpriseLine);
  });

  test("loadManagedPlugins(app) is an awaited boot step", () => {
    expect(managedLine).toBeGreaterThan(0);
    expect(lines[managedLine - 1]).toMatch(/^\s*await\s+loadManagedPlugins\s*\(\s*app\s*\)/);
  });

  test("loadManagedPlugins(app) runs AFTER loadSaaSPlugin(app) (D-09 chain)", () => {
    expect(saasLine).toBeGreaterThan(0);
    expect(managedLine).toBeGreaterThan(saasLine);
  });

  test("loadManagedPlugins(app) runs BEFORE authLdapComposite AND mountCatchAlls (research Open Q 2 chain)", () => {
    expect(ldapCompositeLine).toBeGreaterThan(0);
    expect(catchAllsLine).toBeGreaterThan(0);
    expect(managedLine).toBeLessThan(ldapCompositeLine);
    expect(managedLine).toBeLessThan(catchAllsLine);
  });

  test("gracefulShutdown is NO LONGER inline in index.ts (D-06 extraction complete)", () => {
    expect(src).not.toMatch(/const\s+gracefulShutdown\s*=/);
  });

  test("index.ts imports gracefulShutdown from shutdownSequence and points BOTH signal handlers at it (D-06 single path)", () => {
    expect(src).toMatch(/from\s+["']\.\/services\/shutdownSequence["']/);
    expect(src).toMatch(/gracefulShutdown\s*\(\s*["']SIGTERM["']\s*\)/);
    expect(src).toMatch(/gracefulShutdown\s*\(\s*["']SIGINT["']\s*\)/);
  });

  test("shutdownSequence.ts teardown order: managed → SaaS → enterprise → prisma.$disconnect (D-09)", () => {
    expect(managedShutdownLine).toBeGreaterThan(0);
    expect(seqSaasLine).toBeGreaterThan(0);
    expect(seqEnterpriseLine).toBeGreaterThan(0);
    expect(seqDisconnectLine).toBeGreaterThan(0);
    expect(managedShutdownLine).toBeLessThan(seqSaasLine);
    expect(seqSaasLine).toBeLessThan(seqEnterpriseLine);
    expect(seqEnterpriseLine).toBeLessThan(seqDisconnectLine);
  });

  test("storage/plugins boot block: idempotent mkdir + .tmp-* orphan sweep present (Edge E6)", () => {
    expect(bootSrc).toMatch(/fs\.mkdirSync\(PLUGINS_STORAGE_DIR,\s*\{\s*recursive:\s*true\s*\}\)/);
    expect(bootSrc).toMatch(/\.tmp-/);
    expect(bootSrc).toMatch(/rmSync/);
  });
});

// Phase 1 (web-studio risk spike, CORE-01) — the 'upgrade' listener slot.
//
// The core-owned `'upgrade'` listener must be detached in the "webstudio"
// position of the STRICT reverse load order:
//   managed → webstudio → saas → enterprise → prisma.$disconnect
// because webstudio loads after SaaS and before the managed plugins
// (01-RESEARCH.md § Open Questions 1). The difference from "preview before
// managed" is observable ONLY through this assertion, so this test is the
// sole mechanism that preserves "teardown mirrors boot" for the new seam.
//
// It must also precede prisma.$disconnect(): a listener that outlives teardown
// keeps the process alive and keeps accepting upgrades after shutdown began.
describe("shutdownSequence.ts teardown order — webstudio upgrade seam (CORE-01)", () => {
  const seqLines = codeOnlyLines(readShutdownSequenceSource());

  const managedLine = lineNumberOfFirstMatch(seqLines, /\bshutdownManagedPlugins\s*\(\s*\)/);
  // Matches the CALL only: the import line carries no parentheses.
  const detachLine = lineNumberOfFirstMatch(seqLines, /\bdetachUpgradeDispatcher\s*\(\s*\)/);
  // Phase 2 (CORE-02, D-05): the regex MUST tolerate an argument —
  // `\(\s*\)` would not match `shutdownWebStudioPlugin(WEBSTUDIO_TEARDOWN_BUDGET_MS)`.
  const webstudioLine = lineNumberOfFirstMatch(seqLines, /\bshutdownWebStudioPlugin\s*\(/);
  const saasLine = lineNumberOfFirstMatch(seqLines, /\bshutdownSaaSPlugin\s*\(\s*\)/);
  const enterpriseLine = lineNumberOfFirstMatch(seqLines, /\bshutdownEnterprisePlugin\s*\(\s*\)/);
  const disconnectLine = lineNumberOfFirstMatch(seqLines, /await\s+prisma\.\$disconnect\s*\(\s*\)/);

  test("the scan reads code, not the header docblock", () => {
    // The header names three of these calls in prose. If comment stripping
    // regressed, every index would collapse onto those first lines.
    expect(managedLine).toBeGreaterThan(30);
  });

  test("detachUpgradeDispatcher() is called in gracefulShutdown", () => {
    expect(detachLine).toBeGreaterThan(0);
  });

  test("strict reverse load order: managed → webstudio → saas → enterprise", () => {
    expect(managedLine).toBeGreaterThan(0);
    expect(saasLine).toBeGreaterThan(0);
    expect(enterpriseLine).toBeGreaterThan(0);
    expect(managedLine).toBeLessThan(detachLine);
    expect(detachLine).toBeLessThan(saasLine);
    expect(saasLine).toBeLessThan(enterpriseLine);
  });

  test("detachUpgradeDispatcher() runs BEFORE prisma.$disconnect()", () => {
    expect(disconnectLine).toBeGreaterThan(0);
    expect(detachLine).toBeLessThan(disconnectLine);
  });

  test("detachUpgradeDispatcher() is called exactly once", () => {
    const calls = seqLines.filter((l) => /\bdetachUpgradeDispatcher\s*\(\s*\)/.test(l));
    expect(calls).toHaveLength(1);
  });

  // Phase 2 (CORE-02, D-04/D-05): the webstudio PLUGIN teardown joins the same
  // slot, between the dispatcher detach and the SaaS teardown.
  test("shutdownWebStudioPlugin(...) sits between detachUpgradeDispatcher() and shutdownSaaSPlugin()", () => {
    expect(webstudioLine).toBeGreaterThan(0);
    expect(webstudioLine).toBeGreaterThan(detachLine);
    expect(webstudioLine).toBeLessThan(saasLine);
  });

  test("the webstudio teardown receives exactly WEBSTUDIO_TEARDOWN_BUDGET_MS (D-05 — no scattered literal)", () => {
    expect(webstudioLine).toBeGreaterThan(0);
    expect(seqLines[webstudioLine - 1]).toMatch(
      /^\s*await\s+shutdownWebStudioPlugin\s*\(\s*WEBSTUDIO_TEARDOWN_BUDGET_MS\s*\)\s*;/,
    );
  });
});

// E2E_RUN production hard-default — E2E_RUN=1 is a harness-only escape hatch
// that disables the auth / API / password-reset rate limiters (rateLimit.ts).
// A production process carrying it would run with brute-force protection
// silently off, so the server must refuse to boot. The real Playwright
// harness sets E2E_RUN=1 WITHOUT NODE_ENV=production (playwright.config.ts
// webServer env + the .env.example NODE_ENV=development default), so it is
// unaffected. Source-string assertion — same convention as the Phase 162
// ENCRYPTION_KEY block: guard present, before createApp()/createServer() (no
// request-serving window), logger.error + process.exit(1) (never logger.warn).
// Phase 31 (FLOW-02): the bind anchor is now `const server = createServer(app)`
// — the entrypoint creates the http.Server without binding.
describe("index.ts boot order — E2E_RUN production hard-default", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  // `if (env.NODE_ENV === "production" && process.env.E2E_RUN === "1")`
  const e2eRunGuardLine = lineNumberOfFirstMatch(
    lines,
    /^\s*if\b.*env\.NODE_ENV\s*===\s*["']production["'].*E2E_RUN/,
  );
  const createAppLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+app\s*=\s*createApp\s*\(\s*\)/,
  );
  // Phase 31 (FLOW-02, D-01): the server is created without binding —
  // `app.listen()` is gone. Anchor the createServer allocation.
  const listenLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+server\s*=\s*createServer\s*\(\s*app\s*\)/,
  );
  const portLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+PORT\s*=\s*env\.SERVER_PORT\s*;/,
  );

  test("E2E_RUN production hard-default guard is present in index.ts", () => {
    expect(e2eRunGuardLine).toBeGreaterThan(0);
  });

  test("guard fires BEFORE createApp() and createServer() (no request-serving window)", () => {
    expect(e2eRunGuardLine).toBeGreaterThan(0);
    expect(createAppLine).toBeGreaterThan(0);
    expect(listenLine).toBeGreaterThan(0);
    expect(e2eRunGuardLine).toBeLessThan(createAppLine);
    expect(e2eRunGuardLine).toBeLessThan(listenLine);
  });

  test("guard is the fail-loud pattern: logger.error + process.exit(1), never logger.warn", () => {
    // The block runs from the guard line to the PORT assignment right below it.
    const blockEnd = portLine > 0 ? portLine - 1 : createAppLine - 1;
    const block = lines.slice(e2eRunGuardLine - 1, blockEnd).join("\n");
    expect(block).toContain("logger.error");
    expect(block).toContain("process.exit(1)");
    expect(block).not.toContain("logger.warn");
  });

  test("message names E2E_RUN, production, the Playwright harness, and the rate limiters", () => {
    const blockEnd = portLine > 0 ? portLine - 1 : createAppLine - 1;
    const block = lines.slice(e2eRunGuardLine - 1, blockEnd).join("\n");
    expect(block).toMatch(/E2E_RUN/);
    expect(block).toMatch(/production/);
    expect(block).toMatch(/Playwright/i);
    expect(block).toMatch(/rate limit/i);
    expect(block).toMatch(/Unset E2E_RUN/);
  });

  test("guard reads E2E_RUN raw (documented raw-read key) and NODE_ENV via the validated env", () => {
    const guardLine = lines[e2eRunGuardLine - 1]!;
    expect(guardLine).toContain("process.env.E2E_RUN");
    expect(guardLine).toContain("env.NODE_ENV");
  });
});

// ─── Phase 18 HARDEN-01 (D-03): cost-enforcement posture announcement ──
//
// The seam announces its posture ONCE at boot, AFTER loadSaaSPlugin(app) so it
// sees the final billing-provider slot, and BEFORE mountCatchAlls(app). A
// reordering that reports the empty slot (and latches the one-shot flag) would
// hide a commercial degradation — this pin fails the build if that happens.
describe("index.ts boot order — cost-enforcement posture (HARDEN-01, D-03)", () => {
  // Phase 31 (FLOW-02): the post-SaaS announcement moved with the loader chain
  // into services/bootServer.ts; its import lives in bootDefaults.ts.
  const src = readBootServerSource();
  const lines = src.split(/\r?\n/);

  const saasLine = lineNumberOfFirstMatch(lines, /await\s+loadSaaSPlugin\s*\(\s*app\s*\)/);
  const announceLine = lineNumberOfFirstMatch(
    lines,
    /^\s*announceCostEnforcementPosture\s*\(\s*\)/,
  );
  const catchAllsLine = lineNumberOfFirstMatch(lines, /^\s*mountCatchAlls\s*\(\s*app\s*\)/);

  test("announceCostEnforcementPosture() is present as a boot step", () => {
    expect(announceLine).toBeGreaterThan(0);
  });

  test("appears AFTER loadSaaSPlugin(app)", () => {
    expect(saasLine).toBeGreaterThan(0);
    expect(announceLine).toBeGreaterThan(saasLine);
  });

  test("appears BEFORE mountCatchAlls(app)", () => {
    expect(catchAllsLine).toBeGreaterThan(0);
    expect(announceLine).toBeLessThan(catchAllsLine);
  });

  test("is imported from ./services/costEnforcementSeam (via the bootDefaults factory)", () => {
    expect(readBootDefaultsSource()).toMatch(
      /import\s*\{\s*announceCostEnforcementPosture\s*\}\s*from\s*["'](?:\.\/services\/|\.\/)costEnforcementSeam["']/,
    );
  });
});

// ─── Phase 263 (IMG-02/D-01, T-263-33): image-generation scheduler ──
//
// Without an awaited `initImageGenerationScheduler()` inside the production
// scheduler block, the image_generation queue is never created and enqueued
// requests are never processed. This pin fails the build on removal,
// reordering or a non-awaited import-site call.
describe("index.ts boot order — image-generation scheduler (Phase 263, D-01)", () => {
  const src = readIndexTsSource();
  const lines = src.split(/\r?\n/);

  const imageInitLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initImageGenerationScheduler\s*\(\s*\)/,
  );
  // Phase 31 (FLOW-02): startJobQueue moved to services/bootServer.ts.
  const bootLines = readBootServerSource().split(/\r?\n/);
  const jobQueueStartLine = lineNumberOfFirstMatch(
    bootLines,
    /await\s+startJobQueue\s*\(\s*\)/,
  );
  const listenLine = lineNumberOfFirstMatch(bootLines, /^\s*server\.listen\s*\(/);
  const dlpBackfillLine = lineNumberOfFirstMatch(
    lines,
    /await\s+initDlpBackfillScheduler\s*\(\s*\)/,
  );
  const schedulerBlockLine = lineNumberOfFirstMatch(
    lines,
    /if\s*\(\s*env\.NODE_ENV\s*===\s*["']production["']\s*\)/,
  );
  const blockEndLine = lineNumberOfFirstMatch(
    lines,
    /cleanupOrphanedRawFiles/,
  );
  // Phase 31 (FLOW-02, D-02): the scheduler block lives in startPostBindWork,
  // invoked from onListening.
  const postBindFnLine = lineNumberOfFirstMatch(
    lines,
    /^\s*const\s+startPostBindWork\s*=\s*async/,
  );

  test("initImageGenerationScheduler is awaited (async pg-boss registration)", () => {
    expect(imageInitLine).toBeGreaterThan(0);
  });

  test("sits inside the production scheduler block of startPostBindWork", () => {
    expect(schedulerBlockLine).toBeGreaterThan(0);
    expect(blockEndLine).toBeGreaterThan(0);
    expect(imageInitLine).toBeGreaterThan(schedulerBlockLine);
    expect(imageInitLine).toBeLessThan(blockEndLine);
    expect(postBindFnLine).toBeGreaterThan(0);
    expect(imageInitLine).toBeGreaterThan(postBindFnLine);
  });

  test("runs AFTER startJobQueue (pg-boss must be up first — startJobQueue is pre-bind)", () => {
    expect(jobQueueStartLine).toBeGreaterThan(0);
    expect(listenLine).toBeGreaterThan(0);
    expect(jobQueueStartLine).toBeLessThan(listenLine);
    expect(imageInitLine).toBeGreaterThan(0);
  });

  test("runs AFTER initDlpBackfillScheduler (plan insert position)", () => {
    expect(dlpBackfillLine).toBeGreaterThan(0);
    expect(imageInitLine).toBeGreaterThan(dlpBackfillLine);
  });

  test("is imported from ./services/images/imageJob", () => {
    expect(src).toMatch(
      /import\s*\{\s*initImageGenerationScheduler\s*\}\s*from\s*["']\.\/services\/images\/imageJob["']/,
    );
  });
});

// Phase 31 (FLOW-02, D-09): the source-level arm of the deferred-bind
// contract. `server.listen(...)` is the ONLY bind in the process and the LAST
// boot statement — it must follow `mountCatchAlls(app)`, whose catch-alls are
// the final mount. The scan reads CODE only (codeOnlyLines) so a docblock that
// names `server.listen` in prose cannot satisfy it, and a reordering that
// binds before the catch-alls turns this red.
describe("bootServer.ts deferred bind — server.listen after mountCatchAlls (FLOW-02, D-09)", () => {
  const lines = codeOnlyLines(readBootServerSource());

  const catchAllsLine = lineNumberOfFirstMatch(
    lines,
    /^\s*(?:deps\.)?mountCatchAlls\s*\(\s*app\s*\)/,
  );
  const listenLine = lineNumberOfFirstMatch(lines, /^\s*server\.listen\s*\(/);

  test("mountCatchAlls(app) is present in the boot chain", () => {
    expect(catchAllsLine).toBeGreaterThan(0);
  });

  test("server.listen( is present in the boot chain", () => {
    expect(listenLine).toBeGreaterThan(0);
  });

  test("server.listen is the LAST boot step — after mountCatchAlls(app)", () => {
    expect(catchAllsLine).toBeGreaterThan(0);
    expect(listenLine).toBeGreaterThan(catchAllsLine);
  });
});

// ts-jest is the rollback transformer — 'git revert <DEP-01 commit>' restores it (D-03).
const path = require("path");
const fs = require("fs");

// D-03 (widget twin precedent): redirect TMPDIR OFF the /tmp tmpfs (quota —
// os error 122 under turbo; e.g. check-build-freshness.test.ts fixtures).
// OUTSIDE the repo tree so fixture trees built in os.tmpdir() can never
// collide with repo-root marker walks (loadEnv.test.ts contract — see the
// shared jest.config twin for the full rationale).
const tmpDir = path.join(require("os").homedir(), ".jest-tmp");
fs.mkdirSync(tmpDir, { recursive: true });
process.env.TMPDIR = tmpDir;

module.exports = {
  displayName: "server",
  // Determinism cap (debug 2026-09-30, full-battery-triage-v028.md): the two
  // fs-swap/serialization fixture suites (managedLoader + pluginManager —
  // real-dir installs, .old-/.tmp swaps, same-slug install races) are
  // contention-sensitive: at the default maxWorkers (cpus-1 = 15 on the
  // 16-core dev box) they fail in-battery while passing isolated and at
  // maxWorkers 2/4 (52/52 suites triple-checked on both workers counts);
  // small CI runners (1–3 vcpu) were ALWAYS within the safe envelope — the
  // flake was local-parallelism-only. Pinning 4 removes the local flake
  // without measurably slowing the battery (~40s), and keeps CI semantics
  // unchanged. Raise only with a re-run of the full battery ≥3 times on a
  // many-core box.
  maxWorkers: 4,
  // quick 261015 (debug server-jest-env-failures): the DEFAULT 5000ms test
  // timeout flakes under machine load — orchestration suites (streaming/agent
  // loops) pass standalone in <0.5s but a loaded worker pushes past 5s; the
  // jest timeout KILL leaves the PENDING run alive, which then consumes the
  // NEXT test's mockResolvedValueOnce queue out-of-order (the "queue
  // exhausted" / "usage undefined" cascade documented in
  // .planning/debug/server-jest-env-failures.md). 15000ms = a 30× margin over
  // the standalone timing; DB integration suites keep their explicit
  // per-test timeouts where tighter caps matter.
  testTimeout: 15000,
  // verbose REQUIRED (quick 260831-sqr CI fix): the default (buffered)
  // reporter triggered a deterministic native abort on the full suite —
  // `CompileFunctionForCJSLoader` assert `args[0]->IsString()` inside
  // @jest/source-map's lazy require('convert-source-map') (SIGABRT, exit
  // 134 on CI + locally, all Node majors 20/24). The per-test streaming
  // reporter never hits it (verified 4/4 full runs + --runInBand). Do NOT
  // remove without re-checking `pnpm --filter server test`.
  verbose: true,
  testEnvironment: "node",
  roots: ["<rootDir>/src", "<rootDir>/scripts"],
  testMatch: ["**/__tests__/**/*.test.ts"],
  testPathIgnorePatterns: ["\\.integration\\.test\\.ts$"],
  // Per-package cache dir (CI fix 260831): turbo runs the 5 package test
  // tasks CONCURRENTLY, and a single shared ../../.jest-cache let parallel
  // jest-transform workers race on the same cache entries — torn .map files
  // crashed @jest/source-map parseMap with a Node 24 native abort (exit 134).
  // One subdirectory per package keeps the caches disjoint.
  cacheDirectory: path.resolve(__dirname, "../../.jest-cache/server"),
  setupFiles: ["<rootDir>/src/__tests__/helpers/setupEnv.ts"],
  moduleNameMapper: {
    "^@simmetric-chat/shared$": "<rootDir>/../shared/dist/index.js",
    "^uuid$": "<rootDir>/src/__mocks__/uuid.ts",
    "^jsdom$": "<rootDir>/src/__mocks__/jsdom.ts",
    "^@mozilla/readability$":
      "<rootDir>/src/__mocks__/@mozilla-readability.ts",
    "^turndown$": "<rootDir>/src/__mocks__/turndown.ts",
    "^archiver$": "<rootDir>/src/__mocks__/archiver.ts",
    "^pdfjs-dist": "<rootDir>/src/__mocks__/pdfjs-dist.ts",
    "^puppeteer$": "<rootDir>/src/__mocks__/puppeteer.ts",
    // Phase 164 (SCALE-04, RESEARCH Pitfall 3): pg-boss v12.28.0 is pure ESM
    // (`"type": "module"`). A static import in src/services/jobQueue.ts →
    // src/index.ts means every suite that transitively loads index.ts crashes
    // with `SyntaxError: Cannot use import statement outside a module`. Adding
    // pg-boss to transformIgnorePatterns would require also allowlisting its
    // transitive ESM deps (cron-parser, serialize-error, …) — fragile. A manual
    // mock is the established pattern (see __mocks__/puppeteer.ts for the same
    // ESM-in-CJS issue). The dedicated unit tests in jobQueue.test.ts use their
    // own jest.mock("pg-boss", …) factory for per-test start/stop control; this
    // manual mock only unblocks suites that load index.ts transitively.
    "^pg-boss$": "<rootDir>/src/__mocks__/pg-boss.ts",
    // Phase 235 (HARD-01 belt, same pg-boss precedent): pg's `require("pgpass")`
    // after the jest env teardown returns undefined → `pgPass is not a
    // function` → ERR_UNHANDLED_ERROR worker death on a passwordless retry
    // connection. The stub degrades any residual consult to a clean
    // no-password connection failure. PLAIN .js, NOT .ts: pg is NOT transformed
    // and calls `require('pgpass')` result DIRECTLY — the real pgpass package
    // exports the function itself via module.exports; a TS `export default`
    // ships an exports object and reproduces the very TypeError (live-proven).
    // See __mocks__/pgpass.js header for the full cause; the treated suites
    // never hit it — DATABASE_URL param + prisma mock.
    "^pgpass$": "<rootDir>/src/__mocks__/pgpass.js",
  },
  transform: {
    "^.+\\.(t|j)sx?$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", tsx: false },
          target: "es2022",
        },
        module: { type: "commonjs" },
      },
    ],
  },
  transformIgnorePatterns: [
    // Scoped exception (Jest bug #16266): @swc/jest transforms the transitive
    // ESM-only `jose`/`oauth4webapi`/`openid-client` packages pulled in by
    // `passport-saml`/`openid-client`. NOT a global `transformIgnorePatterns: []`
    // un-mock — only these named packages bypass the ignore. Per D-03.
    "node_modules/(?!(pdfjs-dist|@napi-rs/canvas|jose|oauth4webapi|openid-client)/)",
  ],
};
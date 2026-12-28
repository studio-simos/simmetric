# TypeScript 7.1.2 compatibility spike — TECH-02 evidence matrix

Dated: 2026-12-28

This is the dated evidence record for the TypeScript 7.1.2 compatibility spike
(TECH-01, TECH-02, D-04, D-05, D-06, D-07). A disposable sibling worktree
(`../simmetric-chat-ts7-spike`, detached at main HEAD
`7b148d0ec4965bfc6c921b8bcb0fdc31873859a3`, 2026-12-28) was created from the
tree after Plans 287-01 to 287-03 and Phase 287.1, where `ts-jest` is gone and
the lint toolchain is oxlint 1.99.0. Only the `typescript` pins were changed in
that worktree: the `pnpm-workspace.yaml` catalog entry (`typescript: 7.1.2`,
consumed as `catalog:` by root, shared, server, collector and widget) and the
frontend devDependency literal (`~6.0.3` -> `7.1.2`). No tsconfig file or
`.oxlintrc.json` was edited, no pnpm override was added, and no `--force` or
`--legacy-peer-deps` flag was passed. The worktree ran on Node v26.13.1 and
pnpm 12.30.1; after evidence capture it was removed and the main tree pins
(`pnpm-workspace.yaml` catalog `typescript: ^6.0.3`, frontend `~6.0.3`) and
`pnpm-lock.yaml` were confirmed unchanged.

`pnpm install` in the worktree resolved `typescript@7.1.2` and exited 0 (4.5s,
1562 packages, 99% reused; it warned about 3 pre-existing peer issues —
graphology-types, openapi-types and ws — and listed no TypeScript peer issue).
Every matrix row below comes from an executed command in that worktree; the
command, its exit code and the observed output are recorded verbatim.

## Toolchain matrix

| Tool | Version | TypeScript peer | Command | Result | Evidence excerpt |
|------|---------|-----------------|---------|--------|------------------|
| oxlint | 1.99.0 | none (`oxlint-tsgolint` and `vite-plus` are optional peers, both absent) | `pnpm lint` | PASS | exit 0; `Tasks: 7 successful, 7 total`; 0 errors across the five packages (documented warnings only: frontend 102, collector 246, shared 189, widget 79, server 2273) |
| knip | 6.56.2 | none | `pnpm knip` | PASS | exit 0; no unused files, exports or dependencies reported |
| vite | 8.4.4 (frontend and widget) | none | `pnpm build` and `pnpm --filter @simmetric-chat/widget build:widget` | PASS | exit 0 for both; frontend `vite build` built in 570ms; widget `vite v8.4.4` built `dist-widget/app.js` in 483ms |
| vitest | 5.1.2 (declared `^5.1.1`) | none | `pnpm --filter @simmetric-chat/frontend test` | PASS | exit 0; `Test Files 353 passed (353)`; `Tests 3986 passed \| 3 skipped (3989)` |
| Prisma CLI | 7.10.1 | `>=5.4.0` (optional) | `pnpm db:generate` and `pnpm --filter server db:generate` | PASS | exit 0; `Generated Prisma Client (v7.10.1)`; `Tasks: 1 successful, 1 total` |
| @prisma/client | 7.10.1 | `>=5.4.0` (optional) | `pnpm db:generate` | PASS | exit 0; client generated for `@prisma/client@7.10.1` |
| Jest + @swc/jest | 30.5.2 + 0.2.39 | none (`@swc/jest` peers only `@swc/core: *`) | `pnpm test` | FAIL | exit 1; 1 shared suite failed (`loadEnv.test.ts`) and 1 widget suite failed (`widgetImageExclusion.test.ts`) on the removed TypeScript compiler API; server 530 suites / 8956 tests and collector 25 suites / 285 tests PASS |
| tsx | 4.23.16 | none | `pnpm --filter server exec tsx -e 'const n: number = 1; console.log(n)'` | PASS | exit 0; printed `1` |
| turbo | 2.11.17 | none | `pnpm typecheck` and `pnpm build` | PASS | exit 0; `Tasks: 7 successful, 7 total` (typecheck, 11.685s) and `Tasks: 8 successful, 8 total` (build, 24.999s) |
| tsc (TypeScript build) | 7.1.2 (`pnpm exec tsc --version` -> `Version 7.1.2`) | n/a | `pnpm typecheck`, `pnpm --filter @simmetric-chat/shared build`, `pnpm build` | PASS | exit 0 for all three; all five packages typecheck and emit cleanly |
| pnpm peers check | pnpm 12.30.1 | none reported for typescript | `pnpm peers check` | FAIL | exit 1; pre-existing issues only (`ws`, `graphology-types`, `openapi-types`); output is identical to the main-tree TypeScript 6.0.3 baseline |

## Failing evidence

### `pnpm peers check` (exit 1, identical to the TypeScript 6.0.3 baseline)

`pnpm peers check` in the worktree printed the same output as the main tree on
TypeScript 6.0.3 (diff after normalizing workspace paths is empty; both exit 1).
No TypeScript peer issue is reported. The failing block:

```text
Issues with peer dependencies found

packages/collector
  ✕ unmet peer ws
    Installed: 8.23.1
    Wanted:
      5.2.8:
        isomorphic-ws@4.0.1

packages/server
  ✕ missing peer graphology-types
    Wanted:
      >=0.19.0:
        graphology-communities-louvain@2.0.2
      >=0.20.0:
        graphology-indices@0.17.1
      >=0.23.0:
        graphology-utils@2.5.2
      >=0.24.0:
        graphology@0.26.0

  ✕ missing peer openapi-types
    Wanted:
      >=7:
        @apidevtools/swagger-parser@12.1.0
```

The remaining output lines are `WARN` lines for already-resolved undeclared
peers (react, react-dom, @types/react, @types/node, @opentelemetry/api,
@babel/core, playwright-core, @emnapi/core, @emnapi/runtime, react-is); there
is no `unmet peer typescript` or TypeScript-related line.

### `pnpm test` (exit 1)

`pnpm test` failed in the shared Jest project. Under TypeScript 7.1.2
`require("typescript")` exposes only `{ version, versionMajorMinor }`, so the
`loadEnv.test.ts` browser-barrel guard fails at `ts.ScriptTarget.Latest`:

```text
@simmetric-chat/shared:test: FAIL shared src/__tests__/loadEnv.test.ts
@simmetric-chat/shared:test:   ● browser-barrel guard (research Pattern 3 / Pitfall 2) › frontend sources never value-import or value-re-export the shared barrel
@simmetric-chat/shared:test:
@simmetric-chat/shared:test:     TypeError: Cannot read properties of undefined (reading 'Latest')
@simmetric-chat/shared:test:
@simmetric-chat/shared:test:       343 |     file,
@simmetric-chat/shared:test:       344 |     source,
@simmetric-chat/shared:test:     > 345 |     ts.ScriptTarget.Latest,
@simmetric-chat/shared:test:           |                     ^
@simmetric-chat/shared:test:       346 |     true,
@simmetric-chat/shared:test:       347 |     ts.ScriptKind.TSX,
@simmetric-chat/shared:test:       348 |   );
@simmetric-chat/shared:test:
@simmetric-chat/shared:test:       at Latest (src/__tests__/loadEnv.test.ts:345:21)
@simmetric-chat/shared:test:       at Object.barrelValueOffenders (src/__tests__/loadEnv.test.ts:437:25)
@simmetric-chat/shared:test: Test Suites: 1 failed, 42 passed, 43 total
@simmetric-chat/shared:test: Tests:       1 failed, 1238 passed, 1239 total
```

Turbo stopped the remaining test tasks after that failure (`Tasks: 2 successful,
8 total`, `Failed: @simmetric-chat/shared#test`). Re-running the other packages
individually in the same worktree:

- `pnpm --filter @simmetric-chat/widget test` — exit 1: `widgetImageExclusion.test.ts` fails at `ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, src)` with the same `TypeError: Cannot read properties of undefined (reading 'Latest')`; `Test Suites: 1 failed, 34 passed, 35 total`, `Tests: 538 passed, 538 total`.
- `pnpm --filter @simmetric-chat/server test` — exit 0: `Test Suites: 530 passed, 530 total`, `Tests: 4 skipped, 8956 passed, 8960 total`.
- `pnpm --filter @simmetric-chat/collector test` — exit 0: `Test Suites: 25 passed, 25 total`, `Tests: 285 passed, 285 total`.
- `pnpm --filter @simmetric-chat/frontend test` — exit 0: `Test Files 353 passed (353)`, `Tests 3986 passed | 3 skipped (3989)`.

### `pnpm lint` (exit 0)

Lint is green under TypeScript 7.1.2; the summary line is:

```text
@simmetric-chat/frontend:lint: Found 102 warnings and 0 errors.
 Tasks:    7 successful, 7 total
```

## Verdict

Verdict: DEFERRED — under TypeScript 7.1.2 `pnpm test` exits 1 because the `@simmetric-chat/shared` and `@simmetric-chat/widget` Jest suites import the removed TypeScript compiler API (`ts.ScriptTarget.Latest`), and `pnpm peers check` also exits 1 with pre-existing baseline peer issues, so per D-07 TypeScript stays at 6.0.3 with a dated deferral.

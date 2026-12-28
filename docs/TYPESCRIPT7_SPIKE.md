# TypeScript 7.1.2 compatibility spike — TECH-02 evidence matrix

Dated: 2026-12-28

This is the dated evidence record for the TypeScript 7.1.2 compatibility spike
(TECH-01, TECH-02, D-04, D-05, D-06, D-07). This post-porting re-run re-measured
the toolchain after `packages/shared/src/__tests__/loadEnv.test.ts` and
`packages/widget/src/__tests__/widgetImageExclusion.test.ts` were ported off the
classic TypeScript compiler JS API. A disposable sibling worktree
(`../simmetric-chat-ts7-spike`, detached at main HEAD
`59cf588afdb873ba44bb3a70def2c1664c1389aa`, 2026-12-28) was created from the
tree that includes the ported suites. Only the `typescript` pins were changed in
that worktree: the `pnpm-workspace.yaml` catalog entry (`typescript: 7.1.2`,
consumed as `catalog:` by root, shared, server, collector and widget) and the
frontend devDependency literal (`~6.0.3` -> `7.1.2`). No tsconfig file or
`.oxlintrc.json` was edited, no pnpm override was added, and no `--force` or
`--legacy-peer-deps` flag was passed. The worktree ran on Node v26.13.1 and
pnpm 12.30.1; after evidence capture it was removed and the main tree pins
(`pnpm-workspace.yaml` catalog `typescript: ^6.0.3`, frontend `~6.0.3`) and
`pnpm-lock.yaml` were confirmed unchanged.

`pnpm install` in the worktree resolved `typescript@7.1.2` and exited 0 (1.9s,
1562 packages, 99% reused; it warned about 3 pre-existing peer issues —
graphology-types, openapi-types and ws — and listed no TypeScript peer issue).
Every matrix row below comes from an executed command in that worktree; the
command, its exit code and the observed output are recorded verbatim.

## Toolchain matrix

| Tool | Version | TypeScript peer | Command | Result | Evidence excerpt |
|------|---------|-----------------|---------|--------|------------------|
| oxlint | 1.99.0 | none (`oxlint-tsgolint` and `vite-plus` are optional peers, both absent) | `pnpm lint` | PASS | exit 0; `Tasks: 7 successful, 7 total`; 0 errors across the five packages (documented warnings only: frontend 102, collector 246, shared 189, widget 79, server 2273) |
| knip | 6.56.2 | none | `pnpm knip` | PASS | exit 0; no unused files, exports or dependencies reported |
| vite | 8.4.4 (frontend and widget) | none | `pnpm build` and `pnpm --filter @simmetric-chat/widget build:widget` | PASS | exit 0 for both; frontend `vite build` `✓ built in 11.71s`; widget `✓ built in 467ms`, `dist-widget/app.js 1,187.02 kB` |
| vitest | 5.1.2 (declared `^5.1.1`) | none | `pnpm test` (`@simmetric-chat/frontend` task) | PASS | exit 0; `Test Files 353 passed (353)`; `Tests 3986 passed \| 3 skipped (3989)` |
| Prisma CLI | 7.10.1 | `>=5.4.0` (optional) | `pnpm db:generate` and `pnpm --filter server db:generate` | PASS | exit 0; `Generated Prisma Client (v7.10.1)`; `Tasks: 1 successful, 1 total` |
| @prisma/client | 7.10.1 | `>=5.4.0` (optional) | `pnpm db:generate` | PASS | exit 0; client generated for `@prisma/client@7.10.1` |
| Jest + @swc/jest | 30.5.2 + 0.2.39 | none (`@swc/jest` peers only `@swc/core: *`) | `pnpm test` | PASS | exit 0; `Tasks: 9 successful, 9 total`; shared 43 suites / 1239 tests, widget 35 suites / 555 tests, collector 25 suites / 285 tests, server 530 suites / 8956 passed (4 skipped); both ported suites pass |
| tsx | 4.23.16 | none | `pnpm --filter server exec tsx -e 'const n: number = 1; console.log(n)'` | PASS | exit 0; printed `1` |
| turbo | 2.11.17 | none | `pnpm typecheck` and `pnpm build` | PASS | exit 0; `Tasks: 7 successful, 7 total` (typecheck, 2.533s) and `Tasks: 8 successful, 8 total` (build, 23.339s) |
| tsc (TypeScript build) | 7.1.2 (`pnpm exec tsc --version` -> `Version 7.1.2`) | n/a | `pnpm typecheck`, `pnpm --filter @simmetric-chat/shared build`, `pnpm build` | PASS | exit 0 for all three; all five packages typecheck and emit cleanly |
| pnpm peers check | pnpm 12.30.1 | none reported for typescript | `pnpm peers check` | FAIL | exit 1; pre-existing issues only (`ws`, `graphology-types`, `openapi-types`); output is identical to the main-tree TypeScript 6.0.3 baseline (diff after normalizing workspace paths is empty) |

## Failing evidence

### Ported suites under TypeScript 7.1.2

The two suites that blocked the previous spike now pass under TypeScript 7.1.2,
because they read comment-stripped source text instead of the removed compiler
API. Full `pnpm test` output extracts:

```text
@simmetric-chat/shared:test: PASS shared src/__tests__/loadEnv.test.ts
@simmetric-chat/widget:test: PASS widget src/__tests__/widgetImageExclusion.test.ts
@simmetric-chat/shared:test: Test Suites: 43 passed, 43 total
@simmetric-chat/shared:test: Tests:       1239 passed, 1239 total
@simmetric-chat/widget:test: Test Suites: 35 passed, 35 total
@simmetric-chat/widget:test: Tests:       555 passed, 555 total
```

Focused runs in the same worktree:

```text
Test Suites: 1 passed, 1 total
Tests:       21 passed, 21 total

Test Suites: 1 passed, 1 total
Tests:       17 passed, 17 total
```

`pnpm test` exited 0 (`Tasks: 9 successful, 9 total`): shared 43 suites /
1239 tests, widget 35 suites / 555 tests, collector 25 suites / 285 tests,
server 530 suites / 8956 passed (4 skipped), frontend vitest 353 files /
3986 passed (3 skipped).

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

### `pnpm lint` (exit 0)

Lint is green under TypeScript 7.1.2; the summary lines are:

```text
@simmetric-chat/shared:lint: Found 189 warnings and 0 errors.
@simmetric-chat/collector:lint: Found 246 warnings and 0 errors.
@simmetric-chat/server:lint: Found 2273 warnings and 0 errors.
@simmetric-chat/widget:lint: Found 79 warnings and 0 errors.
@simmetric-chat/frontend:lint: Found 102 warnings and 0 errors.
 Tasks:    7 successful, 7 total
```

## Verdict

Verdict: DEFERRED — under TypeScript 7.1.2 every code gate now exits 0 (`pnpm test` passes including both ported suites, plus lint, typecheck, build, knip, db:generate and tsx), but `pnpm peers check` still exits 1 with the pre-existing TypeScript-unrelated issues (ws, graphology-types, openapi-types) identical to the TypeScript 6.0.3 baseline, so per D-07 the all-gates-green rule is not satisfied and TypeScript stays at 6.0.3 with a dated deferral.

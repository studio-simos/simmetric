# TypeScript 7.1.2 compatibility spike — TECH-02 evidence matrix

Dated: 2026-12-28

This is the dated evidence record for the TypeScript 7.1.2 compatibility spike
(TECH-01, TECH-02, D-04, D-05, D-06, D-07). This is the post-porting re-run:
it re-measured the toolchain after the two Jest suites were ported off the
classic TypeScript compiler JS API (`packages/shared/src/__tests__/loadEnv.test.ts`
and `packages/widget/src/__tests__/widgetImageExclusion.test.ts`) and after
`pnpm peers check` was made green. `packages/frontend/scripts/i18n-check.mjs`
(the `pnpm i18n:check` gate in `pnpm check:push` and CI) was ported off the same
removed API when re-verification caught it after the bump; the main-tree
post-bump section below records its green runs (the `ws` override scoped to `:prod`,
`graphology-types` and `openapi-types` declared as server devDependencies). A
disposable sibling worktree (`../simmetric-chat-ts7-spike`, detached at main
HEAD `f6de54e22dc6ee766622795705f48fdcd3abc508`, 2026-12-28) was created from
the tree that includes the ported suites and the peer fixes. Only the
`typescript` pins were changed in that worktree: the `pnpm-workspace.yaml`
catalog entry (`typescript: 7.1.2`, consumed as `catalog:` by root, shared,
server, collector and widget) and the frontend devDependency literal
(`~6.0.3` -> `7.1.2`). No tsconfig file or `.oxlintrc.json` was edited, no pnpm
override was added, and no `--force` or `--legacy-peer-deps` flag was passed.
The worktree ran on Node v26.13.1 and pnpm 12.30.1; after evidence capture it
was removed and the main tree pins were bumped per D-07 (catalog `7.1.2`,
frontend literal `7.1.2`, `pnpm-lock.yaml`, `THIRD_PARTY_NOTICES.md` and
`docs/LICENSE_AUDIT.md` regenerated).

`pnpm install` in the worktree resolved `typescript@7.1.2` and exited 0 (1.6s,
99% reused). Every matrix row below comes from an executed command in that
worktree; the command, its exit code and the observed output are recorded
verbatim.

## Toolchain matrix

| Tool | Version | TypeScript peer | Command | Result | Evidence excerpt |
|------|---------|-----------------|---------|--------|------------------|
| oxlint | 1.99.0 | none (`oxlint-tsgolint` and `vite-plus` are optional peers, both absent) | `pnpm lint` | PASS | exit 0; `Tasks: 7 successful, 7 total`; 0 errors across the five packages (documented warnings only: frontend 102, collector 246, shared 189, widget 79, server 2273) |
| knip | 6.56.2 | none | `pnpm knip` | PASS | exit 0; no unused files, exports or dependencies reported |
| vite | 8.4.4 (frontend and widget) | none | `pnpm build` and `pnpm --filter @simmetric-chat/widget build:widget` | PASS | exit 0 for both; frontend `vite build` `✓ built in 11.60s`; widget `✓ built in 464ms`, `dist-widget/app.js 1,187.02 kB` |
| vitest | 5.1.2 (declared `^5.1.1`) | none | `pnpm test` (`@simmetric-chat/frontend` task) | PASS | exit 0; `Test Files 353 passed (353)`; `Tests 3986 passed \| 3 skipped (3989)` |
| Prisma CLI | 7.10.1 | `>=5.4.0` (optional) | `pnpm db:generate` and `pnpm --filter server db:generate` | PASS | exit 0; `Generated Prisma Client (v7.10.1)`; `Tasks: 1 successful, 1 total` |
| @prisma/client | 7.10.1 | `>=5.4.0` (optional) | `pnpm db:generate` | PASS | exit 0; client generated for `@prisma/client@7.10.1` |
| Jest + @swc/jest | 30.5.2 + 0.2.39 | none (`@swc/jest` peers only `@swc/core: *`) | `pnpm test` | PASS | exit 0; `Tasks: 9 successful, 9 total`; shared 43 suites / 1239 tests, widget 35 suites / 555 tests, collector 25 suites / 285 tests, server 530 suites / 8956 passed (4 skipped); both ported suites pass |
| tsx | 4.23.16 | none | `pnpm --filter server exec tsx -e 'const n: number = 1; console.log(n)'` | PASS | exit 0; printed `1` |
| turbo | 2.11.17 | none | `pnpm typecheck` and `pnpm build` | PASS | exit 0; `Tasks: 7 successful, 7 total` (typecheck, 2.247s) and `Tasks: 8 successful, 8 total` (build, 23.43s) |
| tsc (TypeScript build) | 7.1.2 (`pnpm exec tsc --version` -> `Version 7.1.2`) | n/a | `pnpm typecheck`, `pnpm --filter @simmetric-chat/shared build`, `pnpm build` | PASS | exit 0 for all three; all five packages typecheck and emit cleanly |
| pnpm peers check | pnpm 12.30.1 | none reported for typescript | `pnpm peers check` | PASS | exit 0; `Peer dependencies are satisfied. Declaration warnings follow.` (49 `WARN` lines for already-resolved undeclared peers); no unmet or missing peer |
| i18n-check (frontend script) | node v26.13.1, `packages/frontend/scripts/i18n-check.mjs` (file-local source-text scanner, no TypeScript compiler API) | none | `pnpm i18n:check` | PASS | exit 0; `SELF_TEST_OK (6/6 arms behaved as expected)`; `i18n:check OK (3386 base keys × 8 locales, 46 plural families, 3516 literal, 86 template, 89 dynamic, 0 missing)`; widget gate `pnpm --filter @simmetric-chat/widget i18n:check` exit 0 |

## Failing evidence

None — every gate in the matrix exits 0 under TypeScript 7.1.2.

The first post-porting re-run recorded only the worktree matrix and omitted
`pnpm i18n:check`; a re-verification then caught that `packages/frontend/scripts/i18n-check.mjs`
still imported the removed classic TypeScript compiler API (`ts.createSourceFile`,
`ts.isCallExpression`, `ts.forEachChild`) and crashed under 7.1.2. The script now
classifies `t()` / `i18n.t()` calls with a file-local comment/string/template/
regex-aware source-text scanner (including calls inside `${…}` template
expressions), and `pnpm i18n:check` plus the full `pnpm check:push` exit 0.

Operational notes, recorded verbatim:

- The first full `pnpm test` run in the worktree hit a transient Jest timeout
  (`Exceeded timeout of 5000 ms`) in `rateLimit.redis.test.ts` under parallel
  load. The suite passed standalone (`19 passed, 19 total`, 0.717s) and a
  second full `pnpm test` run exited 0 with `Tasks: 9 successful, 9 total`.
- The ported suites pass under TypeScript 7.1.2 (they read comment-stripped
  source text instead of the removed compiler API):

```text
@simmetric-chat/shared:test: Test Suites: 43 passed, 43 total
@simmetric-chat/shared:test: Tests:       1239 passed, 1239 total
@simmetric-chat/widget:test: Test Suites: 35 passed, 35 total
@simmetric-chat/widget:test: Tests:       555 passed, 555 total
```

### `pnpm lint` (exit 0)

```text
@simmetric-chat/shared:lint: Found 189 warnings and 0 errors.
@simmetric-chat/collector:lint: Found 246 warnings and 0 errors.
@simmetric-chat/server:lint: Found 2273 warnings and 0 errors.
@simmetric-chat/widget:lint: Found 79 warnings and 0 errors.
@simmetric-chat/frontend:lint: Found 102 warnings and 0 errors.
 Tasks:    7 successful, 7 total
```

## Main-tree post-bump verification

After the worktree evidence above, the D-07 GO bump landed in the main tree:
`typescript` is `7.1.2` in the `pnpm-workspace.yaml` catalog and in the
`packages/frontend/package.json` literal, `pnpm-lock.yaml`,
`THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md` were regenerated, and the
doc pin claims were updated (`docs/DEVELOPMENT.md`, `docs/DEPENDENCIES.md`,
`docs/OXLINT_MIGRATION.md`, `packages/server/README.md`,
`packages/frontend/AGENTS.md`, `scripts/oxlint-migration.test.cjs`). The gates
re-run on the bumped main tree (commit `25e367e64`, 2026-12-28):

| Check | Command | Result | Evidence excerpt |
|-------|---------|--------|------------------|
| Typescript version | `pnpm exec tsc --version` | PASS | `Version 7.1.2`; catalog `typescript: 7.1.2`, frontend literal `"typescript": "7.1.2"` |
| Frozen install | `pnpm install --frozen-lockfile` | PASS | exit 0 |
| Prisma client | `pnpm db:generate` | PASS | exit 0; `Tasks: 1 successful, 1 total` (client regenerated before typecheck) |
| Typecheck | `pnpm typecheck` | PASS | exit 0; `Tasks: 7 successful, 7 total` |
| Lint | `pnpm lint` | PASS | exit 0; `Tasks: 7 successful, 7 total` |
| Dead code | `pnpm knip` | PASS | exit 0 |
| Peers | `pnpm peers check` | PASS | exit 0 |
| Tests | `pnpm test` | PASS | exit 0; `Tasks: 9 successful, 9 total`; shared 43 suites / 1239 tests, widget 35 / 555, collector 25 / 285, frontend Vitest 353 files / 3986 passed (3 skipped), server 530 suites / 8957 passed (3 skipped) |
| Build | `pnpm build` and `pnpm --filter @simmetric-chat/widget build:widget` | PASS | exit 0; `Tasks: 8 successful, 8 total`; widget `✓ built in 510ms` |
| Doc gates | `pnpm check:docs`, `pnpm changelog:check`, `node scripts/generate-notices.cjs --check` | PASS | exit 0; 24 `[Unreleased]` entries; notices up to date (967 packages) |
| Spike self-test | `node scripts/typescript7-spike.test.cjs` | PASS | `11 passed, 0 failed` (GO verdict matches main-tree pins) |
| Lint migration self-test | `node scripts/oxlint-migration.test.cjs` | PASS | `9 passed, 0 failed` (frontend literal `7.1.2`, 175-entry catalog) |
| i18n gate | `pnpm i18n:check` and `pnpm --filter @simmetric-chat/widget i18n:check` | PASS | exit 0; frontend `i18n:check OK (3386 base keys × 8 locales, 46 plural families, 3516 literal, 86 template, 89 dynamic, 0 missing)` with `SELF_TEST_OK (6/6 arms)` |
| Full push gate | `pnpm check:push` | PASS | exit 0 (hygiene, docs, scripts, db:generate, shared build, typecheck, lint, knip, changelog:check, i18n:check, deps:check, license checks, secret audit 7623 files / 0 hits) |

The peer fixes that cleared the last D-07 gate are part of the tree the spike
ran on: the `ws@>=5.0.0 <5.2.8` override is scoped to `:prod` (so the
`isomorphic-ws@4.0.1` peer range stays `*`), and `graphology-types ^0.24.8`
plus `openapi-types ^13.1.1` are declared as server devDependencies through
the catalog.

## Verdict

Verdict: GO — under TypeScript 7.1.2 every gate exits 0 including `pnpm peers check`, so per D-07 TypeScript 7.1.2 lands in the main tree (catalog and frontend literal pins at 7.1.2, lockfile and license notices regenerated).

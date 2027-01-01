# oxlint migration — LINT-01/LINT-02/LINT-03/CAT-01 evidence matrix

Dated: 2026-12-28

This is the dated evidence record for replacing the ESLint toolchain with
`oxlint` and for centralizing dependency ranges in the pnpm default catalog.
Every cell comes from an executed run on the current tree, not from a design
document.

## Tech-adoption gate

| Item | Evidence |
|------|----------|
| Owner confirmation | 2026-12-28 (D-02) |
| License | MIT for `oxlint` and its platform bindings (`@oxlint/binding-*`) |
| Releases | `1.99.0` (2026-12-21) and `1.100.0` (2026-12-28); `1.100.0` is inside the 24-hour release-age window, so the migration pins `1.99.0` exact |
| Vulnerabilities | No OSV CVE recorded for `oxlint` or its bindings at selection time |
| Node engines | `^20.19 \|\| >=22.12` (the workspace requires Node >= 26) |
| Scope | Exact pin `oxlint` `1.99.0`; no `oxlint-tsgolint` (the config is syntax-only, no type-aware rules); no postinstall/lifecycle scripts in `oxlint` or the bindings |

## Rule parity

The active rule set was extracted with ESLint 10's API
(`calculateConfigForFile`) across the eight file scopes (`root-src`,
`root-test`, `root-tsx`, `fe-src`, `fe-test`, `fe-config`, `fe-script`,
`fe-sw`): **92 distinct active ESLint rules**. **90 map 1:1** to native oxlint
rules; the remaining 2 are not implemented in oxlint 1.99.0 and are recorded
below with their disposition.

| ESLint source / scope | Mapping in `.oxlintrc.json` |
|-----------------------|-----------------------------|
| `@eslint/js` recommended (global, `error`) | Same core rule names at top level (e.g. `no-debugger`, `no-empty`, `no-unsafe-optional-chaining`, `no-unused-private-class-members`, `preserve-caught-error`, `no-constant-binary-expression`, `no-unassigned-vars`, ...). `no-undef` and `no-useless-assignment` are enabled explicitly (oxlint Nursery rules) and stay `off` for TypeScript files and `packages/*/src` through the overrides below. |
| `@typescript-eslint` recommended (global, `error`) | `no-array-constructor` and `no-unused-expressions` keep their core names; the remaining rules map under `typescript/*` (`ban-ts-comment`, `no-duplicate-enum-values`, `no-empty-object-type`, `no-explicit-any`, `no-extra-non-null-assertion`, `no-misused-new`, `no-namespace`, `no-non-null-asserted-optional-chain`, `no-require-imports`, `no-this-alias`, `no-unnecessary-type-constraint`, `no-unsafe-declaration-merging`, `no-unsafe-function-type`, `no-wrapper-object-types`, `prefer-as-const`, `prefer-namespace-keyword`, `triple-slash-reference`). |
| `@typescript-eslint` `eslint-recommended` (TS files) | `overrides` for `**/*.ts`, `**/*.tsx`, `**/*.mts`, `**/*.cts` disables the same 17 core rules (`constructor-super`, `getter-return`, `no-class-assign`, `no-const-assign`, `no-dupe-class-members`, `no-dupe-keys`, `no-func-assign`, `no-import-assign`, `no-new-native-nonconstructor`, `no-obj-calls`, `no-redeclare`, `no-setter-return`, `no-this-before-super`, `no-undef`, `no-unreachable`, `no-unsafe-negation`, `no-with`) and enables `no-var`, `prefer-const`, `prefer-rest-params`, `prefer-spread`. |
| `react-hooks` | `react/rules-of-hooks` (`error`) and `react/exhaustive-deps` (`warn`). |
| React Compiler (`react-compiler/react-compiler`) | 12 native `react/*` rules: 8 at `error` and 4 deferred at `off` (next section); all 12 `off` in the test overrides. |
| Root source override (`packages/*/src/**/*.{ts,tsx}`) | `no-useless-assignment` `off`, `no-empty` `error` with `allowEmptyCatch: true`, `no-control-regex` `off`, `no-async-promise-executor` `warn`, `no-unused-vars` `warn` with `argsIgnorePattern: ^_` and `varsIgnorePattern: ^_`, `typescript/no-explicit-any` `warn`, `typescript/no-require-imports` `off`, `typescript/no-namespace` `off`, `typescript/no-unsafe-function-type` `warn`. |
| Test override (`packages/*/src/**/__tests__/**/*.{ts,tsx}`) | `typescript/ban-ts-comment` `off` and all 12 `react/*` rules `off`. |
| Frontend overrides (`packages/frontend`) | `env` for `src/**/*.{ts,tsx}` (`es2022` + `browser`), `**/*.{js,mjs,cjs}` (`node`) and `public/**/*.js` (`serviceworker`); `no-restricted-imports` banning `server-only` in `src`; `react/only-export-components` `warn` with `allowConstantExport: true`; test override (`**/*.test.{ts,tsx}`, `src/test/**/*`) turning off `typescript/ban-ts-comment`, `react/only-export-components` and all 12 `react/*` rules. |
| Frontend ignores (`dist/**`, `.output/**`, `.vinxi/**`, `.tanstack/**`, `.nitro/**`, `.wrangler/**`, `node_modules/**`, `src/routeTree.gen.ts`, `**/*.d.ts`) | Folded into the root `ignorePatterns` alongside the root ignores (`**/dist/**`, `**/node_modules/**`, `**/.prisma/**`, `**/src/generated/**`, `**/__mocks__/**`, `**/*.d.ts`, `**/*.cjs`). The root `**/*.cjs` ignore is negated for `packages/frontend/**/*.cjs` before the directory ignores, so frontend `.cjs` scripts are linted under the Node `env` override as they were by the retired frontend ESLint config, while `dist/**`/`node_modules/**` stay ignored. |
| **`no-octal`, `no-dupe-args`** | **Not implemented in oxlint 1.99.0.** Both are ES5 legacy constructs that are syntax errors in strict-mode ES modules and TypeScript; the ESLint baseline reported zero findings for both, so no bridge is added (D-05). |

The config is strict JSON without comments (knip 6.56.2 loads `.json` with a
strict parser); the rule-debt rationale lives in this document.

## React Compiler rules

ESLint enabled the single `react-compiler/react-compiler` rule from the pinned
RC plugin. Oxlint ports React Compiler as 12 native `react/*` rules. Per the
2026-12-28 D-04 amendment, the 8 rules that produce zero net-new diagnostics
are enabled at `error`, and the 4 rules that would fire 22 net-new diagnostics
on current application code are deferred at `off` — no application code is
changed in this phase.

**Enabled at `error` (8):** `react/error-boundaries`, `react/globals`,
`react/incompatible-library`, `react/preserve-manual-memoization`,
`react/purity`, `react/set-state-in-render`, `react/use-memo`,
`react/unsupported-syntax`.

**Deferred at `off` (4), dated 2026-12-28:**

| Rule | Net-new diagnostics | Sites |
|------|---------------------|-------|
| `react/set-state-in-effect` | 18 | frontend application code (e.g. `model-picker-page.tsx`, `composer.tsx`, `chat-view.tsx`) |
| `react/static-components` | 1 | `plugin-frontend-entry.tsx` |
| `react/refs` | 1 | `use-chat-messages.ts` |
| `react/immutability` | 2 | `packages/widget/src/widget/components/ChatPanel.tsx` |

All 12 rules are `off` in the test overrides, matching the previous
`react-compiler/react-compiler` test override.

## Commands and results

| Run | Command | Errors | Warnings |
|-----|---------|--------|----------|
| ESLint baseline (before removal) | `pnpm lint` (ESLint 10.17.0) | 0 | 2950 |
| oxlint on the same tree | `pnpm lint` (oxlint 1.99.0) | 0 | ~2889 |

Reconciliation of the 61-warning delta: 32 ESLint "unused eslint-disable
directive" warnings + 29 `no-unused-vars` warnings that
`@typescript-eslint/no-unused-vars` emits for values only used as types
(oxlint's `no-unused-vars` does not). All other per-rule warning counts match
(`typescript/no-explicit-any` 2405, `react/exhaustive-deps` 4,
`react/only-export-components` 65).

File coverage at migration time (`eslint . --format json` vs `oxlint
--debug=files`) was identical: shared 118, server 955, collector 49, widget 83,
frontend 941 files. On the live tree (2027-01-01) `oxlint --debug=files` reports
shared 120, server 980, collector 49, widget 83, frontend 949 files, the delta
being source files added since the 2026-12-28 run.

Mechanical parity fixes applied (no application code changes; D-04 amended):

- 38 `no-unsafe-optional-chaining` test casts guarded as
  `(x?.y as T | undefined)?.z`: 7 server + 31 frontend across 18 frontend test
  files.
- 2 dead private members removed (`telegram.ts` `configOf`, `vectorStore.ts`
  `apiKey`).
- 1 duplicate `import type { Express }` removed (`pluginAuthBoundary.test.ts`).

The gate is `pnpm lint` (turbo → 5 package tasks: `oxlint src/` in shared,
server, collector and widget; `oxlint .` in frontend), exit 0 with 0 errors;
warnings are allowed and no `--deny-warnings` flag is set.

## Catalog centralization (CAT-01)

The default `catalog:` in `pnpm-workspace.yaml` holds **175 entries**; the six
manifests reference shared ranges as `"catalog:"` and no named catalogs are
used.

- **Literal exceptions:** the server-scoped holds `ioredis ^5.11.1`,
  `jsdom ^29.1.1`, `undici ^7.30.2` and `@zilliz/milvus2-sdk-node ^2.6.17`; the
  divergent major literals that cannot share one default-catalog range — widget
  `ioredis ^6.2.0`, frontend `jsdom ^31.3.0`, collector
  `@zilliz/milvus2-sdk-node ^3.0.12`; `vite`, which also diverges (frontend exact
  `8.4.4`, widget `^8.4.4`); the frontend's `typescript 7.1.2` literal;
  private sibling plugin links (`link:`/peer); `workspace:*` seams.
- **Safe unification:** `i18next` is unified to `^26.7.2` (widget and frontend
  already resolved `26.7.2`).
- **Lockfile stability:** `pnpm-lock.yaml` was regenerated only through
  `pnpm install`; the diff adds the top-level `catalogs:` block and changes
  importer specifiers to `'catalog:'` with zero resolved-version changes.
  `pnpm install --frozen-lockfile` exits 0.
- **Renovate:** catalog entries are read as `depType: pnpm.catalog.default`; an
  explicit `{ "matchDepTypes": ["/^pnpm\\.catalog\\./"], "rangeStrategy": "replace" }`
  rule preserves carets. The 24-hour release-age policy applies to catalog
  entries (`minimumReleaseAge` in pnpm and Renovate's npm rule), and the
  server-scoped holds apply only while those four dependencies stay literal.
- **Update surface:** a catalog bump touches `pnpm-workspace.yaml` and
  `pnpm-lock.yaml`.

## Risks and rollback path

- **Rules not ported 1:1:** the 2 unsupported legacy rules and the 4 deferred
  React Compiler rules are the known parity gaps; both are documented above and
  the unsupported pair had zero baseline findings.
- **Warning delta:** oxlint emits fewer `no-unused-vars` warnings (29) and drops
  32 stale disable directives; warnings remain non-blocking and no rule was
  downgraded.
- **Catalog blast radius:** one catalog range applies to every consumer; the
  24-hour release-age window, frozen lockfile and Renovate `automerge: false`
  bound the change, and divergent/held packages stay literal.
- **Rollback:** revert the migration commit; restore `eslint.config.mjs` and
  `packages/frontend/eslint.config.js`, re-add the 12 removed devDependencies
  (root 5 + frontend 7), remove `oxlint`, and regenerate `pnpm-lock.yaml` with
  `pnpm install`. For the catalog, revert `pnpm-workspace.yaml` and the six
  manifests and regenerate the lockfile the same way.

## Verdict

Migration accepted on 2026-12-28: oxlint 1.99.0 replaces ESLint 10 +
typescript-eslint with 0 lint errors, identical file coverage and a documented
parity reconciliation, and the pnpm default catalog centralizes 175 dependency
ranges without resolved-version drift. The four deferred React Compiler rules
(`react/immutability`, `react/refs`, `react/set-state-in-effect`,
`react/static-components`) are accepted as a dated deferral to a follow-up
strict-lint phase.

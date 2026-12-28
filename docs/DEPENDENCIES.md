# Dependency Upgrade Cadence (Renovate)

This page documents how dependency updates reach this repository: the Renovate
configuration, the weekly schedule, the upgrade cohorts, the packages that are
deliberately held, and the 24-hour release-age that both Renovate and pnpm
enforce. It is an operator page — it tells you what the bot does on its own,
what it never does, and what you must do before merging one of its pull
requests.

> **Status: inert until the owner enables it.** The workflow
> (`.github/workflows/renovate.yml`) and the configuration (`renovate.json`) are
> committed, but no bot runs yet. Renovate starts on the first Monday after the
> owner creates the protected `renovate` environment, stores `RENOVATE_TOKEN` as
> an **environment secret** on it, and pushes the workflow. Until then the job
> fails at startup — by design, so nobody mistakes an unconfigured bot for a
> working one.

---

## Contents

1. [Cadence](#cadence)
2. [The two scheduling mechanisms](#the-two-scheduling-mechanisms)
3. [Cohorts](#cohorts)
4. [Exclusions](#exclusions)
5. [Release age](#release-age)
6. [Catalog centralization](#catalog-centralization)
7. [Accepted advisories](#accepted-advisories)
8. [What Renovate does not do](#what-renovate-does-not-do)
9. [Before merging a Renovate pull request](#before-merging-a-renovate-pull-request)
10. [Disabling Renovate](#disabling-renovate)

---

## Cadence

Renovate runs as a **self-hosted GitHub Action** — no third-party app is
installed on the repository. The workflow fires every **Monday at 07:00 UTC**
(`cron: '0 7 * * 1'`) and can also be started by hand from the Actions tab
(`workflow_dispatch`). One job, two steps: a checkout and the pinned
`renovatebot/github-action`.

The token is read only from `secrets.RENOVATE_TOKEN`; the workflow itself
requests `contents: read`. A personal access token (or a GitHub App token) is
required rather than the default `GITHUB_TOKEN`, because workflows on a PR
opened with `GITHUB_TOKEN` wait for manual approval — this repository's CI
would never test the update before it is merged.

The job names its target explicitly (`RENOVATE_REPOSITORIES: ${{ github.repository }}`).
Renovate's `repositories` setting is global-only with no default and
autodiscovery is off, so without that variable the action starts, logs
"No repositories found", and exits 0 — a green job that opens no PR. The pin is
deliberately this repository: `autodiscover` with a repository-scoped PAT would
enumerate the whole account.

**Where the token lives matters.** The job declares `environment: renovate`
and a `if: github.ref == 'refs/heads/main'` guard. The `if:` alone is *not* a
security boundary: `workflow_dispatch` runs the workflow file from the branch
the dispatcher selects, so someone able to push a branch could remove it. The
boundary is the environment, which GitHub evaluates server-side against the
run's ref. The owner must therefore:

1. create an environment named `renovate`;
2. set its **deployment branches** policy to *Selected branches* → `main`;
3. add required reviewers if a second pair of eyes is wanted;
4. store `RENOVATE_TOKEN` as an **environment secret** on `renovate` — a
   repository secret would be readable regardless of this binding.

## The two scheduling mechanisms

Two independent gates decide *when* an update becomes a branch, and they are
easy to confuse:

| Mechanism | Where | What it controls | Value |
|---|---|---|---|
| Workflow cron (UTC) | `.github/workflows/renovate.yml` | When the Renovate job runs | `0 7 * * 1` — Monday 07:00 UTC |
| Renovate `schedule` (Europe/Rome) | `renovate.json` | The window in which branches may be born | `* 8-11 * * 1` — Monday 08:00–11:59 Rome |

The job fires at the opening edge of that window in winter (07:00 UTC = 08:00
CET) and one hour into it in summer (09:00 CEST), so a Monday run produces its
pull requests inside the window instead of being deferred a week.
If you change one, change the other or the first Monday looks like a bug.

Two throttles apply on top: at most **4 pull requests per hour**
(`prHourlyLimit`) and at most **10 open at once** (`prConcurrentLimit`).

## Cohorts

Every update is grouped by the tier it belongs to (the tiers defined by the
Phase 253 dependency ledger — an internal planning record, not part of this
publication tree). One cohort produces one pull request, so a merge is one
commit plus one legal-artifacts regeneration.

| `groupName` | Contents |
|---|---|
| `tier-1 runtime` | Production runtime patch/minor bumps: `axios`, `dompurify`, `express-rate-limit`, `pg-boss`, `ws`, `simple-git`, `puppeteer`, `stdnum`, `pdfjs-dist`, `nodemailer`, the AWS S3 pair, `dotenv`, the MCP client/server pair, `@tavily/core`, the LangChain pair, `read-excel-file`, `youtube-transcript-plus` |
| `tier-2 framework` | Framework and frontend majors: Express, React, TanStack Query/Charts, Tailwind, Vite, and the pinned framework family |
| `tier-3 dev tooling` | oxlint, TypeScript tooling, Knip, Turbo, the Jest/vitest toolchain, Babel and the bundler |
| `tier-4 dev-only` | Test and build-only packages: Testing Library, `supertest`, PostCSS, `@types/*` |

A package that is both grouped and held stays held: the exclusion sets
`enabled: false`, and no group rule re-enables a package.

## Exclusions

The bot is told to leave several packages alone, because each one is held for a
reason recorded in the Phase 253 dependency ledger (read that ledger before
lifting a hold):

- **Tier-5 holds, everywhere:** `typescript`, `i18next` and `react-i18next`,
  `preact`, `web-push`, `pdf-parse`, `officeparser`, `nitro`, the Prisma family
  (`prisma`, `@prisma/client`, `@prisma/adapter-pg`,
  `@prisma/client-runtime-utils`), the TanStack Start/Router/router-plugin trio
  and `@tauri-apps/cli`.
- **Tier-5 holds, server only:** `ioredis`, `jsdom`, `undici` and
  `@zilliz/milvus2-sdk-node` are held **only** in
  `packages/server/package.json` (`matchFileNames`). The widget's `ioredis` and
  the collector's Milvus SDK are on a different major and must keep moving — a
  global hold would freeze them too.
- **Cargo:** disabled entirely (`"cargo": { "enabled": false }`). The Tauri
  desktop shell's Rust dependencies ship with the app (see
  [TAURI_DESKTOP.md](TAURI_DESKTOP.md)) and the WASM crate has no cadence that
  justifies a bot.
- **docker-compose:** disabled entirely (`"docker-compose": { "enabled": false }`).
  The Dockerfile manager stays active.
- **The collector image:** `docker/Dockerfile.collector` is excluded from the
  Dockerfile manager until the owner decides on the `node:26` base image. That
  decision needs native-build verification (LanceDB, the embedding runtime,
  canvas), so the file is held rather than updated blindly.

Renovate **respects** the exclusions and CVE overrides already declared in
`pnpm-workspace.yaml` (`minimumReleaseAgeExclude`, `overrides`). They are not
narrowed or repeated here; that file remains their only source.

## Release age

A freshly published package must be at least **24 hours old** before it can
become a pull request. The same policy has two points of application:

| Layer | Setting | Value |
|---|---|---|
| Renovate (`renovate.json`) | `minimumReleaseAge` on npm packages | `"1 day"` — a duration string |
| pnpm (`pnpm-workspace.yaml`) | `minimumReleaseAge` | `1440` minutes |

Renovate decides **when the pull request may be born**
(`internalChecksFilter: "strict"` means it opens only after the quarantine has
elapsed); pnpm enforces the same window when it resolves the lockfile. One
policy, not two thresholds to keep in sync by hand.

`config:best-practices` would otherwise impose a 3-day npm quarantine and pin
devDependencies to exact versions. The local rules override both: the npm
release-age is reset to one day, and devDependencies keep the caret convention
(`rangeStrategy: "replace"`) restored in Phase 253.

## Catalog centralization

Shared dependency ranges live in the `catalog:` block of `pnpm-workspace.yaml`
(the default catalog); the six manifests reference them as `"catalog:"`, so a
catalog update touches `pnpm-workspace.yaml` + `pnpm-lock.yaml`.

- **Renovate:** catalog entries are extracted as `depType: pnpm.catalog.default`
  (not `dependencies`/`devDependencies`). An explicit
  `rangeStrategy: "replace"` rule on `pnpm.catalog.*` preserves carets, and
  package-name groups and global holds still apply by name.
- **Release age:** the 24-hour policy applies to catalog entries too — pnpm
  enforces `minimumReleaseAge` when resolving the lockfile, and Renovate's
  npm rule applies to the catalog entry's npm datasource.
- **Holds and literal exceptions:** the server-scoped holds — `ioredis ^5.11.1`,
  `jsdom ^29.1.1`, `undici ^7.30.2`, `@zilliz/milvus2-sdk-node ^2.6.17` — stay
  literal in `packages/server/package.json`, so their file-scoped
  `matchFileNames` hold applies only while they stay literal. The divergent
  majors that cannot share one default-catalog range stay literal too: widget
  `ioredis ^6.2.0`, frontend `jsdom ^31.3.0`, collector
  `@zilliz/milvus2-sdk-node ^3.0.12`. `vite` also diverges (frontend exact
  `8.4.4`, widget `^8.4.4`) and stays literal in both consumers, as do the
  frontend's `typescript: "7.1.2"` literal and workspace/private plugin
  links/peers.

## Accepted advisories

An advisory that is deliberately **not** remediated is recorded here with the
date, the reason, and the condition that lifts the accept. Nothing else carries
an "accepted" status; an entry that leaves this section is a silent ignore.

**There are currently no accepted advisories.** `scripts/dependency-accept-check.cjs`
(`pnpm check:scripts`, run in CI and in `check:push`) pins the advisory
disposition register in this section so the record cannot drift away silently.

### Resolved advisories

#### 2026-12-15 — `css-what` 6.2.2 → 8.1.0 (3 moderate)

- **Advisories:** GHSA-4x64-245j-54h4 (raw CSS structural delimiters accepted
  and re-emitted — scope escape / CSS injection in consumers),
  GHSA-2xp8-p559-r942 (deeply nested selectors overflow the parser call stack),
  GHSA-9j36-46c5-8qff (serializing deeply nested selector ASTs exhausts the call
  stack). All three are fixed in `css-what@8.1.0`.
- **Chain:** `@preact/preset-vite` → `vite-prerender-plugin` →
  `node-html-parser` → `css-select@5.2.2` → `css-what`, rooted in
  `packages/widget`. It is **dev-only**: the chain belongs to the widget build
  tooling and is never shipped in the widget bundle or any runtime artifact.
- **Resolution:** `pnpm-workspace.yaml` → `overrides` pins
  `"css-what@>=2.0.0 <8.1.0": 8.1.0` (commit `9edf83778`). The 2026-12-13
  accept assumed the ESM-only 8.1.0 could not replace the CommonJS consumer
  `css-select@5.2.2`; on this runtime it can. The project requires Node >= 26,
  where `require(esm)` is native and synchronous, and the export surface
  consumed by `css-select@5.2.2` (`parse`, `stringify`, `isTraversal`,
  `SelectorType`, `AttributeAction`) is unchanged in 8.1.0. Verified with
  `pnpm --filter @simmetric-chat/widget build:widget`, the widget test suite
  (537/537), `pnpm --filter @simmetric-chat/widget typecheck`, a clean
  `pnpm audit --prod`, and the full CI run #49547389146 (all jobs green). The
  three Dependabot alerts are closed.
- **Unlock condition (upstream fix):** `vite-prerender-plugin` 0.5.15 still
  pins `node-html-parser ^6.1.12`, which pins `css-select ^5` (and so
  `css-what ^6`); there is no upstream release that resolves `css-what >= 8.1.0`
  without the override. When upstream moves to `node-html-parser >= 9` /
  `css-select >= 7`, drop the override from `pnpm-workspace.yaml` while keeping
  this record.

## What Renovate does not do

- **It never merges.** `automerge` and `platformAutomerge` are both `false`.
  Every update waits for a human merge after the full CI gate.
- **It does not touch Cargo or docker-compose** — both managers are disabled.
- **It does not update the collector Dockerfile** — excluded pending the owner's
  `node:26` base-image decision.
- **It does not bump a Tier-5 hold** — see [Exclusions](#exclusions).
- **It does not regenerate the legal artifacts.** `THIRD_PARTY_NOTICES.md` and
  `docs/LICENSE_AUDIT.md` are owned by the owner's step below; the bot has no
  way to enumerate licenses without a full install.

## Before merging a Renovate pull request

On the branch, before the merge:

1. Run `node scripts/generate-notices.cjs`.
2. Commit the regenerated `THIRD_PARTY_NOTICES.md` and `docs/LICENSE_AUDIT.md`
   in the same branch.
3. Re-run the CI checks.

Any pull request that bumps a **production** dependency will be red on the
`license-policy-check` job until step 2 lands — that is the last red expected
before merge, not a failure of the update.

Why not automate this inside Renovate? `postUpgradeTasks` would have to execute
the notice generator inside the Renovate container, where there is no full
`node_modules`/store to enumerate; that cannot be proven without a real run, so
the documented owner step is the fallback. If a reliable in-container
enumeration ever lands, this section changes with it.

## Disabling Renovate

The configuration is self-contained; disabling it does not touch the rest of
the repository.

- **Pause it:** disable (or delete) `.github/workflows/renovate.yml` in the
  Actions tab.
- **Remove it:** delete `renovate.json` **and** the workflow together. With the
  configuration gone the workflow fails at startup, which is a loud signal —
  remove both, do not leave one behind.
- **Revoke the token:** delete or rotate the `RENOVATE_TOKEN` **environment**
  secret on the `renovate` environment (and delete the environment to remove
  the deployment-branch policy with it).

The bot has no state outside GitHub: the branches and PRs it created stay, and
you can close them at any time.

---

## See also

- [DEVELOPMENT.md](DEVELOPMENT.md) — local setup and the command table
- [TESTING.md](TESTING.md) — the CI pipeline that gates every pull request
- [CONTRIBUTING.md](../CONTRIBUTING.md) — coding standards, PR guidelines and
  the CI gate ladder

Return to the [documentation index](INDEX.md).

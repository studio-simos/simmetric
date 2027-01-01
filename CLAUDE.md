# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Cos'è questo progetto

Simmetric Chat è un workspace AI chat local-first, privacy-first e air-gap-capable con RAG ibrido (vettori + FTS PostgreSQL via RRF), RBAC, DLP, MCP marketplace e widget embeddabile. Monorepo pnpm + Turborepo con sette package e dipendenze unidirezionali: `@simmetric-chat/shared` è l'UNICO import cross-package. Licenza AGPL-3.0-or-later; il plugin enterprise è un repo privato sibling separato.

## Dove guardare

- **`AGENTS.md` (root)** — layout monorepo e formati module, contratto `PluginContext`, topologia due-repo (**regola HART: l'agente non esegue mai `git push`; la pubblicazione è un gesto esplicito dell'utente**), tabella comandi, config `.env`, migration policy, convenzioni. **Leggilo prima di lavorare.**
- **`packages/<pkg>/AGENTS.md`** — convenzioni specifiche del package; leggilo prima di toccarlo (il più denso è `packages/frontend/AGENTS.md`: stato, SSE, i18n).
- **`CONTRIBUTING.md`** — convenzioni complete, checklist pre-PR, RBAC/license.
- **`docs/`** — ARCHITECTURE, DEVELOPMENT, TESTING, GETTING_STARTED, DEPLOYMENT, MIGRATION_SAFETY, ENTERPRISE_PLUGIN, LICENSE_KEY_ROTATION.
- **`.planning/`** — stato del workflow GSD (`STATE.md` è l'autorevole per la fase corrente; `PROJECT.md`, `ROADMAP.md`, `MILESTONES.md`, requisiti per milestone (`milestones/vX.Y-REQUIREMENTS.md`, incluse quelle passate), piani e summary in `phases/`, mappe in `codebase/`).
- **`packages/server/.env.test`** — l'unico `.env` per-package tracked (per i test; un `packages/server/.env` locale gitignored può esistere on disk); la config runtime è solo la root `.env`.

## Precondizioni dei comandi (i quattro errori che si fanno)

- `pnpm db:generate` va eseguito **prima** di build/lint/typecheck/test: turbo `build` dipende da esso.
- Dopo un edit a `packages/shared/src/**` ricostruisci shared (`pnpm --filter @simmetric-chat/shared build`) o passa da turbo, altrimenti il server testa un `shared/dist` stantio.
- `pnpm test` è Postgres-free (DB mockato); solo le suite `*.integration.test.ts` colpiscono Postgres reale (`localhost:5434`).
- E2E: serve Postgres con `prisma migrate deploy` applicato **più** la build di shared e frontend, e il JWT Enterprise in root `.env` (le spec enterprise-gated si auto-skippano in Community).

Tabella comandi completa: `AGENTS.md` → sezione "Commands".

## Gate e invarianti (non indebolire)

- **Preflight e release**: nessun push senza `pnpm check:push` (l'hook `pnpm hooks:install` lo impone); `pnpm check` aggiunge `version:check`, che è rosso di design tra il bump e il tag. Una release è **un commit e un push**; il tag si crea solo dopo la CI verde su quel commit. Se la forma di un comando nei workflow cambia, aggiorna `knip.json` (knip legge i workflow come entry).

CI `.github/workflows/ci.yml` (push/PR su `main`): lint+typecheck → knip (dead-code, allowlist `knip.json`) → `changelog:check` → test-unit (con MinIO service per la conformance S3 — mai mockare l'endpoint S3) → test-airgap (`NETWORK_EGRESS_BLOCKED=1`) → migration-safety → license-policy → build (+ freshness check) → gitleaks. Gate grep aggiuntivi nel job test-unit: il license service NON deve contenere primitive HTTP in uscita (air-gap); nessun `to_tsquery('english', ...)` letterale fuori da `ftsService.ts` (regressione locale RAG-01); cap di crescita della suite community (anti-bloat tripwire: soglia e storico di ricalibrazione vivono nel job `test-unit` di `ci.yml`, unica fonte). I push docs-only saltano il workflow build/test ma passano da `.github/workflows/docs-guard.yml` (gate doc, repo-boundary, gitleaks).

- **Chiusura di un quick task**: il gate minimo è `pnpm check:docs` (include `repo-boundary-check` e `tier-boundary-check`). Eseguire solo un sottoinsieme scelto a mano — tipicamente il solo tier gate — lascia passare violazioni di confine che la CI scopre solo al push.
- **Migrations additive-only** (mai DROP): dopo ogni schema change esegui `pnpm audit:migrations` e committa il `docs/MIGRATION_AUDIT.md` rigenerato nello stesso PR (CI fallisce sul drift). Destructive richiede consenso via variabile `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`.
- **Changelog in inglese**: `CHANGELOG.md` è la fonte verbatim delle note di release (`release.yml` le estrae), quindi ogni voce — narrativa, titoli di sezione e le prossime release — va scritta in inglese. `pnpm changelog:check` fallisce sulle sezioni con prosa italiana; restano ammessi i letterali UI/errore citati tra virgolette o backtick. Non tradurre in italiano le voci nuove solo perché il resto del progetto è in italiano.
- **i18n strict parity**: le nuove stringhe UI devono esistere in tutte le 8 locale (widget incluso). I namespace sono derivati a runtime dai cataloghi in `packages/frontend/src/i18n/locales/*.json` e `packages/widget/src/widget/i18n/*.json`; la lista `LOCALES` è hardcoded in `packages/frontend/scripts/i18n-check.mjs` (il widget ha il mirror `WIDGET_LOCALES` in `packages/widget/src/widget/i18n/index.ts`).
- **Licenze**: allowlist per-dependency (`scripts/license-policy-check.cjs`), `THIRD_PARTY_NOTICES.md` e `docs/LICENSE_AUDIT.md` rigenerati con `node scripts/generate-notices.cjs` (drift gate in CI), campi license del progetto = AGPL-3.0-or-later, niente riferimenti Apache-2.0 come licenza del progetto nei doc user-facing.
- Lint: oxlint ONLY, niente Prettier/Biome. Diverse rule sono `warn` con debito documentato in `.oxlintrc.json` e `docs/OXLINT_MIGRATION.md` — non "sistemarle" come drive-by. Pnpm strictness: ogni import deve essere dichiarato nel package consumatore. Header SPDX AGPL su `packages/*/src/**` (mai rimuoverli; `node scripts/add-headers.cjs`).
- RBAC/licenza: i nuovi endpoint dichiarano i permessi via `packages/server/src/middleware/rbac.ts`; le feature enterprise gate-ano via `middleware/license.ts` e `packages/shared/src/constants/license.ts`. Schema Zod solo in `packages/shared/src/schemas/` (mai ri-dichiarati per-package), validati con `safeParse` nei handler.

## Planning (GSD)

Milestone corrente e progresso: `.planning/STATE.md` (autorevole). Storico: `.planning/MILESTONES.md`.

- Per `AGENTS.md`: instrada il lavoro via `/gsd:quick`, `/gsd:debug` o `/gsd:execute-phase`; GSD gestisce i commit — NON commitare manualmente dentro un workflow. Aggiorna `STATE.md`/`ROADMAP.md` a chiusura di ogni lavoro pianificato.

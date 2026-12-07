# E2E — Telegram Fresh-Stack Runbook (WINDOWS #36 evidence tier)

**What this runbook is for:** the evidence tier of the
`connectors-telegram.spec.ts (e)` 21st-message throttle burst — the row must
pass **WITHOUT retry absorption on a fresh operator stack** (the acceptance
criterion for this tier). Historical context: the (e) row was flaky under the
`withSessionLock` release/delete gap (198 D-09, ~2/3 of pre-fix runs skipped
the D-10 trip). The root cause was FIXED (WINDOWS #37, 2026-10-06: gate
armed before awaiting the prior tail + identity-guarded finally delete,
deterministic pins peak=1). A fresh-stack run whose (e) row passes at
attempt 1 was recorded on 2026-11-29 (WINDOWS #36 then flipped to `fixed`) —
this runbook reproduces exactly that evidence and, once pasted into the
verify-work phase, supports WINDOWS #36's `fixed` closure.

**Who runs this:** the operator (the owner side). Every command is exact —
no interpretation required. Claude/the agent never substitutes for the run:
WINDOWS #36 flips **only** with this run's evidence.

---

## 1. Prerequisites (all mandatory — a missing one invalidates the run)

| # | Requirement | Check / setup |
|---|---|---|
| 1 | Local Postgres 19 reachable (**CON pgvector** — l'immagine `pgvector/pgvector:pg19`, NON la postgres:19 plain: la migrazione-`init` richiede `CREATE EXTENSION vector`) | `pg_isready -h 127.0.0.1 -p 5432` → `accepting connections` (o exit code 0). Container di riferimento (per il DB di dev): `docker run -d --name simmetric-pg-dev -p 127.0.0.1:5432:5432 -e POSTGRES_USER=simmetricchat -e POSTGRES_PASSWORD=simmetricchat -v simmetric-pg-dev-data:/var/lib/postgresql pgvector/pgvector:pg19` — live-note 2026-10-18: con la postgres plain il migrate-deploy muore con P3009 (extension "vector" is not available). Nota PG19: un volume `simmetric-pg-dev-data` creato da PG16 deve essere ricreato vuoto oppure migrato con il [runbook Compose/Coolify](./MIGRATION_SAFETY.md#postgresql-major-upgrade-compose-and-coolify) prima che il container PG19 possa usarlo |
| 2 | Migrations deployed | `pnpm db:generate && pnpm --filter server db:migrate` — note `db:migrate` is `prisma migrate dev`; for a non-interactive fresh stack use `prisma migrate deploy` (see prereq 9b) |
| 3 | Seed state present (admin/admin123, workspace, widget key) | `pnpm db:seed` if the DB is fresh (E2E `globalSetup` authenticates admin via `POST /api/auth/login` — JWT, no persisted session row — clears `mustChangePassword`, and re-seeds the widget API key on every run) |
| 4 | Workspace dependencies installed | `pnpm install` |
| 5 | `@simmetric-chat/shared` built | `pnpm --filter @simmetric-chat/shared build` (playwright boots server/widget with plain `tsx`, which resolves `shared/dist`) |
| 6 | Frontend built | `pnpm --filter frontend build` (playwright boots the frontend via `vite preview`) |
| 7 | No `LICENSE_KEY` requirement for this run | The connector specs are community features since the Phase 247 restore: `connectors-telegram.spec.ts` carries no licence gate, so it runs under the `community` profile too. (The arms that still self-skip without an Enterprise licence are: `widget-embed.spec.ts` (lines 74-75); `widget-origin-allowlist.spec.ts` (lines 50-51); the `widget_enabled` arms of `widget-ownership.spec.ts` (quota surface at line 153, widget creation at lines 185-187, grant journey at lines 205-207, admin quota table at line 288); the widget-workspace-archive `beforeAll` gate in `widget-workspace-archive.spec.ts` (line 300); the widget-context chat arm of `dlp-document-pipeline.spec.ts` (lines 471 and 477); the widget-strip pin of `custom-skills.spec.ts` (line 868); the audit-log step of `marketplace-lifecycle.spec.ts` (line 268); and `agency-hierarchy.spec.ts` (line 44, Enterprise seat tier). Independently of licence, `plugin-real-ui.spec.ts` self-skips when the private plugin package is not loaded.) |
| 8 | No listeners on the playwright ports (`:3000`/`:3211`/`:5173` MUST be free) | `ss -ltnH` plus `lsof -ti :3000 -ti :3211 -ti :5173` both empty — the stale-listener preflight in `playwright.config.ts` only emits `console.warn` (around lines 155-162, within the preflight block at 94-163), but every `webServer` sets `reuseExistingServer: false`, so Playwright cannot bind the busy port and the run fails. **`docker ps` first** (2026 runbook note: a docker-proxied simmetric-chat-server container owns :3000 while invisible to `lsof` — stop it). Stale `tsx watch` dev bootstraps also block the plain-`tsx` boot ("EADDRINUSE") — stop them. The collector is NOT in the Playwright trio (:3210 is only relevant if you boot it by hand). |
| 9 | E2E DB `simmetricchat_e2e` FRESH (drop → create → migrate → seed) | **Perché:** `playwright.config.ts` reindirizza `DATABASE_URL` su `simmetricchat_e2e` SOLO quando l'URL contiene `host.docker.internal`; altrimenti il rewrite NO-OP e la run colpisce il DB di dev `simmetricchat` (mai mutate). **Il percorso sicuro è l'override esplicito (uguale per entrambe le forme):**

```bash
# 9a — fresh E2E DB sul PG di dev (credenziali DEV tracked in .env.example/.env.test)
export E2E_DB_URL="postgresql://simmetricchat:simmetricchat@127.0.0.1:5432/simmetricchat_e2e"
psql -h 127.0.0.1 -U simmetricchat -d postgres \
  -c "DROP DATABASE IF EXISTS simmetricchat_e2e;" \
  -c "CREATE DATABASE simmetricchat_e2e OWNER simmetricchat;"
# 9b — migrate + seed SULA STESSA URL (la chain additive-only; migrate deploy = migrate dev equivalente)
DATABASE_URL="$E2E_DB_URL" pnpm --filter server exec prisma migrate deploy
DATABASE_URL="$E2E_DB_URL" pnpm db:seed
``` |

**Telegram requirement — none beyond the above.** The Telegram Bot API
dependency is faked IN-PROCESS and served BY the dev server:
`/api/__tests__/telegram-fake/start` is a community route in
`packages/server/src/routes/e2eHelpers.ts` (Phase 247 restored the fake-kit
there; the fake server itself is
`packages/server/src/services/connectors/botApiEndpoint.ts`), mounted only
with an explicit harness signal (`E2E_RUN=1`, which the Playwright webServer
sets, or `NODE_ENV=test`), bound to `127.0.0.1` on an ephemeral port, driven
by the spec via HELPER_BASE (e2e/connectors-telegram.spec.ts);
`TELEGRAM_API_URL` is overridden at runtime so every fetch hits the fake,
never `api.telegram.org`; the connector is created with
`botToken: "123456:e2e-fake-token"`. There is ZERO real network egress — no
channel, phone, or real bot token is needed for the (e) row.

**Stack freshness definition (fresh):** this runbook does NOT
require a blank machine — it requires the nine checks above against a stack
that was just brought up, with no leftover process or DB state from a
previous E2E wave (a previous run's leftover webhook sessions, fake logs, or
throttle counters are exactly the contamination the evidence tier forbids).
If in doubt: stop everything in check #8, re-run check #9 in full
(drop → create → migrate → seed of `simmetricchat_e2e`), then proceed.

---

## 2. The exact command

```bash
DATABASE_URL="$E2E_DB_URL" npx playwright test e2e/connectors-telegram.spec.ts -g "21 messages in the window"
```

- **LIVE-NOTE 2026-10-18**: la forma `pnpm test:e2e -- <args>` perde gli argomenti con il pnpm corrente (la run masticava l'intera suite) — la forma affidabile è `npx playwright test` diretta (equivalente: `pnpm test:e2e` è `playwright test`). Verificare PRIMA la selezione con `--list` ("Total: 1 test in 1 file" = solo la riga (e)).

- `pnpm test:e2e` → `playwright test` (root `package.json`); everything after
  `--` passes through as an arg filter, so ONLY the telegram spec's (e) row
  runs. `$E2E_DB_URL` viene settato dal prereq 9 (9a) nella stessa shell —
  se apri una nuova shell, riesporta prima la variabile.
- Playwright boots the webServer trio itself (`server` via plain `tsx`,
  `frontend` via `vite preview`, `widget` via plain `tsx`) and never reuses an
  existing server: every webServer entry sets `reuseExistingServer: false` and
  the stale-listener preflight only warns (`console.warn`), but the run then fails on the busy port because no server is reused.
  The collector is NOT part of the trio — `COLLECTOR_URL` points at an in-spec
  fake listener (`127.0.0.1:45914`), as `playwright.config.ts` notes.
- Expected duration: < 2 min (the (e) row itself posts 21 webhooks + waits up
  to 20s for the fake's log).

### The retries caveat — READ BEFORE EVALUATING THE RESULT

`playwright.config.ts` carries a GLOBAL `retries: 2` (Phase-181 heritage for
the rename/synthesis-PENDING specs). A bare exit 0 does **NOT** by itself
prove an attempt-1 pass — the evidence is read from the REPORT, per row:

1. Run the command (it ends by printing the reporter summary).
2. Re-run the same command with the list reporter to surface the retry
   ledger explicitly:

```bash
DATABASE_URL="$E2E_DB_URL" npx playwright test e2e/connectors-telegram.spec.ts -g "21 messages in the window" --reporter=list --retries=0 --workers=1
```

   (`--retries=0` is a REPORTING-armed re-run of the identical row with
   retries disabled — with `--retries=0` a pass is by construction
   attempt-1. Evidence artifact = exit code + reporter summary text:
   `playwright.config.ts` configures both the `list` reporter and a `json`
   reporter writing `test-results/e2e-report.json` (lines 170-173, consumed
   by `scripts/e2e-spec-coverage.cjs`); the `--reporter=list` override on
   this confirming run suppresses the JSON artifact, so the evidence here is
   the exit code plus the list summary.)

3. **Definition of evidence — ALL of the following must hold:**
   - The filtered run exits **0** (per-run, never spec-skipped).
   - The row `(e) 21 messages in the window → the throttled limit reply
     appears exactly ONCE (D-10)` shows **attempt = 1** in the base run
     (with `--retries=0` on the confirming run this is by construction);
     NO `flaky` annotation on the row.
   - The row is green (1 throttled reply — the D-10 fresh-count trip fired,
     the withSessionLock chain-tail fix (#37) serialised the burst).

The `--retries=0` confirming run is the REQUIRED evidence artifact; the
default-config run (retries=2) is the completeness smoke that the row also
passes under the shipped config.

---

## 3. The WINDOWS #36 flip procedure

1. Paste BOTH report summaries into the verify-work conversation (the
   default-config run + the `--retries=0` confirming run, with exit codes).
2. The row's fresh-stack, no-retry-absorption pass completes the evidence
   tier. WINDOWS #36 then reads **fixed**, recording that the
   connectors-telegram.spec (e) 21-message burst passed WITHOUT retry
   absorption on a fresh operator stack — plus the run date and the
   two report exit codes.
3. NEVER flip the row without the run: a green row recorded from a
   degraded/reused stack or absorbed by a retry (attempt ≥ 2) does NOT
   satisfy the evidence tier.

---

## 4. Troubleshooting (operator-level)

| Symptom | Cause | Action |
|---|---|---|
| `EADDRINUSE` on :3000/:3211/:5173 | stale tsx/server/container | stop the listener on the Playwright trio (:3000 server, :3211 widget, :5173 frontend — `e2e/lib/endpoints.ts`); the collector :3210 is not booted by this run. Check `docker ps` — docker-proxy owns the socket invisibly to `lsof` |
| setup-connector skip ("setup incomplete") | env missing or the webServer trio not on the same run | no licence is involved (connectors are community); check `SERVER_URL`/ports and that the trio boots together |
| (e) fails with `throttled reply exactly once (sent N: ...)` | burst race — the condition #37 fixed | do NOT dismiss via retry: capture the diagnostic line, note `--retries=0` was in effect, and report (the regression would re-open WINDOWS #36/#37) |
| `pg_isready` refuses | Postgres not running | start the local Postgres; run the E2E against the SAME DB `simmetricchat_e2e` (prereq 9 created/migrated/seeded it — the run reads `$E2E_DB_URL` from the explicit `DATABASE_URL` prefix, so prereq-2/3 and the run can never drift apart) |
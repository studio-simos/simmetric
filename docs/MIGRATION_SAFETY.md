# Migration & Restore Safety

Cross-phase reference for destructive operations in Simmetric Chat. This document
is the single source of truth for what "safe" means when migrating data or
restoring from a backup.

## Scope

- **Prisma migrations** — additive vs. destructive, audit requirements (SEED-01..03, )
- **Backup lifecycle** — retention, encryption, integrity (, 54)
- **Restore lifecycle** — safety net, rollback semantics (, this section)

## Migration Safety

> codifies the migration safety pattern. Migrations MUST be additive
> by default. Destructive operations are blocked at PR time by the
> `migration-safety-check` CI job unless explicitly consented via the
> `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` environment variable.

### Additive Patterns (Preferred)

- **Add new table** — `CREATE TABLE` only, no migrations of existing tables' shapes.
- **Add column with default** — two-step pattern required for `NOT NULL` columns:
```sql
-- Step 1: add nullable
ALTER TABLE "users" ADD COLUMN "textSize" TEXT;
-- Step 2 (later migration, after deploy): set NOT NULL
ALTER TABLE "users" ALTER COLUMN "textSize" SET NOT NULL;
```
Verified pattern in `00000000000000_init/migration.sql:33` (`"textSize" TEXT` in `CREATE TABLE "users"`).
- **Add index** — use `CREATE INDEX` (non-concurrent is fine for small tables;
for tables > 1M rows use `CREATE INDEX CONCURRENTLY` via raw migration).
- **Add constraint** — `ADD CONSTRAINT` only, never drop + re-add.
- **Alter default value** — `ALTER COLUMN ... SET DEFAULT ...` (Prisma idiom, safe).

### Anti-Patterns (Require Explicit Consent)

- `DROP TABLE` — data loss is irreversible without a backup.
- `DROP COLUMN` — data loss for that column is irreversible.
- `TRUNCATE` — full-table data wipe, even with `WHERE` not supported.
- `ALTER TABLE ... DROP <not-column-not-constraint-not-default-not-index>` —
catches future PostgreSQL extensions (e.g., `DROP PARTITION`).
- `DELETE FROM <table>` — full-table data wipe via raw DELETE (e.g., backfill
or GDPR-style deletion). Use a `WHERE` clause and audit-log every row-level
delete; never issue a `DELETE FROM` without a filter in a migration.

Safe Prisma idioms that LOOK destructive but are NOT flagged by the audit:
- `ALTER TABLE ... DROP CONSTRAINT ..._fkey` — Prisma drops + re-adds a foreign
key with different `ON DELETE` semantics. Data is unaffected.
- `DROP INDEX` — Prisma re-creates the index with a different definition.
Index metadata only, not data.
- `ALTER COLUMN ... DROP DEFAULT` — removes a default expression. Column
and data are unaffected.
Verified: see `00000000000000_init/migration.sql:725,1188,1191,1194` (the baseline — `"embedding" vector(384) NOT NULL` in `CREATE TABLE "memories"` plus the re-added `memories_*_fkey` constraints; the former `20260728132302_simone` migration was squashed into this baseline) and
`00000000000000_init/migration.sql:33`.

### Worked Example: `ADD COLUMN ... NOT NULL` on a Populated Table

When adding a `NOT NULL` column to a table that already has rows, PostgreSQL
requires the two-step pattern split across two migrations.

Good (two-step, deployable on populated tables):

```sql
-- Migration 1: nullable add + backfill
ALTER TABLE "users" ADD COLUMN "locale" TEXT;
UPDATE "users" SET "locale" = 'en' WHERE "locale" IS NULL;
-- Migration 2 (after first deploy): enforce NOT NULL
ALTER TABLE "users" ALTER COLUMN "locale" SET NOT NULL;
```

Bad (single migration, breaks on populated tables):

```sql
ALTER TABLE "users" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'en';
```

The bad form fails on populated tables because PostgreSQL applies the new
column to existing rows in the same ALTER and rejects the operation when
the default expression is not literal-safe. The two-step pattern defers
`NOT NULL` to a follow-up migration that runs after the first has been
deployed and backfilled. This is the only safe way to add a required
column to a non-empty table.

### Comment-vs-SQL Discrepancy — Phase 182 Migrations M1–M4 (WR-05, accepted debt)

The header comments of two APPLIED Phase 182 migrations claim safety
mitigations the SQL does not contain. Recorded here so future operators and
audit reviewers are not misled by the headers (182-REVIEW.md WR-05, disposition
2026-09-05: accept as debt, document — do NOT touch the files):

- `20260904130000_m2_add_org_columns/migration.sql` (header lines 3–5) claims
  per-table "lock-timeout attribution" and that the FK add "defers the
  full-table FK validation scan to M4". Neither is implemented: M1–M4 contain
  NO `SET LOCAL lock_timeout` (or `statement_timeout`) — every `ALTER TABLE` in
  M2/M4 takes an unbounded `ACCESS EXCLUSIVE` lock — and the FK constraints are
  plain `ADD CONSTRAINT ... FOREIGN KEY`, which validates existing rows
  immediately at M2 time (only `NOT VALID` + a later `VALIDATE CONSTRAINT`
  would defer the scan).
- `20260904150000_m4_org_not_null_defaults/migration.sql` (header lines 9–11)
  describes the 26 `SET NOT NULL` statements as scan-bounded; each does a
  full-table validation scan (no CHECK constraint exists for Postgres to
  short-circuit it).

Why the headers are left as-is: M1–M4 are APPLIED on every deployed database —
editing `migration.sql` post-apply breaks `prisma migrate deploy` via checksum
drift (precedent: `.planning/debug/resolved/migration-checksum-drift.md`). The SQL
itself is correct and classified additive-only by `pnpm audit:migrations`
(74/74 additive, with M1–M4 each listed as `additive | none`, see
`docs/MIGRATION_AUDIT.md`); the single-node, one-time air-gap
upgrade traffic profile was judged acceptable as-is. Future migrations that
need bounded locks should set `SET LOCAL lock_timeout` and use
`NOT VALID`/`VALIDATE CONSTRAINT` for FK additions on populated tables — and
only claim them in comments once the SQL implements them.

### Editing an Already-Applied Migration — Checksum Reconciliation (Phase 204, WR-04)

Prisma records every applied migration's `migration.sql` checksum in
`_prisma_migrations`. `prisma migrate deploy` / `migrate dev` verify the
on-disk file against the recorded checksum and **fail loud** on any
previously-migrated environment when the file was edited post-apply
(`P3006`-family "migration was modified after it was applied" — precedent:
`.planning/debug/resolved/migration-checksum-drift.md` and the Phase 182 comment-drift
note above). Fresh chains (CI e2e, new workers) are unaffected — they apply
the current file directly.

Phase 204-03 removed the spurious `memories.embedding SET NOT NULL` arm from
`20260922085410_20260922000000_mcp_connection_oauth_columns/migration.sql`
(a drift-repair statement that RE-TIGHTENED a column a prior migration had
already relaxed — verified live 2026-09-23 on a freshly migrated worker DB).
The migration dir was **already applied** (recorded 2026-09-22 per
`docs/MIGRATION_AUDIT.md:25`), so every environment that applied the ORIGINAL
file must reconcile the recorded checksum before the next
`migrate deploy`/`migrate dev` will proceed. Do NOT regenerate the migration;
do NOT re-run its SQL (its statements are already applied — re-running would
fail on duplicate columns).

**Reconciliation runbook (per previously-migrated environment, verify on
staging first):**

```bash
# 1. Confirm the drift is what you expect: migrate status reports the
#    modified-migration error naming 20260922085410.
npx prisma migrate status

# 2. Metadata-only re-resolve — updates the recorded checksum to the
#    current file WITHOUT executing any SQL (schema is already applied).
npx prisma migrate resolve --applied 20260922085410_20260922000000_mcp_connection_oauth_columns

# 3. Verify clean: no pending migrations, no drift.
npx prisma migrate status
```

Equivalent raw-SQL alternative (when `migrate resolve` is unavailable):

```sql
UPDATE _prisma_migrations
SET checksum = '<sha256-of-current-migration.sql>'
WHERE migration_name = '20260922085410_20260922000000_mcp_connection_oauth_columns';
```

Environments that are FRESH (CI template, new workers, newly provisioned
databases) need nothing — they never recorded the original checksum. The
preferred long-term tool remains the additive-only policy's normal tool:
restore the file byte-identically and ship a corrective ADDITIVE migration
(`ALTER TABLE "memories" ALTER COLUMN "embedding" DROP NOT NULL;`) instead of
editing an applied file at all.

2026-10-31 follow-up: the same generated arm had also been re-emitted AFTER
the 194-02 fix by `20260924121400_add_plugin_installs/migration.sql`
(`SET NOT NULL`, with the stock "Made the column ... required" warning header).
Its removal from 20260922085410 was therefore not sufficient: every fresh
chain re-tightened the column and `POST /api/memories` 23502'd again on a
pristine CI database. That file is applied everywhere too, so it was NOT
edited; the corrective additive migration
`20261031120000_memory_embedding_nullable_restore_additive` drops the
constraint once more (classified additive by `pnpm audit:migrations`). When
touching the memories embedding column, verify the END state of the whole
chain, not just the single migration you are editing.

## PostgreSQL Major Upgrade (All-in-One Image)

The single-container image ships the PostgreSQL major that Alpine provides —
**19** on Alpine 3.25 (the 3.25 repository no longer contains `postgresql16`).
PostgreSQL cannot start on a data directory from another major, and
`pg_upgrade` cannot run inside the new image because the PG16 binaries are
absent. The supported path is a **one-time dump/restore**; the entrypoint
fails closed on a `/var/lib/postgresql/data` whose `PG_VERSION` is not `19`.

### Before upgrading

1. Keep the previous image (the one pinned to PG16/Alpine 3.24) and a backup
   of the volume holding `/var/lib/postgresql/data`.
2. Boot the previous image on the existing volume and dump the cluster:
   `pg_dumpall` for roles/globals plus every database, or `pg_dump -Fc` per
   database. `pg_dumpall` needs the source server, which the old image has.
3. Start the new image on an **empty** data volume (move the old volume aside;
   do not point the new image at a PG16 directory — it refuses to boot).

### Restore into PostgreSQL 19

1. Let the new image initialize PG19 (the entrypoint's `initdb`), then stop the
   application programs while keeping PostgreSQL up:
   `supervisorctl stop server collector widget`.
2. Restore the dump with the image's `pg_restore`/`psql`. A `pg_dump -Fc`
   taken from PG16 restores cleanly into PG19; use `pg_restore --no-owner`
   when the source and target role names differ (verified with vector data
   intact and pgvector 0.8.7).
3. Run `npx prisma migrate deploy` (the entrypoint already does this on every
   boot) and verify the extension:
   `SELECT extversion FROM pg_extension WHERE extname = 'vector'` → `0.8.7`.
4. Restart the application programs (`supervisorctl start server collector
   widget`) or the container, and check `GET /api/health`.

PostgreSQL documents that a newer `pg_dump` can dump an older server, so the
enterprise backup pipeline remains compatible during a mixed-version
transition (a PG19 client against a PG16 server).

## PostgreSQL Major Upgrade (Compose and Coolify)

This runbook applies to the **Coolify Service template**, the **Coolify compose with plugins**,
the **standard compose**, and the **infra/dev compose**. Every
path now ships `pgvector/pgvector:0.8.7-pg19` with its data volume mounted at
`/var/lib/postgresql`. An existing PG16 data directory cannot be opened by
PG19: use this one-time logical dump/restore instead of changing only the image
tag or setting `PGDATA` to the old path.

Dumps and volume archives contain application data, secrets, and provider
credentials. Work in a controlled backup directory outside the repository,
restrict its access to the operator (directory mode `0700`, file mode `0600`),
and never commit or upload these artifacts. Delete the dump files after a
verified restore; delete the cold archive only when the old volume is retired.

### Before upgrading

1. While the old PG16 container is still running, record the database encoding
   and locale. A single-database dump does not carry `CREATE DATABASE`, so the
   target inherits these settings from the new cluster's first `initdb`.

   ```bash
   docker exec <old-pg> psql -U simmetricchat -d simmetricchat \
     -c "SELECT datname, datcollate, datctype, pg_encoding_to_char(encoding) FROM pg_database WHERE datname = 'simmetricchat';"
   ```

   If these values differ from the PG19 image defaults, add
   `POSTGRES_INITDB_ARGS` to the **postgres service's `environment:` block** in
   the selected Compose file or Coolify Service, and set it on the **first PG19
   boot only**, for example to `--encoding=UTF8 --locale=<old-lc_collate>`. The
   variable is not forwarded implicitly when present only in `.env` or the
   Coolify UI: Compose passes a variable to a container only when the service
   references it. Remove it after the first successful boot. A mismatch can
   change text index ordering; review collation-dependent indexes after the
   restore.

2. Dump the application database in custom format. Do not allocate a TTY: the
   binary stream must remain intact.

   ```bash
   docker exec <old-pg> pg_dump -U simmetricchat -d simmetricchat -Fc > simmetricchat-pg16.dump
   ```

3. Only when the source cluster has extra roles or grants beyond the
   application role, also dump roles/globals:

   ```bash
   docker exec <old-pg> pg_dumpall -U simmetricchat --globals-only > globals-pg16.sql
   ```

   Before using this file, create a filtered copy that omits the already-created
   `simmetricchat` role and any other objects already present in the new
   cluster. Restoring the unfiltered globals commonly fails with "role already
   exists".

4. Stop the application and old database cleanly, then take a cold copy of the
   old volume. Substitute the actual project-prefixed volume name; infra/dev
   uses its `pgdata-dev` volume instead.

   ```bash
   docker compose -f docker/docker-compose.yml stop
   docker run --rm -v <project>_pgdata:/from -v "<controlled-backup-dir>":/backup alpine tar czf /backup/pgdata-pg16.tgz -C /from .
   ```

   `<controlled-backup-dir>` is the absolute path created under step 4's
   outside-the-repository rule; never use `"$PWD"` from inside the repository
   as the backup destination.

5. Keep the old volume and the pre-upgrade dumps until the restore, application
   login, and health checks are verified. Do not delete or reinitialize the old
   volume as part of the upgrade.

### Restore into PostgreSQL 19

1. Edit the selected Compose file or Coolify Service so postgres uses
   `pgvector/pgvector:0.8.7-pg19`, mounts a **new empty volume** at
   `/var/lib/postgresql` (never the PG16 directory), and retains the shipped
   fail-closed entrypoint. Start only postgres and wait for it to become
   healthy. For the standard Compose path, after making that edit:

   ```bash
   docker compose -f docker/docker-compose.yml up -d postgres
   ```

2. If extra roles or grants are required, restore the filtered globals first.
   Review the resulting grants explicitly: the application-database restore
   below uses `--no-acl`, which does not recreate source ACLs.

   ```bash
   docker exec -i <new-pg> psql -U simmetricchat -d postgres --set ON_ERROR_STOP=on -f - < globals-pg16.filtered.sql
   ```

3. Restore the application dump. `--exit-on-error` is mandatory because the
   default restore behavior can continue past errors and leave a partial
   database that merely looks successful.

   ```bash
   docker exec -i <new-pg> pg_restore -U simmetricchat -d simmetricchat --no-owner --no-acl --exit-on-error < simmetricchat-pg16.dump
   ```

4. Verify that the `vector` extension is present at exactly 0.8.7. The pinned
   image supplies that version, and the baseline migration uses
   `CREATE EXTENSION IF NOT EXISTS "vector"` in
   [`00000000000000_init/migration.sql`](../packages/server/prisma/migrations/00000000000000_init/migration.sql).

   ```bash
   docker exec <new-pg> psql -U simmetricchat -d simmetricchat -c "SELECT extversion FROM pg_extension WHERE extname = 'vector';"
   ```

   The query must return `0.8.7`. Do not continue on a missing row or another
   version.

5. Run the additive migration chain from `packages/server`, or let the normal
   server entrypoint run it. The restored `_prisma_migrations` table makes the
   deploy idempotent; never use `prisma migrate dev` or `prisma migrate reset`
   on restored production data.

   ```bash
   prisma migrate deploy
   ```

6. Redeploy or start the remaining services, check `GET /api/health`, and sign
   in with an existing account. Exercise a chat or another database-backed
   workflow before treating the restore as complete. Only then remove the
   temporary dump files; retain the old volume and cold archive for the chosen
   rollback window.

### Coolify-managed volumes

A Coolify Service compose is a **copy** of the repository template, so updating
the repository does not update an existing Service. For an existing Service,
make the image tag `pgvector/pgvector:0.8.7-pg19`, the mount target
`/var/lib/postgresql`, and the new empty volume name **one atomic edit**, then
redeploy. A tag-only edit is not a valid upgrade. Run the same dump/restore
commands through the Coolify terminal, or use `docker exec` and `docker run`
on the Docker host with the Coolify-prefixed container and volume names. Keep
the old Coolify-managed volume until verification is complete.

### Downgrade is one-way

This upgrade is **one-way** in normal operation. Once PG19 has written to the
new cluster, returning to PG16 also requires a fresh dump from PG19 and a
restore into a new PG16 cluster; mounting the PG19 directory on PG16 is not a
rollback. Keep the pre-upgrade dump and old PG16 volume so rollback remains
possible.

## When Destructive is OK

Destructive Prisma migrations are acceptable only in the 4 cases below. All
other cases require an alternative design (additive, two-phase, or shadow table).

| # | Case | Required Action |
|---|------|-----------------|
| 1 | **Rollback of an erroneous change** — fix a wrong migration that was just merged | Hotfix PR with a `DROP`/`TRUNCATE` reversing the prior change. Tag both migrations in the PR description. |
| 2 | **Schema refactor with explicit consent** — e.g., rename a column, split a table | PR with at least one maintainer approval AND a runbook published in `docs/` describing the backfill/migration plan. |
| 3 | **Full reset for local/CI setup** — `prisma migrate reset` against a throwaway DB | Requires `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION="yes"` (or `"1"` / `"true"`) in the runtime environment. Never set in production. |
| 4 | **GDPR / right-to-be-forgotten** — delete a user's personal data on request | `DELETE` statement with user-id filter, plus an audit log entry recording the deletion (timestamp, user ID, operator). The audit log is the source of truth that the request was honored. |

For cases 1, 2, and 4, set the consent env var on the CI workflow
(see `## Tooling`) so the `migration-safety-check` job passes. For case 3,
the consent is read at the script invocation time, not at PR time.

## Developer Checklist

Before merging a PR that touches `packages/server/prisma/schema.prisma` or
`packages/server/prisma/migrations/`:

1. [ ] Run `pnpm db:migrate` locally and verify the generated `migration.sql`.
2. [ ] Verify the new SQL is additive: no `DROP TABLE`, no `DROP COLUMN`, no
`TRUNCATE`, no destructive `ALTER TABLE ... DROP`, and no `DELETE FROM`
(without a `WHERE` filter that targets a known row set). If any of these
appear, this checklist triggers a handoff to the cases in
`## When Destructive is OK`.
3. [ ] For `NOT NULL` columns added to a table with existing rows, confirm the
two-step pattern (nullable add → backfill → `SET NOT NULL`) is split across
at least two migrations.
4. [ ] Run `pnpm audit:migrations` and confirm `docs/MIGRATION_AUDIT.md` shows
the new migration as `additive` with `Operations: none`. Commit the updated
markdown in the same PR.
5. [ ] For `CREATE INDEX` on tables with > 1M rows, use
`CREATE INDEX CONCURRENTLY` (Prisma 7 supports this via the `migration.sql`
escape hatch when you need a zero-downtime index build).
6. [ ] For `FOREIGN KEY` changes, prefer `ADD CONSTRAINT` over
`DROP CONSTRAINT + ADD CONSTRAINT` — the latter is a destructive pattern
that requires explicit consent.
7. [ ] Confirm CI passes the `migration-safety-check` job. If the job fails
with a destructive-detection error, set `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION`
in the workflow env (only after the PR has explicit maintainer approval).
8. [ ] Verified no `TRUNCATE` on user-data tables (`users`, `documents`,
`chat_messages`, `workspaces`, `projects`). `TRUNCATE` is allowed only
for ephemeral/cache tables (e.g., `event_logs` after retention export).

## Tooling

- **Local audit script** — `pnpm audit:migrations` runs
`packages/server/scripts/audit-migrations.ts` and produces
`docs/MIGRATION_AUDIT.md` (committed) and `.migration-audit.json`
(gitignored sidecar, regenerated each run).
- **CI check** — the `migration-safety-check` job in
`.github/workflows/ci.yml` runs the same script on every PR. The job exits
0 when no destructive migrations are detected. When destructive migrations
are detected, the job exits 1 unless the workflow env var
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` is set to one of `yes`, `1`,
or `true` (case-insensitive, whitespace-trimmed). See the CI workflow
comments for the exact bash conditional.
- **Audit report** — `docs/MIGRATION_AUDIT.md` is the human-readable artifact.
Update it as part of the same PR that introduces the migration. The report
includes a per-migration table (Migration | Date | Type | Operations) and
a one-line summary (Total / Additive / Destructive counts).
- **This document** — `docs/MIGRATION_SAFETY.md` is the single source of truth
for what "safe" means. Update it in the same PR as any policy change.

#### Why these 3 consent values (`yes` / `1` / `true`)

The accepted values mirror the conventions used by Prisma's own tooling
(verified: `packages/server/jest.globalSetup.js:54` sets `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION="yes"` for `prisma migrate deploy` on the template test DB). Adding `1` and `true` covers the common boolean idioms operators paste into CI variable UIs.
The check is case-insensitive and whitespace-trimmed so accidental
leading/trailing spaces from the GitHub UI do not silently fail the gate.
Anything outside this set (including empty string and `"y"`) is treated as "consent not granted" and the job fails with a clear `::error::` annotation. Note that `"YES "` with a trailing space IS granted — `isConsentGranted()` in `packages/server/scripts/migrate-guard.ts:85` and `packages/server/scripts/migrate-reset-guard.ts:40` apply `.trim().toLowerCase()`, and the CI gate (`ci.yml:913`) trims via `xargs`, so `"YES "` becomes `"yes"`.

## Wrapper Scripts

Local pre-deploy guards that complement the CI gate — operators get a pre-apply
safety net before `prisma migrate deploy` and a consent gate before
`prisma migrate reset`. The wrappers are **additive** : the underlying
Prisma commands can still be called directly. The wrappers are guardrails, not
hard blocks — an operator who understands the risk can bypass them via the
override path documented below.

### db:migrate:guard

- **Command:** `pnpm db:migrate:guard` (or `pnpm --filter server db:migrate:guard`)
- **What it does:** Queries the `_prisma_migrations` table for the applied
migration set, diffs against the on-disk migration directories, classifies
each *pending* migration's `migration.sql` via the existing
`classifyMigration()` engine from `audit-migrations.ts` (5-pattern regex:
`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `ALTER TABLE ... DROP`, `DELETE FROM`),
and refuses to delegate if any pending migration is destructive (exit 1).
When all pending migrations are additive, it delegates to
`prisma migrate deploy` via `execFileSync` (array args, no shell).
- **Override path :** Set
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes` (or `1` / `true`,
case-insensitive, trimmed) in the environment. The guard logs a warning
(`[migrate-guard] CONSENT GRANTED — proceeding with N destructive
migration(s). Data loss possible.`) and proceeds to `prisma migrate deploy`.
This is the **same** env var used by the CI gate and `jest.globalSetup.js` —
no new consent mechanism.
- **When to use:** Before any `prisma migrate deploy` in production or shared
environments. Replaces direct `prisma migrate deploy` for safety. The
existing `pnpm db:migrate` (`prisma migrate dev`, interactive) is unchanged
and remains the dev-loop command.

### db:migrate:reset:guard

- **Command:** `pnpm db:migrate:reset:guard` (or
`pnpm db:migrate:reset:guard --force-accept-data-loss`)
- **What it does:** Checks for the `PRISMA_MIGRATE_RESET_CONFIRM` env var OR
the `--force-accept-data-loss` CLI flag (parsed via `commander`). Without
either, it refuses with exit 1 and a data-loss warning. With either, it
delegates to `prisma migrate reset` (passing
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes` in the child env so Prisma's
own prompt doesn't block).
- **Env var:** `PRISMA_MIGRATE_RESET_CONFIRM=yes` (or `1` / `true`,
case-insensitive, trimmed). This is a **separate** env var from the deploy
guard override — see [Env Var Reference](#env-var-reference) below. `migrate
reset` drops the entire database, which is a different level of danger than a
single destructive migration.
- **CLI flag:** `--force-accept-data-loss` (via `commander`, same effect as the
env var).
- **When to use:** Instead of direct `prisma migrate reset`. **Never in
production.** The reset guard is for local/CI throwaway databases (case 3
below).

### Override Runbook for Genuinely-Needed Destructive Migrations

The 4 acceptable cases for destructive migrations are defined in
[`## When Destructive is OK`](#when-destructive-is-ok) above. This section
gives the exact command sequence for each case using the wrappers.

| # | Case | Command |
|---|------|---------|
| 1 | **Rollback of an erroneous change** — hotfix reversing a just-merged wrong migration | `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes pnpm db:migrate:guard` |
| 2 | **Schema refactor with explicit consent** — rename a column, split a table | `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes pnpm db:migrate:guard` (requires ≥1 maintainer approval AND a runbook published in `docs/`) |
| 3 | **Full reset for local/CI setup** — throwaway DB | `PRISMA_MIGRATE_RESET_CONFIRM=yes pnpm db:migrate:reset:guard` (or `pnpm db:migrate:reset:guard --force-accept-data-loss`) |
| 4 | **GDPR / right-to-be-forgotten** — delete a user's personal data | `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes pnpm db:migrate:guard` (the `DELETE FROM <table> WHERE <filter>` is classified destructive by the 5-pattern regex — use the deploy guard override) |

> **Note (D-01, T-102-04):** The wrapper is additive. `prisma migrate deploy`
> and `prisma migrate reset` can still be called directly. The wrapper is a
> guardrail, not a hard block. Operators who bypass the wrapper entirely are
> responsible for the consequences — the CI gate (`migration-safety-check`
> job) remains the PR-time backstop.

### Env Var Reference

Two distinct consent env vars exist. Setting one does **not** satisfy the
other (Pitfall 5 — operator confusion from similar names).

| Env Var | Used By | Purpose | Accepted Values |
|---------|---------|---------|-----------------|
| `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` | `db:migrate:guard` (override) + CI gate (`migration-safety-check` job) + `jest.globalSetup.js` | Allow destructive migrations through the deploy guard / CI gate / test reset | `yes` / `1` / `true` (case-insensitive, whitespace-trimmed) |
| `PRISMA_MIGRATE_RESET_CONFIRM` | `db:migrate:reset:guard` only | Allow `prisma migrate reset` through the reset guard | `yes` / `1` / `true` (case-insensitive, whitespace-trimmed) |

Common mistake: setting `PRISMA_MIGRATE_RESET_CONFIRM=yes` and expecting
`db:migrate:guard` to allow a destructive migration through — it won't. That
requires `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes`. The two gates are
intentionally separate (D-02 vs D-03): `migrate reset` drops the entire
database, while a destructive migration drops specific tables/columns.


## Re-baseline Runbook

> When the 25-migration chain was squashed into a single
> `00000000000000_init` baseline, already-deployed databases
> (production, staging, shared dev) still carry the 25 old rows in their
> `_prisma_migrations` table. This runbook reconciles those DBs to the
> squashed baseline **without data loss**. Fresh DBs are unaffected — they
> get the squashed baseline directly via `prisma migrate deploy`.

### Pre-flight (mandatory)

Back up the deployed DB before any reconciliation. The data backup is the
rollback path if the squash is rejected.

```bash
pg_dump --schema-only --no-owner <DATABASE_URL> > /tmp/schema-backup.sql
pg_dump --data-only --no-owner <DATABASE_URL> > /tmp/data-backup.sql
```

### Step 1 — Mark the squashed baseline as applied

```bash
PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION=yes \
npx prisma migrate resolve --applied 00000000000000_init
```

This inserts a row into `_prisma_migrations` with the correct checksum
(computed by Prisma from `migration.sql` content) **WITHOUT running the
migration SQL** (the schema is already there). Per Prisma's design,
`migrate resolve` is metadata-only — it does NOT execute migration SQL.

**D-02 AMENDMENT NOTE (REQUIRED manual step follows):** `migrate resolve
--applied` by design does NOT execute migration SQL — and the squashed
baseline `00000000000000_init/migration.sql` is **schema-only** (it contains
no `UPDATE`/`INSERT`/`DELETE` at all), so there is no backfill statement in it
to execute in the first place. The deployed DB therefore ends up with the new
`searchVector` columns but no values. The operator MUST perform the manual
backfill in Step 3 below. This is an explicit deviation from D-02's
"gets the backfill in the same migration" wording — surfaced and
re-acknowledged before execution.

### Step 2 — Clean up old _prisma_migrations rows

`migrate resolve` does NOT delete old rows. Remove the 24 old
`_prisma_migrations` rows manually:

```bash
psql <DATABASE_URL> -c "DELETE FROM _prisma_migrations WHERE migration_name != '00000000000000_init';"
```

After this, `_prisma_migrations` has exactly 1 row.

### Step 3 — Backfill searchVector on existing rows (REQUIRED manual step — D-02 amendment)

The squashed baseline is schema-only, so it carries no backfill UPDATE for
either path: a fresh DB gets empty `searchVector` columns that the app fills
as documents are written or re-indexed. For deployed DBs, run the backfill
manually:

```bash
psql <DATABASE_URL> -c 'UPDATE "archive_pages" SET "searchVector" = to_tsvector(\'english\', "bodyText") WHERE "deletedAt" IS NULL AND "searchVector" IS NULL;'
```

This is idempotent (the `WHERE "searchVector" IS NULL` guard skips rows
already backfilled) — safe to run multiple times. **Skipping this step
leaves `archive_pages.searchVector` NULL on pre-existing rows — full-text
search will not find them. This step is REQUIRED, not optional.**

### Step 4 — Verify

```bash
npx prisma migrate status
```

Reports no pending migrations and no drift. Confirm:

```bash
psql <DATABASE_URL> -c 'SELECT count(*) FROM _prisma_migrations;'
```

Returns `1`.

### Data-preservation guarantee

The squash produces the same schema as the 25-migration chain (verified via
`prisma migrate diff --from-config-datasource --to-schema` in —
zero diff). No columns or tables are added/removed/renamed. Business data
(users, chats, documents, workspaces, etc.) is untouched — only the
`_prisma_migrations` metadata table is reconciled.

### Rollback path (if the squash is rejected)

Restore from the pre-flight backup:

```bash
psql --single-transaction -f /tmp/schema-backup.sql <DATABASE_URL>
psql -f /tmp/data-backup.sql <DATABASE_URL>
```

Then revert the code to the pre-squash commit (the 25 old migration folders
are restored via `git revert`). The `_prisma_migrations` table is restored
to its 24-row state from the schema backup.

### When to use

Any deployed DB (production, staging, shared dev) that has the 25-migration
history and needs to be reconciled to the squashed baseline. Not needed for
fresh DBs (they get the squashed baseline directly via `migrate deploy`).


## Restore Safety

> introduces the restore flow. The safety semantics below are
> non-negotiable: every restore either succeeds in full, or rolls back in
> full (within the limits of the rollback capability).

### Safety Backup

Before any restore is applied, a safety backup of the current state is created
automatically. The safety backup is a full backup (DB dump + file copy) using
the same pipeline as a regular backup.

- **Location:** `storage/backups/pre-restore-safety/{safetyId}.zip`
- **Retention:** local only, manual cleanup. Cleanup automation is a TODO.
- **Mandatory:** if the safety backup fails, the restore is aborted and
`executeRestore` returns `{ status: "failed", error }` with the underlying
error message . The failure is caught inside `executeRestore`
(the enterprise plugin's restore service), so the route returns the result
body as-is rather than HTTP 500; the service returns `status: "failed"`.
<!-- VERIFY: restore failure handling lives in the private sibling repo — simmetric-enterprise/src/services/restoreService.ts:585-624 (executeRestore catch) and :615 (status "failed"); simmetric-enterprise/src/routes/restore.ts:224 (res.json(result)). Not verifiable from this repository alone. -->

### Rollback

If the restore fails AFTER the safety backup has been created, the restore
service attempts automatic rollback:

1. The DB is restored from the safety backup's `dbdump.sql` via `psql --single-transaction`.
2. Files are NOT rolled back automatically (would require additional
cross-volume copy). A warning is logged. The operator must restore files
manually if the partial state is unacceptable.

If the rollback itself fails, the error is logged at `[restore] Rollback FAILED`
and no email notification is sent — the failure log entry is the only signal,
so the operator must check the logs for manual intervention (the backup-failure
email notification, BACK-06, is not wired into the restore rollback path).

### Atomicity Guarantees

- **DB restore** uses `psql --single-transaction --set ON_ERROR_STOP=on`.
Either every statement in the dump applies, or none of them do.
- **File restore** is not atomic. A failure mid-copy leaves a partial state
on disk. Operators should treat file restore as "best effort" and verify
the result before resuming operations.

### Path Traversal Defense

Every entry extracted from a restore ZIP is validated against the staging
directory using:

```ts
const realpathStaging = fs.realpathSync(stagingDir);
const resolved = path.resolve(realpathStaging, entryPath);
const stagingNorm = realpathStaging + path.sep;
if (!resolved.startsWith(stagingNorm) && resolved !== realpathStaging) {
throw new Error(`Path traversal detected: ${entryPath}`);
}
```

A restore ZIP that contains a `../` entry aborts the extraction promise with
this error . Because extraction is streaming (`yauzl` `lazyEntries` mode)
with per-entry validation, entries processed before the offending one are
already written to disk — the ZIP is partially extracted, not untouched.

### Restore from Email

The Email destination's `download` method is intentionally a
`NotImplementedError` . <!-- VERIFY: implemented in the private sibling repo at simmetric-enterprise/src/services/backup/providers/email.ts:66-67 (throw new NotImplementedError("download")) — not verifiable from this repository alone. --> The restore routes return:

```
400 { error: "Restore from email destination is not supported. Use a different destination for restore." }
```

Operators who need to restore from an email backup must download the
attachment manually, place it in a `local` or `s3` destination, and run
the restore from there.

## Decisions Reference

| Decision | Description |
|----------|-------------|
| D-17 | Safety backup is automatic and mandatory before every restore |
| D-18 | Safety backup stays local (not uploaded to remote destination) |
| D-19 | If safety backup fails, the restore is aborted |
| D-20 | Automatic rollback from safety backup on post-safety restore failure |
| D-22 | Path-traversal validation on every ZIP entry before extraction |

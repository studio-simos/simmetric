# Multi-Instance Scaling Guide

Operator guide for deploying **Simmetric Chat** in a horizontally scaled
(multi-instance) configuration behind a load balancer. This document closes
the v1.4 milestone "Horizontal Scale — Redis Layer Completion" (,
requirement CC-03) and ties together the six implementation phases 161-166.

> **Single-instance?** This guide focuses on the **multi-instance** (N server
> processes behind a load balancer) topology. For single-container,
> multi-container Docker Compose, and air-gapped deployments, see
> [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md). Everything in this guide that is
> described as "degrades to single-instance" is the single-instance default —
> multi-instance is the opt-in that requires the extras documented here.

This is the **only operator surface** for multi-instance deployment. The
runtime code paths (Redis clients, pg-boss, SSE relay, rate-limit stores,
redlock, ENCRYPTION_KEY, HMAC API keys) are all wired in the server source
and are **not** configurable through this document — this guide tells you
which env vars to set and which behaviours change when you do.

---

## 1. Topology

```
┌────────────────────┐
│ Load Balancer │ (any HTTP LB; sticky sessions
│ (HTTP, TLS term) │ NOT required — see §1.1)
└─────────┬──────────┘
┌──────────────────┼──────────────────┐
▼ ▼ ▼
┌────────────┐ ┌────────────┐ ┌────────────┐
│ Server 1 │ │ Server 2 │ … │ Server N │ (N identical
│ :3000 │ │ :3000 │ │ :3000 │ instances of
└─────┬──────┘ └─────┬──────┘ └─────┬──────┘ packages/server)
│ │ │
│ (each instance runs the same code; state is externalised)
│ │ │
┌──────┴──────────────────┴──────────────────┴──────┐
│ │
▼ ▼
┌──────────────────┐ ┌──────────────────┐
│ Shared Postgres │ (app data + `pgboss` schema │ Shared Redis │
│ + pgvector │ — see §3) │ (optional but │
└──────────────────┘ │ required for │
│ multi-instance │
│ — see §2) │
└──────────────────┘
```

Each server instance is **identical and stateless from the load balancer's
perspective** — any instance can serve any request. State that would
otherwise live in process memory is externalised:

| Concern | Where it lives | Single-instance fallback |
|---------|-----------------|--------------------------|
| JWT sessions | stateless JWT (no server-side session store) | n/a |
| Rate-limit counters | Redis (if `REDIS_URL` set) | per-process `Map` |
| JWT `jti` revocation list | Redis (written by `POST /api/auth/logout`) | none — the write is not performed and the response reports `redis-unavailable` (token stays valid until JWT exp) |
| SSE fan-out (cross-instance) | Redis pub/sub relay | in-process only (no relay) |
| Chat stop (cross-instance) | Redis pub/sub `run:abort:*` | in-process abort only — a stop routed to another replica is a 404 |
| Connector ownership | Redis lease `poll:connector:*` (Telegram) and `gateway:connector:*` (Discord) | every replica polls every connector and opens every gateway session (duplicate `getUpdates`, racing offsets, every DM answered twice) |
| Distributed locks (wiki pages, connector sessions, MCP token refresh) | Redis `redlock` | the lock is skipped and the body runs locally |
| Instance-license convergence | Redis version key + 30s probe | in-process only — a license change reaches the replica that served the admin request |
| Auth/config caches | Redis | none — falls through to a DB query per read |
| Background jobs | Postgres `pgboss` schema | none — schedulers offline when pg-boss unavailable (no fallback timer) |

### 1.1 Sticky sessions are NOT required

The server is **stateless** for HTTP/REST: every request is authenticated by
the JWT in the cookie/Authorization header, validated against the
symmetric signing key (`JWT_SECRET`, HS256). There is no server-side session map
that pins a client to one instance.

For **SSE** connections, the client holds a long-lived connection to the
specific instance that accepted it. A client connected to instance B will
still receive events emitted on instance A because the SSE fan-out relays
them through Redis pub/sub ( proved this end-to-end with a
mock-based two-instance simulation). You do **not** need to pin a client to
one instance for SSE to work — but if your load balancer offers
least-connections routing for the SSE path, that is the most efficient choice
(long-lived connections should be balanced by open-connection count, not
round-robin).

The MCP transport needs no affinity either. `POST /api/mcp/mcp` is Streamable
HTTP in stateless mode (`sessionIdGenerator` disabled, `enableJsonResponse`):
each request is self-contained, no `Mcp-Session-Id` is issued, and any
instance can serve any request. There is no server-side MCP session state to
pin — a load balancer may use plain round-robin.

### 1.2 Instance count

Start with 2 instances and scale horizontally as load requires. There is no
hard upper bound; the Postgres connection pools (Prisma's driver-adapter pool plus
pg-boss's own `pg.Pool`, managed separately) are the practical limiter — each instance opens a bounded pool, so
sizing `DATABASE_URL`'s pool and the Postgres `max_connections` against
`N` is the operator's responsibility.

---

## 2. `REDIS_URL` requirement (optional but required for multi-instance)

`REDIS_URL` is **optional** by design — `packages/server/AGENTS.md` states
explicitly: *"don't make Redis required."* The server boots and serves
requests with or without it. **Multi-instance, however, REQUIRES `REDIS_URL`
to be set on every instance**, because nine consumers otherwise silently
fall back to a per-process state that diverges across instances.

### The nine Redis consumers

| Consumer | What it does with Redis | Multi-instance failure mode if `REDIS_URL` absent |
|----------|-------------------------|---------------------------------------------------|
| **Rate-limit stores** (`rateLimit` middleware) | Stores hit counters in Redis so all instances see the same window | Each instance counts independently → effective rate limit is `N × limit` |
| **JWT `jti` revocation** (`authMiddleware`, written by `POST /api/auth/logout`) | Logout writes the caller's `jti` with its remaining TTL; every instance checks the revocation list in Redis | Logout reports `{ revoked: false, reason: "redis-unavailable" }` instead of claiming success, and the token stays valid until its JWT exp — a token revoked on instance A would otherwise be valid on instance B anyway |
| **SSE pub/sub fan-out** (`publishSSEEvent` + `setupSSESubscriber` in `routes/chat.ts`) | Publishes SSE events to a Redis channel; every instance subscribes and re-emits to its own SSE clients | A client on instance B never sees an event emitted on instance A ( SF-01 regression) |
| **Chat stop bus** (`activeRunRegistry`) | The stop route publishes `run:abort:<chatId>`; every instance subscribes to the pattern and the one holding the run aborts it | A stop only aborts a run on the instance that served the stream: a stop routed elsewhere finds no local run and answers 404 while the generation keeps running |
| **Cache invalidation bus** (`cacheInvalidationBus`, published by `dlpPatternService` and `widgetOriginAllowlistService`) | A DLP-pattern write and a widget write publish `{ "topic": "dlp-patterns" }` / `{ "topic": "widget-origins" }` on the `cache:invalidate` channel; every instance subscribes and drops the matching per-process cache, so the next scan or request reloads from Postgres | Each instance keeps its per-process cache until its TTL — up to 5 min for DLP patterns (a newly added pattern is not enforced on peers, so data that should be redacted is not) and 60 s for the widget-origin union (a removed origin stays allowed) |
| **Connector lease** (`connectorLease`: `connectorPoller`, `discordGateway`) | One Lua round trip per connector that either renews this replica's lease or takes a free one — `poll:connector:<id>` for the Telegram poller, `gateway:connector:<id>` for the Discord gateway — so exactly one replica drives each connector | Every replica polls every connector (duplicate long-polls, racing offset advances, health counters fighting) and every replica opens a Discord gateway session (each DM answered twice, identify budget spent twice) |
| **`redlock`** (`withExclusiveLock`; `withDistributedLock` is now exercised only by `scripts/smoke-multi-instance.ts` and its unit tests) | Acquires a cross-instance mutex for the write-path locks (one archive repository via `withPageLock`, one connector session via `withSessionLock`, one MCP OAuth refresh at a time via `mcpRefreshCoordination`). The reaper schedulers no longer use it — they are pg-boss cron jobs whose dedup is the queue's job. | The lock is a no-op → the write-path locks lose their cross-replica exclusion, so two replicas can interleave a wiki page's file write + git commit, or both read the same `messageCount` and overshoot a connector session's daily limit. The 7 migrated reapers do not double-execute without Redis (pg-boss dedup), and the 2 non-migrated pollers dedup via DB-level claim, not a lock wrap |
| **Instance-license convergence** (`licenseConvergence`) | A version key (`license:instance:version`) written by the admin license route; each replica probes it every 30s and re-derives its cached license when it moved | An admin's license paste/clear applies only to the replica that served the request — peers keep their boot-time license until restarted |
| **Auth/config caches** (`getSetting`/`getAllSettings`, user/role caches) | Shares the cached config blob across instances | Without Redis there is no cache — every read is a DB query (Postgres read amplification) |

#### Per-cache freshness

| Cache | With `REDIS_URL` | Without it |
|-------|------------------|------------|
| DLP patterns (`dlpPatternService`, rows + compiled regex) | immediate across replicas via `cache:invalidate`; peers reload on the next scan | 5 min TTL |
| Widget-origin union (`widgetOriginAllowlistService`) | immediate across replicas via `cache:invalidate`; peers reload on the next request | 60 s TTL |
| Model pricing (`modelPricingService`) | 5 min TTL, not invalidation-wired | 5 min TTL |
| OCR model catalog (`routes/ocr.ts`) | 60 s TTL, not invalidation-wired | 60 s TTL |
| Widget config cache (`packages/widget/src/services/widgetConfigCache.ts`) | the payload lives under a Redis key and widget writes push a cache-bust to the widget service, but the 5-min in-process layer is still node-local | 5 min TTL |

Pub/sub is fire-and-forget — a message published while a subscriber is
reconnecting (or before a replica has served its first cached read) is lost,
so the TTL remains the correctness fallback, and ioredis re-subscribes
automatically after a reconnect.

**Setting `REDIS_URL`:** point every instance at the same Redis instance (or
Redis cluster / sentinel). The clients use `ioredis` and accept any
`redis://` or `rediss://` (TLS) URL.

```bash
# root .env (the single runtime config)
REDIS_URL=redis://redis-host:6379
# TLS:
# REDIS_URL=rediss://redis-host:6379
```

Restart the server after changing env (`pnpm dev` re-reads env on boot. Note the
precedence is per-key: the six `ALWAYS_READONLY` infra keys are ENV-authoritative,
while every other key resolves DB > ENV > default — see §Environment variable
reference).

### Lock acquisition order

The write-path locks form one nestable pair, not a chain:

| Position | Namespace | Taken by |
|----------|-----------|----------|
| outer | `connector:session` | `withSessionLock` in `services/connectors/messageRouter.ts` — one message pipeline per connector session |
| inner | `mcp:refresh` | reached from a connector turn's MCP tool call that hits a 401: `withConnectionLock` → `withMcpRefreshLock` |
| unranked | `wiki:repo` | independent; never nests with either |

Earlier wording (and the D-12 decision text) listed the order as
"wiki → MCP refresh → session". That described a **conceptual risk hierarchy**,
not acquisition order: the wiki lock is taken on its own path and never
encloses a connector turn, and `connector:session` is acquired BEFORE the
refresh. Asserting the literal sequence would fire on every legitimate
connector turn that refreshes a token. `services/distributedLock.ts` therefore
ranks only `connector:session` (0) and `mcp:refresh` (1), leaves `wiki:repo`
unranked, and logs `held → next` when an acquisition inverts or repeats that
order.

The assertion is **development- and test-only** (`NODE_ENV !== "production"`).
In production it costs one boolean check per acquisition and allocates no
tracking state.

### What a lock site does: posture × availability

Every `withExclusiveLock` call site declares two orthogonal axes: `posture`
governs PROVEN contention, `onUnavailable` governs a configured-but-no-lease
outage. Neither axis decides the other.

| Condition | Declared choice | Outcome |
|-----------|-----------------|---------|
| A peer provably holds the lease (contention) | `posture: "fail-closed"` | 409 `lock_busy` (`DistributedLockBusyError`) |
| A peer provably holds the lease (contention) | `posture: "run-local"` | runs locally |
| `REDIS_URL` set, no lease available (unreachable) | `onUnavailable: "fail"` | 503 `lock_unavailable` (`LockUnavailableError`) |
| `REDIS_URL` set, no lease available (unreachable) | `onUnavailable: "run"` | runs locally |
| `REDIS_URL` unset (single-instance) | either | always runs locally — `onUnavailable` does not apply |

Current call sites: wiki archive writes `fail-closed`/`fail`, MCP OAuth refresh
`fail-closed`/`fail`, connector session `run-local`/`run`.

### What "degrades to single-instance" means in practice

If you run **one** instance without `REDIS_URL`: the server boots, REST and
SSE both work (SSE just doesn't relay — there's nowhere to relay to), jobs
run in-process, rate-limits are per-process, caches are per-process. This is
the single-instance default and is fully supported. The "degradation" is
only a correctness problem when N > 1.

---

## 3. pg-boss Postgres dependency (-165)

The job queue is **pg-boss**, backed by the **same Postgres** you already run
for app data. pg-boss auto-creates a `pgboss` schema on `start()` and uses
it for job state. **No new database is required** — Postgres is already a
hard dependency of the server.

### What migrated in 

Seven `setInterval`-based schedulers were migrated to pg-boss scheduled jobs:

1. `archiveConsistencyService`
2. `synthesisReaperJob`
3. `vectorCleanupJob`
4. `mcpHealthCheckJob`
5. `mcpReaperJob`
6. `chatMessageReaperJob`
7. `uploadDraftReaperJob`

pg-boss provides **distributed job dedup** — when N instances all reach the
scheduled fire time, exactly one instance picks up the job; the others skip
on contention. This is the permanent replacement for the interim
`withDistributedLock` wrap (the lock-wrap was removed in once
pg-boss dedup superseded it — Q-03).

### Boot + shutdown

- **Boot:** pg-boss is initialized at server boot via the singleton
`jobQueue.ts` with its own `pg.Pool` from `DATABASE_URL`
(separate from the Prisma adapter's pool). `start()`
auto-creates the `pgboss` schema if absent.
- **Shutdown:** pg-boss graceful shutdown (`stopJobQueue()`) is wired into
the server's graceful-shutdown sequence (Q-04) — in-flight jobs are drained
(4.5s pg-boss grace timeout) before `prisma.$disconnect()`, and the entire
shutdown sequence runs under a single 5s outer `Promise.race` cap
(`packages/server/src/services/shutdownSequence.ts`, whose `gracefulShutdown`
is imported by `packages/server/src/index.ts`).

### Graceful degradation (Q-05)

Three cases, and they behave differently. The shared rule is that the queue
must never be the reason a boot fails or a process dies.

- **Postgres unreachable at boot.** The Prisma connect guard runs first and
  exits the process, so the server does **not** boot degraded: the
  orchestrator restarts it and the queue comes up with it. `startJobQueue()`
  deliberately sits outside that guard, so a *queue-specific* failure can
  never reach `process.exit`.
- **Postgres goes down mid-run.** pg-boss's own pool retries internally; jobs
  are delayed, not lost.
- **pg-boss cannot start for a non-connection reason** (a corrupted `pgboss`
  schema, missing privileges). The error is logged and the queue stays `null`
  for the lifetime of the process: `startJobQueue()` latches on the first
  attempt and is not retried, so every scheduler logs "offline" and returns,
  and the remedy is a restart. The queue-table self-heal runs **before** the
  start for exactly this reason — repairing after it would leave the queue
  offline on a process that had already failed to start it.

---

## 4. SCALE-03: API-key HMAC migration

The API-key verification path was rewritten from a bcrypt-loop lookup
(`api_keys.hashedKey` + `findMany({prefix})` + `bcrypt.compare`, capped at
`take: 10`) to a keyed-HMAC O(1) digest lookup
(`api_keys.key_hash` + `findUnique({key_hash})`).

**This is a breaking, irreversible migration** — it is the ONE documented
additive-only exception (CC-02; case #2 of
[`docs/MIGRATION_SAFETY.md`](./MIGRATION_SAFETY.md): "Schema refactor with
explicit consent"). The current `docs/MIGRATION_AUDIT.md` reports 74
migrations, **74 additive and 0 destructive** — `key_hash` (and the unique
index on it) ships in `00000000000000_init`, so no destructive auth-migration
remains in the tree. The CI `migration-safety-check` job still blocks any PR
that introduces a destructive change unless
`PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` is set.

**Operator action required:** bcrypt hashes **cannot** be converted to
HMAC-SHA256 digests (different algorithms — bcrypt is adaptive-cost + salted;
HMAC is deterministic + keyed). All existing `api_keys` rows are
invalidated. Only admin-created API keys require manual re-issue after
deploying the migration — the widget service-account key is re-seeded
automatically on the next server boot, and the collector authenticates with
`COLLECTOR_SECRET` (not `api_keys`), so it needs no re-issue.

**Full operator runbook:** [`docs/API_KEY_MIGRATION.md`](./API_KEY_MIGRATION.md)

This is multi-instance relevant because the O(1) lookup is what makes API-key
auth cheap enough to run on every request across every instance without a
shared cache — the constant-time HMAC digest comparison has no
`take`-cap and no per-instance bcrypt CPU cost.

---

## 5. SCALE-02: `ENCRYPTION_KEY` hard-default

The at-rest encryption key (`ENCRYPTION_KEY`, AES-256-GCM, 32 bytes) is
**required in production** (`NODE_ENV=production`). The server now FAILS
LOUD at boot (`logger.error` + `process.exit(1)`) when `ENCRYPTION_KEY` is
unset in production — it no longer boots with the legacy
`scryptSync(JWT_SECRET)` fallback. The failure message names
`ENCRYPTION_KEY`, shows `openssl rand -base64 32`, and points operators to
the rotation runbook.

**Why this matters for multi-instance:** the old `scryptSync(JWT_SECRET)`
fallback silently coupled data-at-rest encryption-key rotation to
JWT_SECRET rotation — rotating `JWT_SECRET` would silently invalidate
every encrypted blob in the database. In a multi-instance deployment, that
is a fleet-wide brick. The hard-default removes that coupling: rotate
`JWT_SECRET` (cheap — just re-issues auth tokens) without touching
`ENCRYPTION_KEY` (expensive — requires the rotation runbook).

**Dev/test preserves the scrypt fallback** (`NODE_ENV !== "production"`)
for convenience — no `ENCRYPTION_KEY` needed locally.

**Full operator runbook (generation, rotation, rollback, pre-upgrade
checklist for the cutover):**
[`docs/ENCRYPTION_KEY_ROTATION.md`](./ENCRYPTION_KEY_ROTATION.md)

```bash
# root .env (the single runtime config)
ENCRYPTION_KEY=$(openssl rand -base64 32)
```

Set the **same** `ENCRYPTION_KEY` on every instance — any instance that
cannot decrypt a blob will fail to read encrypted data (settings, SSO
secrets, etc.). The key is read once at boot and held in memory.

---

## 6. Non-migrated 10s pollers (in-process)

Two latency-sensitive pollers **intentionally stayed on `setInterval`** in
and were NOT migrated to pg-boss:

| Poller | Interval | Why it stayed |
|--------|----------|---------------|
| **OCR pipeline reaper** | 10s | Latency-sensitive — picks up OCR jobs and runs the pipeline in-process (`ocr/ocrStages.ts`), no collector round-trip. pg-boss cron's minimum granularity is 1 minute, which would make OCR pickup 6× slower. |
| **Synthesis pipeline reaper** | 10s | Latency-sensitive — same rationale for the synthesis pipeline. |

Migrating these would require either a 1-minute cron (6× slower pickup) or
a non-cron pg-boss pattern (`send()` with a short defer), neither of which
justified the change in v1.4. Deferred to a future phase if latency
requirements change.

### Multi-instance behaviour of these pollers

These pollers run **per-instance**. Because they are idempotent
reaper-style cycles (claim-pending-job-then-dispatch, not
execute-the-same-job), the absence of cross-instance dedup is acceptable —
if two instances both pick up the same pending OCR job within the same 10s
window, the second run is a no-op: the job row is already claimed in Postgres and
the pipeline short-circuits on a completed job.
in-flight). This is the documented trade-off: lower latency at the cost of
occasional redundant dispatches, which are cheap to absorb.

Neither poller uses a `withDistributedLock` wrap — the lock-wrap
was removed in . Instead both dedup at the database level: the OCR
poller claims jobs with an atomic `updateMany` PENDING→PROCESSING count
check, and the synthesis poller claims with `SELECT ... FOR UPDATE SKIP
LOCKED` — concurrent instances cannot double-claim the same job, so a redundant
poll finds nothing to do.

---

## 7. Graceful degradation

The server is designed to boot and serve requests even when its
optional dependencies are unavailable. There are two degradation
scenarios operators should understand.

### 7.1 `REDIS_URL` absent or Redis unreachable

These are two different failures and the lock call sites treat them
differently. "Absent" means the deployment is single-instance by declaration;
"configured but unreachable" means the replicas expect coordination and
Redis is not answering.

#### Redis absent (`REDIS_URL` unset)

| Behaviour | Status |
|-----------|--------|
| Server boots | ✅ normal |
| REST API | ✅ normal |
| SSE (clients on THIS instance) | ✅ normal — events emit to local clients |
| SSE (cross-instance fan-out) | ❌ events emitted on this instance do NOT reach clients on other instances |
| Rate-limiting | ⚠️ per-process (effective limit = N × configured limit) |
| JWT `jti` revocation | ⚠️ `POST /api/auth/logout` answers `{ revoked: false, reason: "redis-unavailable" }`; the token stays valid until its JWT exp (per-process revocation) |
| Chat stop (cross-instance) | ⚠️ `POST /:workspaceId/chat/:chatId/stop` answers 404 when the run lives on another instance — the run is only abortable where it runs |
| Cache invalidation (DLP patterns, widget origins) | ⚠️ per-process TTL only: a write on this instance reaches peers after up to 5 min (DLP patterns) / 60 s (widget-origin union) |
| Reaper locks | ⚠️ no-op (reapers run per-instance; pg-boss still dedups the 7 migrated jobs) |
| Wiki page / connector session locks | ⚠️ per-process only: the page write and the session turn run locally, so two replicas editing one page can interleave their git commit and a burst on two replicas can overshoot a session's daily limit |
| MCP OAuth refresh | ⚠️ per-process only: two replicas can present the same refresh token, and a provider that rotates tokens then invalidates the loser's freshly stored blob (re-authorize needed) |
| Connector poll ownership / gateway sessions | ⚠️ every replica polls every connector and holds a gateway client for it — duplicate long-polls, racing offset advances, conflicting health counters, and every Discord DM answered twice |
| Instance license | ⚠️ an admin's `PUT`/`DELETE /api/license/instance` applies in-process only; other replicas keep their boot-time tier/limits until restart |
| Auth/config caches | ⚠️ no cache — plain DB query per read (higher Postgres read amplification) |

**Recommendation:** for any deployment with N > 1, set `REDIS_URL`. Running
multi-instance without Redis is *possible* but silently degrades several
guarantees (rate-limiting, revocation, cross-instance SSE, cache
invalidation). The boot log
warns whenever `NODE_ENV=production` + `REDIS_URL` unset (DR-04, ;
no multi-instance detection — a single-instance prod server gets the same
warning) — heed that warning.

#### Redis configured but unreachable

Redis is declared but no lease can be obtained, and no peer is provably doing
anything. Each `withExclusiveLock` call site applies its declared
`onUnavailable` policy (see §2, "What a lock site does"), so the lock behaviour
differs from the absent case above:

| Behaviour | Status |
|-----------|--------|
| Wiki archive writes (`withPageLock`, `fail-closed` + `onUnavailable: "fail"`) | ❌ `503 lock_unavailable` with `Retry-After` — the edit is refused instead of being written unsynchronized |
| MCP OAuth refresh (`withMcpRefreshLock`, `fail-closed` + `onUnavailable: "fail"`) | ❌ `503 lock_unavailable` with `Retry-After` — no refresh is attempted; the connection keeps its existing token |
| Connector session turns (`withSessionLock`, `run-local` + `onUnavailable: "run"`) | ⚠️ the turn still runs locally, exactly as with Redis absent |
| Every other consumer (rate limiting, revocation, SSE relay, caches, leases) | as in the absent case above — the cross-replica channel is unusable either way |

**This is a deliberate availability regression, limited to the fail-closed
call sites.** A Redis outage now refuses the two writes whose concurrent
execution destroys state (a wiki page's file write plus git commit, a rotating
OAuth credential) rather than silently running them unsynchronized.

### 7.2 Postgres unavailable (or `pgboss` schema inaccessible)

| Behaviour | Status |
|-----------|--------|
| Server boots | ❌ a boot-time outage exits the process — the Prisma connect guard runs before the queue is started; the orchestrator restarts it and the queue comes up with it. Only a **queue-specific** failure past that guard degrades instead of exiting |
| REST API (requests that don't need the queue) | ✅ normal |
| REST API (requests that need the queue — e.g. enqueue a job) | ❌ error logged, request fails gracefully |
| Background jobs (7 migrated schedulers) | ⚠️ delayed while the pool retries, then resume — pg-boss reconnects on its own. If pg-boss never started (queue-specific failure), the schedulers logged "offline" at boot and never registered: they stay offline until a restart |
| 2 non-migrated pollers (OCR, synthesis) | ⚠️ run per-instance; both are Postgres-backed row claims, so duplicate work is prevented by the claim, not by the poller |

**Recommendation:** Postgres is a hard dependency for app data — you cannot
run the server without it for any meaningful length of time. The degradation
that matters operationally is therefore not "boot without Postgres" (the
process does not do that), but "a queue that failed to start stays offline
until a restart". `GET /api/health` reports it as
`checks.queue = { ok: false, state: "failed" }` plus a `queue` entry in
`details`. The degradation is carried by the **payload**, not the status
code: the endpoint keeps answering 200, so the container healthcheck (which
runs `wget --spider`) cannot turn a queue outage into a restart loop.

---

## 8. Vector DB: Milvus (Phase 223 — VDB-01..04)

Milvus is the 5th selectable vector-store provider (`VECTOR_DB_PROVIDER=milvus`,
SDK `@zilliz/milvus2-sdk-node` **^3.0.12 in the collector** (which hosts the
provider) and **^2.6.17 in the server** (which hosts the connection probe),
against **Milvus 2.6 LTS** — the compose profile pins `milvusdb/milvus:v2.6.22`).

### When to choose Milvus

- **Choose it when**: your corpus outgrows LanceDB's local-disk story and you
  want a self-hosted, horizontally-scalable vector database on a dedicated
  store; or you standardize the platform stack on Milvus.
- **Cost**: 3 containers (milvus + etcd + minio) and higher memory footprint
  (the collection is LOADED in memory for search); LanceDB remains the
  zero-ops default, Qdrant and Chroma the single-container middle grounds
  (Chroma for mid-scale), pgvector the
  "your Postgres already holds the vectors" option.

### Setup

1. Start the services: `docker compose -f docker/docker-compose.infra.yml --profile milvus up -d` (the block is
   opt-in: nothing in the base stack depends on it). Three services come up
   with pinned tags + healthchecks: `milvus` (gRPC 19530 + healthz 9091),
   `milvus-etcd` (metadata), `milvus-minio` (object storage — a DEDICATED
   Milvus-internal instance, never the app's MinIO). The dev-container
   infra file has the same profile with loopback-published ports.
2. Pick **Milvus** in Impostazioni → Vector DB. Resolution order: settings
   URL → env `VECTOR_DB_URL` → env `MILVUS_URL`. `MILVUS_URL` is optional with
   **no default** (the compose file does not set it for the app services); if
   none of the three is set the provider throws `Milvus provider requires
   VECTOR_DB_URL (settings or env) or MILVUS_URL`. For the compose network,
   set `MILVUS_URL=http://milvus:19530` explicitly.
3. Click **Test connection** (`POST /api/system/settings/vector-db-test`,
   test-before-save): an explicit SDK `checkHealth()` over gRPC; failures
   return the real sanitized cause (never fail-silent, the token is never
   echoed). The admin-gated test accepts local/LAN endpoints (loopback and
   private ranges — your compose/bridge instance at `http://127.0.0.1:19530`
   or its LAN address); the wizard's `probe-vector` milvus arm stays
   remote-only by design (unauthenticated wizard window, strict SSRF guard).
4. Restart the collector after switching (the vector-store singleton is
   resolved once, like every provider).

### Differences from the other providers

- **Read-after-write**: the provider sends `consistency_level: "Strong"` on
  every search/query/get — Milvus' Bounded default can hide freshly inserted
  chunks (a real indexing pitfall; the integration twin proves it on a live
  container).
- **Load lifecycle**: a collection must be LOADED before search/query; the
  provider loads on first use and memoizes the state. Loaded collections
  consume memory proportional to corpus size.
- **Key model**: the primary key IS the logical chunk id
  (`${documentId}-${chunkIndex}`) — the Qdrant uuidv5 mapping does not exist
  here; upsert semantics make re-ingesting a chunk idempotent.
- **Contract parity**: `VectorStoreProvider` (addDocuments / search /
  deleteByDocumentId / deleteByWorkspaceId / getByDocumentId) behaves
  identically to Qdrant — metadata filters only NARROW, with the workspaceId
  arm always present.

### Air-gap note

No outbound traffic beyond the Milvus endpoint itself: the SDK 2.6.x line
ships no client telemetry, the provider never sets `trace`/OTel options, and
no phone-home exists anywhere in the stack. Keep the Milvus endpoint on the
trusted internal network (the compose network or your LAN) — the token
(`VECTOR_DB_API_KEY` runtime config, form `user:password`) protects a
reachable instance.

---

## Environment variable reference

The multi-instance-relevant env vars live in the repo-root `.env` (the
single runtime config per `AGENTS.md`; the per-package `.env` override
layer was removed — the root `.env` is the only runtime env file):

| Variable | Required? | Multi-instance? | Default / behaviour |
|----------|-----------|-----------------|---------------------|
| `REDIS_URL` | optional | **required for N > 1** | absent → all 9 consumers degrade to single-instance |
| `ENCRYPTION_KEY` | required in production (`NODE_ENV=production`) | same value on every instance | absent in prod → fail-loud boot; absent in dev → scrypt fallback |
| `DATABASE_URL` | optional (code default; set it in production) | same value on every instance | code default `postgresql://simmetricchat:simmetricchat@host.docker.internal:5432/simmetricchat` |
| `JWT_SECRET` | required (Zod `.min(1)`) | same value on every instance (stateless JWT validation) | n/a |
| `COLLECTOR_SECRET` | required (Zod `.min(1)`) | same value on every instance | shared secret for server↔collector HTTP |
| `NODE_ENV` | `production` triggers the `ENCRYPTION_KEY` hard-default + DR-04 boot warning | — | dev/test preserves the scrypt fallback |
| `LICENSE_KEY` | optional (Enterprise JWT) | same value on every instance | absent → Community tier |

Restart the server after changing any of the 6 infrastructure keys
(`JWT_SECRET`, `DATABASE_URL`, `SERVER_PORT`, `COLLECTOR_PORT`, `SERVER_URL`,
`COLLECTOR_URL`) — they are ENV-only (`ALWAYS_READONLY` in
`systemConfigService.ts`: the env var always wins and the DB is never read).
Every other UI-editable key resolves **DB > ENV > default** (code-verified,
`systemConfigService.ts`): a DB row written by the admin UI wins over any env
var, the env var only acts as the pre-DB default, and UI edits take effect
immediately without restart. The settings API marks such ineffective env vars
with the `envOverridden` presence hint plus `envShadowedByDb: true` when a
non-empty DB row shadows the env var.

---

## Failure modes

| Symptom | Likely cause | Runbook |
|---------|--------------|---------|
| Server `process.exit(1)` at boot, message names `ENCRYPTION_KEY` | `NODE_ENV=production` + `ENCRYPTION_KEY` unset ( hard-default) | [`docs/ENCRYPTION_KEY_ROTATION.md`](./ENCRYPTION_KEY_ROTATION.md) §" hard-default cutover" |
| Boot warning "[server] REDIS_URL is unset in production — running in single-instance mode…" | `NODE_ENV=production` + `REDIS_URL` unset (DR-04) | §2 of this document — set `REDIS_URL` |
| API key auth fails after deploy | bcrypt `hashedKey` rows invalidated by SCALE-03 migration | [`docs/API_KEY_MIGRATION.md`](./API_KEY_MIGRATION.md) — re-issue keys |
| SSE client on instance B misses events emitted on instance A | `REDIS_URL` unset, or Redis pub/sub channel mismatch | §2 of this document — set `REDIS_URL` on every instance; verify Redis connectivity |
| DLP pattern added or disabled on one instance is not enforced on another | `REDIS_URL` unset, or the cache-invalidation subscriber never connected (subscribe failed at boot) | §2 of this document — set `REDIS_URL` on every instance; verify Redis connectivity |
| Rate limit appears N× too high | `REDIS_URL` unset → per-process counters | §2 of this document — set `REDIS_URL` |
| `pnpm --filter @simmetric-chat/server start` fails with stale-`dist/` guard | `check-build-freshness` detected `dist/` older than `src/` (the root `package.json` has no `start` script; only the server package's `start` runs the guard) | `pnpm --filter @simmetric-chat/server build` before deploy (pre-existing guard, not v1.4-specific) |

---

## Related documents

- [`docs/ENCRYPTION_KEY_ROTATION.md`](./ENCRYPTION_KEY_ROTATION.md) — SCALE-02
`ENCRYPTION_KEY` rotation runbook (generation, rotation, rollback, 
hard-default cutover checklist).
- [`docs/API_KEY_MIGRATION.md`](./API_KEY_MIGRATION.md) — SCALE-03 breaking
API-key HMAC migration runbook (re-issue procedure, irreversibility
rationale, admin key re-issue steps).
- [`docs/MIGRATION_SAFETY.md`](./MIGRATION_SAFETY.md) — additive-only
migration policy + the SCALE-03 exception (case #2: "Schema refactor with
explicit consent"). Required reading before any destructive migration.
- [`docs/MIGRATION_AUDIT.md`](./MIGRATION_AUDIT.md) — current migration
audit (regenerated by `pnpm --filter server audit:migrations`). Shows
74 migrations: 74 additive + 0 destructive.
- [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md) — single-container, multi-container
Docker Compose, and air-gapped deployment modes. This document is the
multi-instance (horizontal scale) complement to that guide.

---

* — Cross-Cutting Close (milestone v1.4). Ties together 
(distributed reapers lock-wrap + boot warning), (ENCRYPTION_KEY
hard-default), (keyed-HMAC API keys), (pg-boss queue
foundation), (scheduler migration to pg-boss), and (SSE
fan-out cross-instance verification).*
<!-- generated-by: gsd-doc-writer -->
# Usage & Cost Quotas

Simmetric Chat ships a three-kind quota engine — **token quotas** and **storage quotas** (Phase 207) plus the **cost quota** (Phase 216, hold-and-settle over real money math). Quotas are an operator tool for usage ceilings in multi-user installs; they bind every user *with a configured quota* — admins included — and an unset quota means **unlimited** (fail-open: zero behavior change for existing installs, decision 207 D-10).

## Core invariants (read these first)

- **No second meter.** Token/cost consumption truth stays inside the EXISTING `WorkspaceTokenUsage` ledger (`packages/server/src/services/quotaService.ts`, decision 207 D-01). `QuotaBalance` / `QuotaHold` / `QuotaReset` are derived state and anchors, never a counter table.
- **Reset = ledger anchor.** A reset (`resetTokenQuota` / `resetCostQuota` / the hourly sweep) writes a `QuotaReset(kind, at)` anchor row that bounds the rolling window — usage/cost **history is never deleted or zeroed** (Phase 203 snapshot doctrine carried into 207 D-02).
- **Gates are service-level, pre-turn checks** — NOT auth middleware (207 D-03; the middleware precedent from Phase 206 D-13 fails here because the check needs domain data, not request shape). The gates fire before the first LLM call in the orchestrator and before ingest in the upload paths.
- **Fail-open for unset quotas.** The resolution chain ends at "unlimited" when nothing is configured (D-08).
- **Money math is Decimal→cents.** ALL cost arithmetic converts through `Prisma.Decimal` and lands as INTEGER cents — never float (`packages/server/src/services/costQuotaService.ts`, COST-01 doctrine).

## The resolution chain (D-08)

| Tier | Source | Notes |
|---|---|---|
| 1 | Per-user override | `User.tokenQuotaLimit` / `User.storageQuotaGb` / per-user cost rows — set via `PUT /api/quota/:userId` (admin) |
| 2 | **Named plan tier** (cost only; quick 20261006-quota-tiers) | `users.costQuotaTier` → the `QUOTA_COST_TIERS` catalog row's `limitEur`; a user without an explicit tier inherits the SPONSOR's plan at birth (`costQuotaLimitCents` copied on sub-user creation — quick 20261006-plan-at-birth) |
| 3 | Install preset | SystemConfig keys (below) — DB > ENV > default per the standard settings resolution |
| 4 | Unlimited | Sentinel `"0"` / `""` / unset = NOT configured → fail-open |

Cost edition detail: each unlimited flag exempts only its own kind — `resolveCostQuota` honors `costQuotaUnlimited` (D-07), `resolveTokenQuota` honors `tokenQuotaUnlimited`, and `resolveStorageQuota` honors `storageQuotaUnlimited`; the token flag never exempts a user from the cost chain (`costQuotaService.ts` / `quotaService.ts` resolution). The cost chain is override > TIER > preset; sponsors cannot delegate more than their own effective limit (subset rule).

## The tier catalog (quick 20261006-quota-tiers)

- **`QUOTA_COST_TIERS`** = SystemConfig key (Settings UI presets JSON editor): a JSON object `{ "tier-name": { "limitEur": N } }`, 1..50 tiers; names `[a-z0-9-]{1,30}`; `limitEur` positive, ≤ 2 fraction digits, ≤ 1M€. Empty/unset = NO catalog (tiers don't apply).
- `GET /api/quota/tiers` (admin) exposes the catalog; no client consumes it yet — the quota dialog renders the resolved tier as a read-only badge (no tier selector). The per-user assignment sets `users.costQuotaTier` via `PUT /api/quota/:userId`.
- Precedence (cost): per-user override > **tier limit** > install preset > unlimited.

## Configuration keys (SystemConfig, admin-editable via Settings)

| Key | Default | Meaning |
|---|---|---|
| `QUOTA_TOKEN_DEFAULT` | unset sentinel | Install-level default token ceiling applied to every user without a per-user override |
| `QUOTA_STORAGE_GB_DEFAULT` | unset sentinel | Install-level default storage ceiling (GB) |
| `QUOTA_COST_EUR_DEFAULT` | unset sentinel (`"0"`/`""` = unlimited) | Install-level default COST ceiling — EUR decimal string |
| `QUOTA_COST_TIERS` | unset = no catalog | **Named-plan tier catalog** (quick 20261006-quota-tiers) — JSON `{ "tier-name": { "limitEur": N } }`, 1..50 tiers, names `[a-z0-9-]{1,30}`; assigned per-user via `PUT /api/quota/:userId` (`users.costQuotaTier`); `GET /api/quota/tiers` serves the catalog admin-only, and no frontend/widget client calls it yet |
| `QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M` | non-zero built-in floor | SC-4 fallback rate for UNPRICED models — input, integer cents per 1M tokens |
| `QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M` | non-zero built-in floor | SC-4 fallback rate for UNPRICED models — output, integer cents per 1M tokens |

SC-4 doctrine: **a model without pricing NEVER bypasses the cost quota** — the fallback rates apply with a warn-once log (`warnFallbackOnce`), so an unpriced model can never appear free.

## Token quotas (`services/quotaService.ts`)

- `resolveTokenQuota(userId)` returns `{ limit, source }` — `limit: null` means unlimited; `source` names the D-08 tier that decided.
- The rolling window starts at the latest `QuotaReset` anchor for `(userId, kind: "tokens")` (or the epoch when never reset); windowed usage is summed from the `WorkspaceTokenUsage` ledger.
- Exceeding the quota raises `QuotaError` (`status` + `payload`, the AgencyError pattern) — the payload's `quota` field is the contract shape emitted by `quotaBreach()` (`packages/shared/src/schemas/quota.schema.ts`); no frontend, widget, or connector handler reads it yet — it is produced only by the shared constructor and server-side producers, and `isQuotaBreachPayload` is referenced only by the shared tests (206 D-12 / 207 D-04). There is no middleware to bypass — the gate runs inside the service path.

## Cost quotas (`services/costQuotaService.ts`, Phase 216)

Hold-and-settle over a two-phase reservation:

1. **Reserve (before the LLM call)** — `reserveCostQuota(principal, estimateCents)` runs ONE interactive transaction: a conditional `updateMany` whose predicate (`spentCents + estimate <= limitCents`) Postgres evaluates **row-locked**, so N concurrent gates SERIALIZE instead of all passing a stale check (SC-2), plus the `QuotaHold` insert in the same transaction.
2. **Settle (at the usage seam)** — `settleCostHold` finalizes the hold and refunds `estimate − actual`. The in-flight overshoot (actual > estimate) is the accepted window (207 D-06 carried — no mid-stream kill).
3. **At rest the invariant holds:** `settledSpent + Σ(open holds) ≤ limit`.
4. **Pricing source per row:** the FROZEN Phase 203 snapshot where one exists; otherwise the SC-4 fallback rates (warn-once) when pricing was N/A; rows in a currency outside the ledger's dominant one are still priced (P3 — never silently free, never excluded).
5. **Reset** — `resetCostQuota` writes the `QuotaReset(kind "cost")` anchor and REBUILDS the balance from ledger-sum + open holds (derived state, D-02).

## The token-kind metering wall (quick 20261006-token-wall)

The TOKEN wall measures a second counter — **tokens** (kind `tokens`, unit-per-kind) beside the cost wall:

- **Reserve** — `reserveUsageHold(principal, { estimateCents, estimateTokens })` (in `costQuotaService.ts`) double-walls BOTH counters in ONE interactive tx (row-locked predicates; two `QuotaHold`s — one per kind).
- **Settle** — kind-aware EXACT true-up at the usage seam: the token hold settles from the REAL tokenUsage (not the estimate) in the same finally-block that settles the cost.
- **Read** — `buildTokensBalance(userId)` exposes `{ limitTokens, spentTokens, holdsTokens }` (reconciled usage + pending holds in the window; the read rides `GET /api/quota/:userId`); the resolution chain mirrors the D-08 tiers (unlimited flag > override > preset).
- **The ingest wall** (quick 20261006-ingest-hold-channels): embed/OCR metering rides the DISCOVERED channels — manual wiki-index = metered + halt-on-breach; OCR jobs = hold + settle/void; **draft legs** attach their holds at the assignment/commit-door (`quick 20261006-draft-leg-holds` — owner-fair `draft.uploadedBy`); system/parse-only legs are annotated no-charge; **OCR/wiki embeds price at real pricing or the SC-4 fallback — never free** (quick 20261006-ocr-pricing: usage split `prompt_eval_count`, token true-up p+c exact); **retries are in-flight-guarded** per-file/per-leg with 409 cancel-first (quick 20261006-retry-inflight-guard).

## Storage quotas

`checkStorageQuota` / `resolveStorageQuota` (`services/quotaService.ts`) enforce the per-user `storageQuotaGb` override, the `QUOTA_STORAGE_GB_DEFAULT` preset, or unlimited. Gates fire in the upload paths (`packages/server/src/routes/uploads.ts`, `packages/server/src/routes/documents.ts`) before dispatching to the collector.

## Widget quota principal

Anonymous widget visitors are not users — `resolveWidgetQuotaPrincipal` (`services/quotaService.ts`) binds widget traffic to the widget's organization principal, so widget consumption counts against the widget org's quota chain rather than a per-visitor identity.

## Where the gates fire (consumption sites, 207 D-03)

| Surface | Gate | File |
|---|---|---|
| Chat (JWT, widget proxy, connectors — one orchestrator) | token + cost gates **pre-turn / pre-LLM** (`reserveUsageHold` with `estimateCents` + `estimateTokens` before the first LLM call) | `packages/server/src/agent/orchestrator.ts` |
| Document upload | storage gate pre-ingest | `packages/server/src/routes/uploads.ts`, `routes/documents.ts` |
| Reset sweep | hourly token-quota reset (pg-boss cron: `initQuotaResetScheduler`) | `packages/server/src/services/quotaResetJob.ts` |
| Self-service reads | `GET /api/quota/me`, rollups, manual reset | `packages/server/src/routes/quota.ts` |

## Operator workflow

1. **Set install defaults** — Settings UI → `QUOTA_*` keys (or `PUT /api/system/settings`); author the tier catalog in the presets JSON editor (`QUOTA_COST_TIERS`).
2. **Per-user overrides** — `PUT /api/quota/:userId` (admin) or the quota dialog (`user-quota-dialog.tsx`), which edits token and storage limits plus the reset anchor; cost limits and tier assignment are API-only, and the dialog has no credits editor (it shows the resolved tier read-only).
3. **Manage per-user pricing** — the Phase 209 COSTS family (`/api/users/:userId/pricing`, own-provider keys under `/api/me/provider-keys`) feeds the same cost engine — see [API.md](API.md).
4. Manual reset any time: `POST /api/quota/:userId/reset`; the hourly sweep handles the steady state.

## Endpoint reference

The complete endpoint table lives in [API.md](API.md) → *Costs, quotas, and per-user model policy*.

## See also

- [MODEL_COSTS.md](MODEL_COSTS.md) — pricing doctrine (Phase 203), Decimal snapshots, explicit $0.00 local models
- [CONFIGURATION.md](CONFIGURATION.md) — settings resolution rules (DB > ENV > default) and the `ALWAYS_READONLY` boundary
- [SCALING.md](SCALING.md) — horizontal scaling, Redis and pg-boss topology (quota state itself lives in Postgres, so it is shared across instances)
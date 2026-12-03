-- =============================================================================
-- Phase 5 (simmetric-saas v0.2, MIG-02) — quota_* index-name canonicalization
-- D-04 of 05-CONTEXT: one dedicated additive-only rename migration. Repairs
-- deferred-items.md item 2 (quota_resets_user_id_kind_at_{key,idx} vs the
-- canonical quota_resets_userId_kind_at_{key,idx} — ALTER INDEX ... RENAME
-- x2 on every engine diff) PLUS the same diff-proven class on the Phase-216
-- cost-quota BALANCES table (20260929120000_quota_cost_engine_v2_additive
-- created quota_balances_user_id_kind_{idx,key} while the datamodel expects
-- the canonical camelCase userId_kind forms — 05-CONTEXT D-05's
-- "whatever the diff PROVES to be the same class" arm; the sweep verdicts
-- are recorded in 05-02-EVIDENCE.md). The holds table needed NO rename:
-- its datamodel names ([status, expiresAt] / [userId, status, expiresAt]
-- joined field-name-wise) equal the migration-created names — an initial
-- hold-rename pair was applied live and REVERTED after the diff-probe
-- flipped direction (engine truth: prisma migrate diff --from-empty).
-- Strictly additive in effect: renames only, no data-rewriting statements,
-- no other table's indexes folded in (the 20260928095328 exclusion
-- comment's discipline).
-- Applied to already-recorded DBs via the sanctioned idiom (prisma migrate
-- diff + db execute + migrate resolve --applied, 01-04 Rule-3 record) —
-- never via migrate dev on the shared dev DB.
-- =============================================================================

-- quota_resets (datamodel: schema.prisma QuotaReset :266-267 — @@unique([userId, kind, at]) / @@index([userId, kind, at]))
ALTER INDEX "quota_resets_user_id_kind_at_key" RENAME TO "quota_resets_userId_kind_at_key";
ALTER INDEX "quota_resets_user_id_kind_at_idx" RENAME TO "quota_resets_userId_kind_at_idx";

-- quota_balances (schema.prisma QuotaBalance :277-278 — @@unique([userId, kind]) / @@index([userId, kind]))
ALTER INDEX "quota_balances_user_id_kind_key" RENAME TO "quota_balances_userId_kind_key";
ALTER INDEX "quota_balances_user_id_kind_idx" RENAME TO "quota_balances_userId_kind_idx";

-- quota_holds (schema.prisma QuotaHold :325-326 — @@index([userId, status, expiresAt]) / @@index([status, expiresAt]);
-- v0.27's dir created field-name-snake-ified holds names; canonical = FIELDS' camel names joined with _)
ALTER INDEX "quota_holds_user_id_status_expires_at_idx" RENAME TO "quota_holds_userId_status_expiresAt_idx";
ALTER INDEX "quota_holds_status_expires_at_idx" RENAME TO "quota_holds_status_expiresAt_idx";

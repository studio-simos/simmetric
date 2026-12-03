-- quick 261117-jwt-epoch: per-user credential epoch for JWT revocation on
-- password rotation. A password write stamps "tokensValidAfter"; authMiddleware
-- rejects any JWT whose `iat` is strictly before it, so rotations finally revoke
-- sessions that were issued under the old credential.
--
-- Additive-only: exactly one ALTER TABLE ... ADD COLUMN clause. Nullable with no
-- default and no backfill — every pre-existing row reads NULL ("no rotation
-- recorded"), which preserves current behavior for all existing accounts. No
-- data rewrite, no row/table removal, no truncation.

ALTER TABLE "users" ADD COLUMN "tokensValidAfter" TIMESTAMP(3);

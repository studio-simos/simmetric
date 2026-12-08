-- Phase 263 (IMG-01/IMG-06, security review, 2026-12-08) — ADDITIVE.
-- The generated-image rows carry the generating user's PII (masked prompt,
-- params). The table was created WITHOUT the users FK; this restores the
-- schema's PII-cascade convention on a hard user delete. The DELETE
-- /api/users/:id route still purges the referenced storage objects and the
-- rows explicitly BEFORE the user row — the cascade is a backstop, never the
-- request-path mechanism.

-- AddForeignKey
ALTER TABLE "generated_images" ADD CONSTRAINT "generated_images_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

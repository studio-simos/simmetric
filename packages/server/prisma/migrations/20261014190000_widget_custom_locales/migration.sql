-- 20261014-wlx: per-widget custom languages for the Localizzazione tab
-- (beyond the 8 built-ins). Additive-only: nullable Json on the Widget row.
ALTER TABLE "widgets" ADD COLUMN IF NOT EXISTS "customLocales" JSONB;

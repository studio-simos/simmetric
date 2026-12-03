-- quick 261015-gou (SaaS pricing markup): the singleton markup config + the
-- ledger billedCost dimension. ADDITIVE ONLY (D-2/D-3).
CREATE TABLE "saas_markup_config" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "markupPercent" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "fixedFeePerRequest" DECIMAL(18,6) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "saas_markup_config_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "workspace_token_usage" ADD COLUMN "billedCost" DECIMAL(18,6);
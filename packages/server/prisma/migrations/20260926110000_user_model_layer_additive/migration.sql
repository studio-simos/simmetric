-- Phase 209 (CLOUD-02, COSTS-01/02/03): per-user model layer — additive only.
-- D-01 cloudModelMode ("all" default = legacy byte-identical | "custom" =
-- only UserModelAccess rows); D-05 UserProviderKey (per-user per-provider
-- AES-256-GCM overrides, cascade both sides); D-10 UserModelPricing
-- (per-token Decimal, resolution per-user > provider/org > N/A).
ALTER TABLE "users" ADD COLUMN "cloudModelMode" TEXT NOT NULL DEFAULT 'all';

-- Phase 209 (CLOUD-02, D-01): per-user cloud-model allowlist rows.
CREATE TABLE "user_model_access" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_model_access_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_model_access_userId_providerId_modelName_key" ON "user_model_access"("userId", "providerId", "modelName");
CREATE INDEX "user_model_access_userId_idx" ON "user_model_access"("userId");

-- Phase 209 (COSTS-01, D-05): per-user per-provider API keys (AES-256-GCM).
CREATE TABLE "user_provider_keys" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "apiKeyEncrypted" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_provider_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_provider_keys_userId_providerId_key" ON "user_provider_keys"("userId", "providerId");
CREATE INDEX "user_provider_keys_userId_idx" ON "user_provider_keys"("userId");

-- Phase 209 (COSTS-02, D-10): per-user per-model pricing (per-token Decimal).
CREATE TABLE "user_model_pricing" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "inputCostPerToken" DECIMAL(18,10),
    "outputCostPerToken" DECIMAL(18,10),
    "currency" TEXT,
    "lastCostUpdated" TIMESTAMP(3),
    "lastCostUpdatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_model_pricing_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_model_pricing_userId_providerId_modelName_key" ON "user_model_pricing"("userId", "providerId", "modelName");
CREATE INDEX "user_model_pricing_userId_idx" ON "user_model_pricing"("userId");

-- Add foreign keys (all CASCADE per the 209 schema contract)
ALTER TABLE "user_model_access" ADD CONSTRAINT "user_model_access_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_model_access" ADD CONSTRAINT "user_model_access_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_provider_keys" ADD CONSTRAINT "user_provider_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_provider_keys" ADD CONSTRAINT "user_provider_keys_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_model_pricing" ADD CONSTRAINT "user_model_pricing_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_model_pricing" ADD CONSTRAINT "user_model_pricing_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Phase 263 (IMG-01, D-03/D-05, 2026-12-08) — ADDITIVE
-- schema-integrity migration: GeneratedImage table + Provider/ProviderModel
-- image columns. Hand-verified additive: CREATE TABLE / ADD COLUMN ... DEFAULT
-- / CREATE INDEX / ADD CONSTRAINT FOREIGN KEY only; no DROP/TRUNCATE/DELETE.

-- CreateTable
CREATE TABLE "generated_images" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "chatId" TEXT,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "costHoldId" TEXT,
    "providerId" TEXT,
    "model" TEXT,
    "engine" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "prompt" TEXT NOT NULL,
    "negativePrompt" TEXT,
    "params" JSONB,
    "storageKey" TEXT,
    "mimeType" TEXT,
    "sizeBytes" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "costCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT,
    "errorCode" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "generated_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "generated_images_organizationId_idx" ON "generated_images"("organizationId");

-- CreateIndex
CREATE INDEX "generated_images_workspaceId_createdAt_idx" ON "generated_images"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "generated_images_status_idx" ON "generated_images"("status");

-- AlterTable
ALTER TABLE "providers" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'text';
ALTER TABLE "providers" ADD COLUMN "imageEngine" TEXT;

-- AlterTable
ALTER TABLE "provider_models" ADD COLUMN "isImage" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "provider_models" ADD COLUMN "pricePerImage" DECIMAL(18,10);

-- AddForeignKey
ALTER TABLE "generated_images" ADD CONSTRAINT "generated_images_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generated_images" ADD CONSTRAINT "generated_images_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generated_images" ADD CONSTRAINT "generated_images_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

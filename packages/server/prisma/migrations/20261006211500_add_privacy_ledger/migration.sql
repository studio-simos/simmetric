-- Phase 221 (PRIVLOG-01..04): the privacy ledger — one row per outbound
-- LLM-provider call with the online|local distinction. ADDITIVE ONLY.
CREATE TABLE "privacy_ledger" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'server',
    "pipeline" TEXT NOT NULL,
    "providerId" TEXT,
    "model" TEXT,
    "userId" TEXT,
    "chatId" TEXT,
    "documentId" TEXT,
    "bytes" INTEGER,
    "statusCode" INTEGER,
    "payload" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "privacy_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "privacy_ledger_createdAt_idx" ON "privacy_ledger"("createdAt");
CREATE INDEX "privacy_ledger_kind_idx" ON "privacy_ledger"("kind");
CREATE INDEX "privacy_ledger_pipeline_idx" ON "privacy_ledger"("pipeline");
CREATE INDEX "privacy_ledger_userId_idx" ON "privacy_ledger"("userId");
CREATE INDEX "privacy_ledger_chatId_idx" ON "privacy_ledger"("chatId");

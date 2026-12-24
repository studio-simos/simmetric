-- Phase 281 (DLP-02, D-03): local-chat secret vault — one row per redacted
-- match in a local, non-:cloud JWT chat message (user or assistant).
-- ADDITIVE ONLY.
--
-- `originalEncrypted` is encryptionService AES-256-GCM ciphertext only — no
-- plaintext column exists. The row is scoped to its ChatMessage with
-- ON DELETE CASCADE (life of the row = life of the message, D-03).
--
-- Statements: CREATE TABLE ×1, CREATE UNIQUE INDEX ×1, CREATE INDEX ×3,
-- ADD CONSTRAINT ×1. No INSERT/UPDATE/DELETE/DROP/TRUNCATE.

CREATE TABLE "chat_secrets" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "placeholder" TEXT NOT NULL,
    "patternType" TEXT NOT NULL,
    "originalEncrypted" TEXT NOT NULL,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_secrets_messageId_placeholder_key" ON "chat_secrets"("messageId", "placeholder");

-- CreateIndex
CREATE INDEX "chat_secrets_messageId_idx" ON "chat_secrets"("messageId");

-- CreateIndex
CREATE INDEX "chat_secrets_chatId_idx" ON "chat_secrets"("chatId");

-- CreateIndex
CREATE INDEX "chat_secrets_organizationId_idx" ON "chat_secrets"("organizationId");

-- AddForeignKey
ALTER TABLE "chat_secrets" ADD CONSTRAINT "chat_secrets_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

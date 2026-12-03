-- AlterTable
ALTER TABLE "workspace_token_usage" ADD COLUMN     "chatId" TEXT;

-- CreateIndex
CREATE INDEX "workspace_token_usage_chatId_createdAt_idx" ON "workspace_token_usage"("chatId", "createdAt");

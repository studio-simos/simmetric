-- AlterTable
ALTER TABLE "chats" ADD COLUMN     "widgetSessionId" TEXT;

-- CreateIndex
CREATE INDEX "chats_widgetSessionId_idx" ON "chats"("widgetSessionId");

-- AddForeignKey
ALTER TABLE "chats" ADD CONSTRAINT "chats_widgetSessionId_fkey" FOREIGN KEY ("widgetSessionId") REFERENCES "widget_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

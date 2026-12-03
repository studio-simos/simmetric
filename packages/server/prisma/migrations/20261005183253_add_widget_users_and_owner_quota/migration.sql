-- AlterTable
ALTER TABLE "users" ADD COLUMN     "widgetQuotaLimit" INTEGER;

-- CreateTable
CREATE TABLE "widget_users" (
    "organizationId" TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    "widgetId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedBy" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "widget_users_pkey" PRIMARY KEY ("widgetId","userId")
);

-- CreateIndex
CREATE INDEX "widget_users_organizationId_idx" ON "widget_users"("organizationId");

-- CreateIndex
CREATE INDEX "widget_users_userId_idx" ON "widget_users"("userId");

-- AddForeignKey
ALTER TABLE "widget_users" ADD CONSTRAINT "widget_users_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "widget_users" ADD CONSTRAINT "widget_users_widgetId_fkey" FOREIGN KEY ("widgetId") REFERENCES "widgets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "widget_users" ADD CONSTRAINT "widget_users_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

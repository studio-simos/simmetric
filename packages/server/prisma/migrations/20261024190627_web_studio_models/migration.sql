-- CreateTable
CREATE TABLE "web_studio_projects" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "framework" TEXT NOT NULL DEFAULT 'vite',
    "deployedUrl" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "web_studio_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "web_studio_audit_reports" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    "projectId" TEXT NOT NULL,
    "pagePath" TEXT NOT NULL,
    "strategy" TEXT NOT NULL DEFAULT 'mobile',
    "categories" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "web_studio_audit_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "web_studio_settings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    "projectId" TEXT NOT NULL,
    "key" TEXT NOT NULL DEFAULT 'tokens',
    "value" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "web_studio_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "web_studio_projects_organizationId_idx" ON "web_studio_projects"("organizationId");

-- CreateIndex
CREATE INDEX "web_studio_projects_organizationId_deletedAt_idx" ON "web_studio_projects"("organizationId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "web_studio_projects_organizationId_slug_key" ON "web_studio_projects"("organizationId", "slug");

-- CreateIndex
CREATE INDEX "web_studio_audit_reports_organizationId_idx" ON "web_studio_audit_reports"("organizationId");

-- CreateIndex
CREATE INDEX "web_studio_audit_reports_projectId_pagePath_createdAt_idx" ON "web_studio_audit_reports"("projectId", "pagePath", "createdAt");

-- CreateIndex
CREATE INDEX "web_studio_settings_organizationId_idx" ON "web_studio_settings"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "web_studio_settings_projectId_key_key" ON "web_studio_settings"("projectId", "key");

-- AddForeignKey
ALTER TABLE "web_studio_projects" ADD CONSTRAINT "web_studio_projects_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_studio_audit_reports" ADD CONSTRAINT "web_studio_audit_reports_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "web_studio_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_studio_audit_reports" ADD CONSTRAINT "web_studio_audit_reports_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_studio_settings" ADD CONSTRAINT "web_studio_settings_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "web_studio_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_studio_settings" ADD CONSTRAINT "web_studio_settings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

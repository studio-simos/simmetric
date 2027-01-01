// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Audit fix — org stamp for archive-child rows (OcrJob, ArchiveImportJob,
 * SynthesisRun).
 *
 * These tables carry a non-null `organizationId` with the DEFAULT_ORG_ID
 * default, and are tenant-scoped reads (TENANT_READ_MODELS). Creating them
 * without an explicit stamp put every row in the default org: invisible to
 * its own tenant (the extension AND-merge excludes it) and visible to the
 * default org. The archive is the source of truth for the child row's org
 * ("org transitivo via archiveId"); this helper resolves it once per create.
 */
import { DEFAULT_ORG_ID } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";

export async function resolveArchiveOrganizationId(archiveId: string): Promise<string> {
  const archive = await prisma.archive.findUnique({
    where: { id: archiveId },
    select: { organizationId: true },
  });
  return archive?.organizationId ?? DEFAULT_ORG_ID;
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 278 (RBAC-04, D-01/D-02/D-10/D-12) — real-Postgres document ACL
 * integration suite.
 *
 * Manual real-Postgres verification from 278-VALIDATION.md; run with:
 *   pnpm --filter @simmetric-chat/server test:integration -- src/__tests__/documentAcl.integration.test.ts
 * when Postgres (:5434) is up. The plan's automated gate remains the unit
 * route suite (`documentAclRoutes.test.ts`).
 *
 * Covers:
 *   - migrated database defaults: aclMode "workspace" on existing-style and
 *     newly inserted documents with zero DocumentRoleAccess rows and no
 *     backfill
 *   - PUT-equivalent transactional replacement persists aclMode + rows
 *     atomically (rollback on failure), including the explicit roles [] state
 *   - assertDocumentAccess denies a non-creator non-bypass viewer in roles []
 *     and allows the creator
 *   - ACL mode/row changes take effect on the very next predicate call (no
 *     cache): grant, revocation and workspace round-trip
 *   - a soft-deleted document remains inaccessible to creator and grantees
 */

import bcrypt from "bcryptjs";
import crypto from "node:crypto";

let prisma: import("@prisma/client").PrismaClient;
let assertDocumentAccess: typeof import("../services/accessService").assertDocumentAccess;
let resolveAccessContext: typeof import("../services/accessService").resolveAccessContext;

let creator: { id: string };
let viewer: { id: string };
let projectId: string;
let workspaceId: string;
const createdDocumentIds: string[] = [];

async function createDoc(
  overrides: { aclMode?: string; deletedAt?: Date | null } = {},
): Promise<{ id: string; aclMode: string }> {
  const doc = await prisma.document.create({
    data: {
      workspaceId,
      name: `acl-it-${crypto.randomUUID()}.md`,
      type: "md",
      filePath: "/tmp/acl-it.md",
      cacheKey: `acl-it-cache-${crypto.randomUUID()}`,
      status: "completed",
      ...(overrides.aclMode !== undefined ? { aclMode: overrides.aclMode } : {}),
      ...(overrides.deletedAt !== undefined ? { deletedAt: overrides.deletedAt } : {}),
    },
  });
  createdDocumentIds.push(doc.id);
  return { id: doc.id, aclMode: doc.aclMode };
}

async function replaceAclTransactionally(
  documentId: string,
  mode: string,
  roles: string[],
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.document.update({
      where: { id: documentId },
      data: { aclMode: mode },
    });
    await tx.documentRoleAccess.deleteMany({ where: { documentId } });
    if (roles.length > 0) {
      await tx.documentRoleAccess.createMany({
        data: roles.map((role) => ({ documentId, role })),
      });
    }
  });
}

beforeAll(async () => {
  const { default: prismaClient } = await import("../utils/prisma");
  prisma = prismaClient;
  const accessService = await import("../services/accessService");
  assertDocumentAccess = accessService.assertDocumentAccess;
  resolveAccessContext = accessService.resolveAccessContext;

  await prisma.$connect();

  const salt = await bcrypt.genSalt(10);
  const runId = crypto.randomUUID().slice(0, 8);
  creator = await prisma.user.create({
    data: {
      username: `acl_it_creator_${runId}`,
      email: `acl_it_creator_${runId}@test.com`,
      passwordHash: await bcrypt.hash("password123", salt),
      salt,
    },
    select: { id: true },
  });
  viewer = await prisma.user.create({
    data: {
      username: `acl_it_viewer_${runId}`,
      email: `acl_it_viewer_${runId}@test.com`,
      passwordHash: await bcrypt.hash("password123", salt),
      salt,
    },
    select: { id: true },
  });

  const suffix = crypto.randomUUID();
  const project = await prisma.project.create({
    data: {
      name: `ACL IT Project ${suffix}`,
      description: "Document ACL integration test project",
      createdBy: creator.id,
    },
  });
  projectId = project.id;

  const workspace = await prisma.workspace.create({
    data: {
      name: `ACL IT Workspace ${suffix}`,
      projectId,
    },
  });
  workspaceId = workspace.id;

  // Non-creator viewer grant: passes the base grant and only the ACL decides.
  await prisma.workspaceAccess.create({
    data: { userId: viewer.id, workspaceId, role: "viewer" },
  });
});

afterAll(async () => {
  try {
    if (createdDocumentIds.length > 0) {
      await prisma.documentRoleAccess.deleteMany({
        where: { documentId: { in: createdDocumentIds } },
      });
      await prisma.document.deleteMany({ where: { id: { in: createdDocumentIds } } });
    }
    if (workspaceId) {
      await prisma.workspaceAccess.deleteMany({ where: { workspaceId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    }
    if (projectId) {
      await prisma.project.deleteMany({ where: { id: projectId } });
    }
    const userIds = [creator?.id, viewer?.id].filter(Boolean) as string[];
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
  } catch {
    // Best-effort cleanup
  }
  await prisma.$disconnect();
});

describe("Phase 278 — real-Postgres document ACL integration", () => {
  it("migrated database defaults existing-style and new documents to workspace with zero ACL rows and no backfill", async () => {
    // The additive migration column default is "workspace".
    const columns = await prisma.$queryRaw<Array<{ column_default: string | null }>>`
      SELECT column_default FROM information_schema.columns
      WHERE table_name = 'documents' AND column_name = 'aclMode'
    `;
    expect(columns).toHaveLength(1);
    expect(String(columns[0]!.column_default)).toContain("'workspace'");

    // A pre-278-style INSERT that omits aclMode relies on the DB default.
    const rawId = crypto.randomUUID();
    const rawCacheKey = `acl-it-raw-${crypto.randomUUID()}`;
    await prisma.$executeRaw`
      INSERT INTO "documents" ("id", "workspaceId", "name", "type", "filePath", "cacheKey", "status", "updatedAt")
      VALUES (${rawId}, ${workspaceId}, ${"legacy.md"}, ${"md"}, ${"/tmp/legacy.md"}, ${rawCacheKey}, ${"completed"}, NOW())
    `;
    createdDocumentIds.push(rawId);

    const rawDoc = await prisma.document.findUnique({ where: { id: rawId } });
    expect(rawDoc).not.toBeNull();
    expect(rawDoc!.aclMode).toBe("workspace");

    // A newly created document also lands in workspace mode with no rows.
    const newDoc = await createDoc();
    expect(newDoc.aclMode).toBe("workspace");

    const rows = await prisma.documentRoleAccess.findMany({
      where: { documentId: { in: [rawId, newDoc.id] } },
    });
    expect(rows).toHaveLength(0);
  });

  it("transactional PUT-equivalent replacement persists mode and rows atomically, including roles []", async () => {
    const doc = await createDoc();

    await replaceAclTransactionally(doc.id, "roles", ["viewer", "owner"]);
    const afterRoles = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(afterRoles!.aclMode).toBe("roles");
    const roleRows = await prisma.documentRoleAccess.findMany({
      where: { documentId: doc.id },
    });
    expect(roleRows.map((r) => r.role).sort()).toEqual(["owner", "viewer"]);

    // A failure inside the transaction rolls back the mode change too.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.document.update({
          where: { id: doc.id },
          data: { aclMode: "workspace" },
        });
        throw new Error("acl tx boom");
      }),
    ).rejects.toThrow("acl tx boom");
    const afterRollback = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(afterRollback!.aclMode).toBe("roles");
    expect(
      await prisma.documentRoleAccess.count({ where: { documentId: doc.id } }),
    ).toBe(2);

    // roles [] is the explicit fail-closed replacement (rows cleared).
    await replaceAclTransactionally(doc.id, "roles", []);
    const afterEmpty = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(afterEmpty!.aclMode).toBe("roles");
    expect(
      await prisma.documentRoleAccess.count({ where: { documentId: doc.id } }),
    ).toBe(0);

    // Switching back to workspace also clears stale rows.
    await replaceAclTransactionally(doc.id, "roles", ["viewer"]);
    await replaceAclTransactionally(doc.id, "workspace", []);
    const afterWorkspace = await prisma.document.findUnique({ where: { id: doc.id } });
    expect(afterWorkspace!.aclMode).toBe("workspace");
    expect(
      await prisma.documentRoleAccess.count({ where: { documentId: doc.id } }),
    ).toBe(0);
  });

  it("assertDocumentAccess denies a non-creator non-bypass viewer for roles [] and allows the creator", async () => {
    const doc = await createDoc({ aclMode: "roles" });

    const creatorCtx = await resolveAccessContext({ userId: creator.id });
    const viewerCtx = await resolveAccessContext({ userId: viewer.id });

    expect(await assertDocumentAccess(creatorCtx, doc.id)).not.toBeNull();
    expect(await assertDocumentAccess(viewerCtx, doc.id)).toBeNull();
  });

  it("ACL row and mode changes take effect on the very next predicate call with no cache", async () => {
    const doc = await createDoc({ aclMode: "roles" });
    const viewerCtx = await resolveAccessContext({ userId: viewer.id });

    // roles [] → deny.
    expect(await assertDocumentAccess(viewerCtx, doc.id)).toBeNull();

    // Add a compatible viewer row → next call allows.
    await prisma.documentRoleAccess.create({
      data: { documentId: doc.id, role: "viewer" },
    });
    expect(await assertDocumentAccess(viewerCtx, doc.id)).not.toBeNull();

    // Remove the row → immediate revocation.
    await prisma.documentRoleAccess.deleteMany({ where: { documentId: doc.id } });
    expect(await assertDocumentAccess(viewerCtx, doc.id)).toBeNull();

    // Workspace mode ignores rows and allows the workspace grantee.
    await prisma.document.update({
      where: { id: doc.id },
      data: { aclMode: "workspace" },
    });
    expect(await assertDocumentAccess(viewerCtx, doc.id)).not.toBeNull();

    // Back to roles with no rows → immediate fail-closed revocation.
    await prisma.document.update({
      where: { id: doc.id },
      data: { aclMode: "roles" },
    });
    expect(await assertDocumentAccess(viewerCtx, doc.id)).toBeNull();
  });

  it("a soft-deleted document remains inaccessible to creator and grantees", async () => {
    const doc = await createDoc({ aclMode: "workspace" });
    const creatorCtx = await resolveAccessContext({ userId: creator.id });
    const viewerCtx = await resolveAccessContext({ userId: viewer.id });

    expect(await assertDocumentAccess(creatorCtx, doc.id)).not.toBeNull();
    expect(await assertDocumentAccess(viewerCtx, doc.id)).not.toBeNull();

    await prisma.document.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    });

    expect(await assertDocumentAccess(creatorCtx, doc.id)).toBeNull();
    expect(await assertDocumentAccess(viewerCtx, doc.id)).toBeNull();
  });
});

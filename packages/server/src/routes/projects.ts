// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireProjectAccess, requirePermission } from "../middleware/rbac";
import { requireFeatureLimit } from "../middleware/license";
import prisma, { withSoftDelete } from "../utils/prisma";
import { createProjectSchema, updateProjectSchema, projectAccessBodySchema } from "@simmetric-chat/shared";
import { logEvent } from "../services/eventLogService";
import { isAdmin } from "../utils/auth";
import { getVisibilityScope, creatorArm, isCreatorInScope } from "../services/visibilityScopeService";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

// All project routes require authentication
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// GET /api/projects — list projects accessible to the current user
router.get("/", async (req: Request, res: Response) => {
  try {
    let projects;
    if (isAdmin(req.user)) {
      // Admin terminal (D-06): the admin branch shape stays byte-invariant —
      // no visibleSet arm, no `in:` key.
      // scope-gate: allow — admin terminal branch, no per-user arm by design (Phase 215 D-06 byte-invariance; the scope rides getVisibilityScope's null terminal)
      projects = await prisma.project.findMany({ where: withSoftDelete({ deletedAt: null }) });
    } else {
      // Phase 215 (D-01/D-02): per-request visibleSet — the self-owned arm
      // widens to creator ∈ visibleSet (agency sees sub-user-created
      // projects, SC-3); the grant arms stay caller-scoped literals (D-01:
      // grants are NOT rolled up).
      const scope = await getVisibilityScope(req.userId!, req.user);
      // visibleSet: creator in scope (Phase 215 D-01 — grep-gate site)
      projects = await prisma.project.findMany({
        where: {
          deletedAt: null,
          OR: [
            { createdBy: creatorArm(scope, req.userId!) },
            { accessGrants: { some: { userId: req.userId! } } },
          ],
        },
      });
    }

    res.json(projects);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/projects — create a project
router.post("/", requirePermission("project:create"), requireFeatureLimit("max_projects", "project"), async (req: Request, res: Response) => {
  try {
    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const validated = parsed.data;

    const project = await prisma.project.create({
      data: {
        name: validated.name,
        description: validated.description,
        createdBy: req.userId!,
        // CR-03 (185-05, D-04): explicit org stamp.
        organizationId: req.organizationId!,
      },
    });

    await logEvent("project", project.id, "create", req.userId!);

    res.status(201).json(project);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: "A project with this name already exists" });
      return;
    }
  const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// GET /api/projects/:projectId — get a specific project
router.get("/:projectId", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const project = await prisma.project.findFirst({
      where: withSoftDelete({ id: req.params.projectId as string, deletedAt: null }),
      include: { workspaces: { where: withSoftDelete({ deletedAt: null }) } },
    });

    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    res.json(project);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/projects/:projectId/usage — pre-delete usage check (counts of related resources)
router.get("/:projectId/usage", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.projectId as string;
    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const project = await prisma.project.findFirst({
      where: withSoftDelete({ id: projectId, deletedAt: null }),
    });

    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const [workspaces, chats, documents, mcpConnections, accessGrants] = await Promise.all([
      prisma.workspace.count({ where: { projectId, deletedAt: null } }),
      // Chat.workspace is the relation name; Chat has its own soft-delete (deletedAt)
      prisma.chat.count({ where: { workspace: { projectId, deletedAt: null }, deletedAt: null } }),
      prisma.document.count({ where: { workspace: { projectId, deletedAt: null }, deletedAt: null } }),
      prisma.mCPConnection.count({ where: { projectId } }),
      prisma.projectAccess.count({ where: { projectId } }),
    ]);

    await logEvent("project", projectId, "usage_check", req.userId!);

    res.json({ workspaces, chats, documents, mcpConnections, accessGrants });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/projects/:projectId/export — export project history as downloadable JSON
router.get("/:projectId/export", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    const projectId = req.params.projectId as string;
    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const project = await prisma.project.findFirst({
      where: withSoftDelete({ id: projectId, deletedAt: null }),
    });

    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const workspaces = await prisma.workspace.findMany({
      where: { projectId, deletedAt: null },
      include: {
        chats: {
          where: { deletedAt: null },
          orderBy: { createdAt: "asc" },
          include: {
            messages: {
              orderBy: { createdAt: "asc" },
              select: { id: true, role: true, content: true, createdAt: true, metadata: true },
            },
          },
        },
        documents: {
          where: { deletedAt: null },
          select: { id: true, name: true, status: true, createdAt: true },
        },
      },
    });

    const mcpConnections = await prisma.mCPConnection.findMany({
      where: { projectId },
      select: { id: true, name: true, enabled: true },
    });

    // Count chunks per document without N+1 — single grouped query.
    const allDocIds = workspaces.flatMap((w) => w.documents.map((d) => d.id));
    const chunkCounts = allDocIds.length
      ? await prisma.documentChunk.groupBy({
          by: ["documentId"],
          where: { documentId: { in: allDocIds } },
          _count: { _all: true },
        })
      : [];
    const chunkCountMap = new Map(chunkCounts.map((c) => [c.documentId, c._count._all]));

    const payload = {
      project: {
        id: project.id,
        name: project.name,
        description: project.description,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      },
      workspaces: workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        chats: w.chats.map((c) => ({
          id: c.id,
          name: c.name,
          createdAt: c.createdAt,
          messages: c.messages,
        })),
        documents: w.documents.map((d) => ({
          id: d.id,
          name: d.name,
          status: d.status,
          createdAt: d.createdAt,
          chunkCount: chunkCountMap.get(d.id) ?? 0,
        })),
      })),
      mcpConnections,
      exportedAt: new Date().toISOString(),
    };

    await logEvent("project", projectId, "export", req.userId!);

    const safeName = project.name.replace(/[^a-z0-9-_]+/gi, "_").slice(0, 60) || "project";
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="project-${safeName}.json"`);
    res.json(payload);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// PUT /api/projects/:projectId — update a project
// Audit fix: the write routes now require the project write/delete
// permission in addition to the project access gate (mirrors POST / which
// already requires project:create).
router.put("/:projectId", requirePermission("project:write"), requireProjectAccess, async (req: Request, res: Response) => {
  try {
    const parsed = updateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const validated = parsed.data;

    const project = await prisma.project.update({
      where: { id: req.params.projectId as string },
      data: validated,
    });

    await logEvent("project", project.id, "update", req.userId!);

    res.json(project);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: "A project with this name already exists" });
      return;
    }
  const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// DELETE /api/projects/:projectId — soft-delete a project
router.delete("/:projectId", requirePermission("project:delete"), requireProjectAccess, async (req: Request, res: Response) => {
  try {
    await prisma.project.update({
      where: { id: req.params.projectId as string },
      data: { deletedAt: new Date() },
    });

    await logEvent("project", req.params.projectId as string, "delete", req.userId!);

    res.json({ message: "Project deleted" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/projects/:projectId/usage — pre-delete usage counts (IDOR-safe)
router.get("/:projectId/usage", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    const id = req.params.projectId as string;
    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const project = await prisma.project.findFirst({
      where: withSoftDelete({ id, deletedAt: null }),
    });
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const [workspaces, chats, documents, mcpConnections, accessGrants] = await Promise.all([
      prisma.workspace.count({ where: { projectId: id, deletedAt: null } }),
      // Chat has a deletedAt column — exclude soft-deleted chats.
      prisma.chat.count({ where: { workspace: { projectId: id, deletedAt: null }, deletedAt: null } }),
      prisma.document.count({ where: { workspace: { projectId: id, deletedAt: null }, deletedAt: null } }),
      prisma.mCPConnection.count({ where: { projectId: id } }),
      prisma.projectAccess.count({ where: { projectId: id } }),
    ]);

    await logEvent("project", id, "usage_check", req.userId!);

    res.json({ workspaces, chats, documents, mcpConnections, accessGrants });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/projects/:projectId/export — full project history JSON download (IDOR-safe)
router.get("/:projectId/export", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    const id = req.params.projectId as string;
    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const project = await prisma.project.findFirst({
      where: withSoftDelete({ id, deletedAt: null }),
    });
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    // scope-gate: allow — data fetch behind the widened requireProjectAccess resolver (Phase 215 D-02 — the resolver owns the visibleSet decision)
    const workspaces = await prisma.workspace.findMany({
      where: { projectId: id, deletedAt: null },
      include: {
        chats: {
          where: { deletedAt: null },
          orderBy: { createdAt: "asc" },
          include: {
            messages: {
              orderBy: { createdAt: "asc" },
              select: { id: true, role: true, content: true, createdAt: true, metadata: true },
            },
          },
        },
        documents: {
          where: { deletedAt: null },
          select: { id: true, name: true, status: true, createdAt: true },
        },
      },
    });

    const mcpConnections = await prisma.mCPConnection.findMany({
      where: { projectId: id },
      select: { id: true, name: true, enabled: true },
    });

    // chunkCount per document — parallel counts to avoid N+1.
    const allDocs = workspaces.flatMap((w) => w.documents.map((d) => ({ ...d, workspaceId: w.id })));
    const chunkCounts = await Promise.all(
      allDocs.map((d) => prisma.documentChunk.count({ where: { documentId: d.id } })),
    );
    const chunkCountById = new Map(allDocs.map((d, idx) => [d.id, chunkCounts[idx]]));

    const payload = {
      project: {
        id: project.id,
        name: project.name,
        description: project.description,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      },
      workspaces: workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        chats: w.chats.map((c) => ({
          id: c.id,
          title: c.name,
          createdAt: c.createdAt,
          messages: c.messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            createdAt: m.createdAt,
            metadata: m.metadata,
          })),
        })),
        documents: w.documents.map((d) => ({
          id: d.id,
          name: d.name,
          status: d.status,
          createdAt: d.createdAt,
          chunkCount: chunkCountById.get(d.id) ?? 0,
        })),
      })),
      mcpConnections,
      exportedAt: new Date().toISOString(),
    };

    const safeName = (project.name ?? "project").replace(/[^\w.-]+/g, "_");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="project-${safeName}.json"`);

    await logEvent("project", id, "export", req.userId!);

    res.json(payload);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// Phase 215 gap closure (CR-03): access-management is an OWNER-OR-ADMIN
// privilege — the sibling workspaces access trio has carried this gate since
// Phase 189; projects is the last access surface without it. Role-grade 403
// STAYS (the caller passed requireProjectAccess — the project existence is
// legitimately visible to ANY grantee; the denial is a privilege byte, not an
// existence oracle — D-05 untouched).
async function assertProjectAccessManager(
  req: Request,
  res: Response,
  projectId: string,
): Promise<boolean> {
  // visibleSet: manager arm — owner-or-admin gates the access write (Phase 215 gap closure CR-03)
  const project = await prisma.project.findFirst({
    where: withSoftDelete({ id: projectId, deletedAt: null }),
    select: { createdBy: true },
  });
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return false;
  }
  const admin = isAdmin(req.user);
  const scope = await getVisibilityScope(req.userId!, req.user);
  if (!admin && !isCreatorInScope(scope, req.userId!, (project as unknown as { createdBy: string }).createdBy)) {
    res.status(403).json({ error: "Insufficient permissions" });
    return false;
  }
  return true;
}

// POST /api/projects/:projectId/access — grant a user access to a project
router.post("/:projectId/access", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    // Phase 215 (CR-03/WR-06): owner-or-admin BEFORE any body consumption /
    // write — a read-grade grantee could grant to arbitrary user ids (the
    // workspaces.ts:555 idiom; 403 role-grade STAYS).
    if (!(await assertProjectAccessManager(req, res, req.params.projectId as string))) {
      return;
    }

    // D-18 idiom: safeParse against the shared route schema (NEVER .parse —
    // bad input is a 400 with details, never a 500; and the Prisma
    // undefined-key strip on a missing userId was the mass-revoke vector).
    const parsed = projectAccessBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { userId } = parsed.data;

    // Phase 277 (RBAC-03, D-02): an admin cannot self-grant project access —
    // every admin self-grant must pass the audited break-glass path in
    // explicit mode (in none mode no elevation is possible). Same refusal as
    // the generic workspace grant routes; reject before any lookup or write.
    if (isAdmin(req.user) && userId === req.userId) {
      res.status(403).json({
        error: "Admins cannot self-grant project access; use break-glass in explicit mode",
      });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    // T-185-10 disposition (Pitfall-2 grep-gate): parent-verified — the
    // route proves project access upstream (requireProjectAccess chain) AND
    // the owner-or-admin manager gate above; the composite-unique upsert
    // keys (userId, projectId), both access-checked parameters.
    await prisma.projectAccess.upsert({
      where: {
        userId_projectId: { userId, projectId: req.params.projectId as string },
      },
      // Phase 215 (WR-06): explicit organizationId stamp — ProjectAccess IS
      // in TENANT_READ_MODELS and tenantScope SKIPS create/upsert, so a
      // schema-defaulted row lands in the DEFAULT org and is invisible to
      // the org-scoped read path (the workspaces grantor idiom).
      create: { userId, projectId: req.params.projectId as string, organizationId: req.organizationId! },
      update: {},
    });

    res.json({ message: "Access granted" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// DELETE /api/projects/:projectId/access — revoke a user's access to a project
router.delete("/:projectId/access", requireProjectAccess, async (req: Request, res: Response) => {
  try {
    // Phase 215 (CR-03): manager gate + VALIDATED body — the uuid-validated
    // userId makes the deleteMany where undefined-key-proof (the malformed
    // body previously stripped the key and revoked EVERY grant).
    if (!(await assertProjectAccessManager(req, res, req.params.projectId as string))) {
      return;
    }
    const parsed = projectAccessBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { userId } = parsed.data;

    await prisma.projectAccess.deleteMany({
      where: { userId, projectId: req.params.projectId as string },
    });

    res.json({ message: "Access revoked" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

export default router;
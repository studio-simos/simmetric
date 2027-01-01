// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response, type NextFunction } from "express";
import { promises as fsp } from "node:fs";
import bcrypt from "bcryptjs";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import { invalidateAuthCache } from "../services/authService";
import { updateUserSchema, createPersonalWorkspaceSchema } from "@simmetric-chat/shared";
import { createPersonalWorkspace, PersonalWorkspaceConflictError } from "../services/personalWorkspaceService";
import prisma, { prismaUnscoped } from "../utils/prisma";
import { getStorageProvider, type StorageProvider } from "../services/storageProvider";
import { logEvent } from "../services/eventLogService";

// Phase 185 (T-185-10, Pitfall-2 grep-gate): the findUnique site(s) in this
// file target User — a GLOBAL identity model per Phase-182 D-01 (identity-
// pure, no org column). Not in TENANT_READ_MODELS — exempt from the
// org-assertion gate by design. Phase 213 (D-11): the GET /:id route makes
// User's explicit per-request assertion itself — the visibleSet membership
// test below (scopedPrisma.ts:21-23 findUnique-skip doctrine: id-scoped
// global-model reads assert their own access).
import multer from "multer";
import { createAvatarUpload, resizeAvatar, deleteOldAvatars, removeAvatarFiles } from "../services/avatarService";
import { safeGetAvatarMaxBytes } from "../services/avatarPolicyService";
import { isAdmin } from "../utils/auth";
import { getVisibilityScope } from "../services/visibilityScopeService";
import { sendError, sendInternalServerError } from "../utils/httpError";

const router = Router();

const SALT_ROUNDS = 12;

// GET /api/users — list users, visibility-scoped per role (Phase 213 D-10):
// admin = whole org (unfiltered — byte-identical for existing consumers);
// Web Agency = self + sub-users; user semplice = self only. The scope is
// server-derived — the client never computes it.
router.get("/", authMiddleware, tenantContextMiddleware, async (req, res) => {
  try {
    const scope = await getVisibilityScope(req.userId!, req.user);
    const users = await prisma.user.findMany({
      // Phase 213 (D-10): admin = whole org (unfiltered, byte-identical);
      // agency = self + sub-users; user semplice = self only — server-derived
      // scope, the client never computes it.
      ...(scope.visibleUserIds !== null ? { where: { id: { in: scope.visibleUserIds } } } : {}),
      select: {
        id: true,
        username: true,
        email: true,
        firstName: true,
        lastName: true,
        avatar: true,
        customInstructions: true,
        maxSponsoredUsers: true,
        createdAt: true,
        updatedAt: true,
        roles: {
          select: {
            role: {
              select: {
                id: true,
                name: true,
                isDefault: true,
                permissions: {
                  select: { permissionName: true },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const result = users.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
      avatar: u.avatar,
      customInstructions: u.customInstructions,
      maxSponsoredUsers: u.maxSponsoredUsers ?? null,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      roles: u.roles.map((ur) => ({
        id: ur.role.id,
        name: ur.role.name,
        isDefault: ur.role.isDefault,
        permissions: ur.role.permissions.map((p) => p.permissionName),
      })),
    }));

    res.json(result);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// CR-259-01: never leave a multer temp file behind on a non-2xx exit. Best
// effort — a missing file (already reclaimed by resizeAvatar) is not an error.
async function discardAvatarTemp(filePath: string | undefined): Promise<void> {
  if (!filePath) return;
  try {
    await fsp.unlink(filePath);
  } catch {
    // best-effort: the file may already be gone
  }
}

// POST /api/users/:id/avatar — upload avatar (admin or self)
// Phase 185 D-02 EXCEPTION (auth tier, not tenant tier): avatar-self stays
// OUTSIDE tenant scoping — Phase 184 avatar org resolution already reads the
// live OrganizationMember row directly (org prefix from the membership row);
// no tenant slot, org is never taken from request input. Inline comment per
// the Plan-02 exception-inventory doctrine.
router.post("/:id/avatar", authMiddleware, (req: Request, res: Response, next: NextFunction) => {
  // CR-259-01 (security review): authorize BEFORE multer. An unauthorized
  // caller must not stream bytes into the temp dir — with a configurable cap
  // (<= 5 MiB) and the global rate limiter, that path could exhaust disk.
  // The handler below keeps the same check as defence in depth.
  const targetId = req.params.id as string;
  if (!isAdmin(req.user) && targetId !== req.userId) {
    res.status(403).json({ error: "Access denied" });
    return;
  }
  next();
}, async (req: Request, res: Response, next: NextFunction) => {
  // Phase 259 (PROF-01, T-259-06): resolve the effective cap ONCE per request —
  // the same value builds the multer limit and rides the 413 details, so a
  // concurrent config write can never make the echoed cap disagree with the
  // enforced one. safeGetAvatarMaxBytes is fail-open (512 KB on a config read
  // failure), so this await never rejects.
  const maxBytes = await safeGetAvatarMaxBytes();
  createAvatarUpload(maxBytes).single("avatar")(req, res, (err: unknown) => {
    if (err) {
      // T-259-04/T-259-05: multer aborts the stream at the request's limit;
      // only LIMIT_FILE_SIZE maps to 413. Every other multer/filter error
      // keeps the legacy 400 { error: message } shape (client contract).
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        sendError(res, 413, "file_too_large", "File too large", { maxBytes });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: message });
      return;
    }
    next();
  });
}, async (req: Request, res: Response) => {
  const targetId = req.params.id as string;
  const requesterId = req.userId!;
  const admin = isAdmin(req.user);

  // Non-admins can only upload their own avatar (pre-multer gate repeats this;
  // kept as defence in depth, and it reclaims the temp file if ever reached).
  if (!admin && targetId !== requesterId) {
    await discardAvatarTemp(req.file?.path);
    res.status(403).json({ error: "Access denied" });
    return;
  }

  if (!req.file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }

  try {
    const userId = targetId;

    // Look up current avatar path + the user's org for provider keys.
    // User is identity-pure (Phase 182 D-01 — no organizationId column), so
    // the org resolves from the LIVE OrganizationMember row; the D-03
    // row's-org rule keys the prefix on this row, never on client input.
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { avatar: true, organizationMemberships: { where: { deletedAt: null }, select: { organizationId: true }, take: 1 } },
    });
    const organizationId = currentUser?.organizationMemberships[0]?.organizationId;

    // Resize avatar to multiple sizes and put through the provider
    const primaryPath = await resizeAvatar(req.file.path, userId, organizationId);

    // Delete old avatar files if they exist
    if (currentUser?.avatar) {
      await deleteOldAvatars(currentUser.avatar);
    }

    // Update user record with new avatar path
    await prisma.user.update({
      where: { id: userId },
      data: { avatar: primaryPath },
    });

    res.json({ avatar: primaryPath });
  } catch (err: unknown) {
    // CR-259-01: resizeAvatar deliberately keeps its input on failure (retry
    // aid); the route owns the ingress lifecycle, so it reclaims the temp file.
    await discardAvatarTemp(req.file?.path);
    sendInternalServerError(res, err);
  }
});

// DELETE /api/users/:id/avatar — remove avatar (admin or self)
// Phase 185 D-02 EXCEPTION (auth tier, not tenant tier): avatar-self stays
// OUTSIDE tenant scoping (same doctrine as the avatar upload above).
router.delete("/:id/avatar", authMiddleware, async (req, res) => {
  const targetId = req.params.id as string;
  const requesterId = req.userId!;
  const admin = isAdmin(req.user);

  // Non-admins can only remove their own avatar
  if (!admin && targetId !== requesterId) {
    res.status(403).json({ error: "Access denied" });
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: targetId },
      select: { avatar: true },
    });

    if (!user || !user.avatar) {
      res.json({ message: "No avatar to remove" });
      return;
    }

    // Delete avatar files (provider keys for new-layout URLs, fs arm for
    // legacy physical files — D-03)
    await removeAvatarFiles(user.avatar);

    // Clear avatar field in database
    await prisma.user.update({
      where: { id: targetId },
      data: { avatar: null },
    });

    res.json({ message: "Avatar removed" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// POST /api/users/me/personal-workspace — lazy personal-workspace provisioning
// (Phase 189, WSIS-01 D-05). Self-only by construction (req.userId is the
// actor — no admin variant). Registered BEFORE the /:id routes (literal-
// before-param discipline, role.schema.ts:39-46 /me-before-/:id idiom) so
// the literal path can never be captured by the param routes below.
// NO license middleware anywhere on this route (D-21 community core; the
// service's internal project create is max_projects-immune by construction —
// Pitfall 3, documented in the service header).
router.post("/me/personal-workspace", authMiddleware, tenantContextMiddleware, async (req: Request, res: Response) => {
  const userId = req.userId!;

  // Fail-closed 400 when the tenant context did not resolve an org
  // (tenantContextMiddleware already 404s on unresolvable membership — this
  // guard is the belt-and-braces shape for any future chain change).
  const organizationId = req.organizationId;
  if (!organizationId) {
    res.status(400).json({ error: "Organization context missing" });
    return;
  }

  const parsed = createPersonalWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const workspace = await createPersonalWorkspace(userId, parsed.data.workspaceName, organizationId);
    res.status(201).json({
      workspace: { id: workspace.id, name: workspace.name, projectId: workspace.projectId },
      hasOnboarded: true,
    });
  } catch (err: unknown) {
    if (err instanceof PersonalWorkspaceConflictError) {
      // Pitfall 8: tombstone name collision — workspaces.ts:241 byte shape.
      res.status(409).json({ error: "A workspace with this name already exists in this project" });
      return;
    }
    sendInternalServerError(res, err);
  }
});

// GET /api/users/:id — get a single user (admin: anyone; non-admin: self ∪
// sponsored sub-users)
router.get("/:id", authMiddleware, tenantContextMiddleware, async (req, res) => {
  const targetId = req.params.id as string;
  const requesterId = req.userId!;
  const admin = isAdmin(req.user);

  // Phase 213 (D-11/206 D-04): foreign/not-owned → 404, never 403 (a 403
  // leaks existence — non-enumerante doctrine). Admin passes unchanged
  // (terminal — unfiltered); a non-admin passes iff the target is inside
  // their visibleSet (self ∪ depth-1 sponsored sub-users).
  if (!admin) {
    const scope = await getVisibilityScope(requesterId, req.user);
    if (!scope.visibleUserIds!.includes(targetId)) {
      res.status(404).json({ error: "User not found" });
      return;
    }
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: targetId },
      include: {
        roles: {
          select: {
            role: {
              select: {
                id: true,
                name: true,
                isDefault: true,
                permissions: {
                  select: { permissionName: true },
                },
              },
            },
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    res.json({
      id: user.id,
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      avatar: user.avatar,
      customInstructions: user.customInstructions,
      textSize: user.textSize,
      maxSponsoredUsers: user.maxSponsoredUsers ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      roles: user.roles.map((ur) => ({
        id: ur.role.id,
        name: ur.role.name,
        isDefault: ur.role.isDefault,
        permissions: ur.role.permissions.map((p) => p.permissionName),
      })),
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// PUT /api/users/:id — update user (admin or self, with restrictions)
router.put("/:id", authMiddleware, tenantContextMiddleware, async (req, res) => {
  await updateUserHandler(req, res);
});

// PATCH /api/users/:id — partial update (same handler)
router.patch("/:id", authMiddleware, tenantContextMiddleware, async (req, res) => {
  await updateUserHandler(req, res);
});

async function updateUserHandler(req: Request, res: Response) {
  const targetId = req.params.id as string;
  const requesterId = req.userId!;
  const admin = isAdmin(req.user);

  // Non-admins can only update their own profile
  if (!admin && targetId !== requesterId) {
    res.status(403).json({ error: "Access denied" });
    return;
  }

  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  const { username, email, password, firstName, lastName, customInstructions, textSize, maxSponsoredUsers } = parsed.data;

  // Phase 206 (D-11): the sub-user ceiling is admin-only — a non-admin must
  // never set its own (or anyone's) ceiling through the profile update path.
  if (maxSponsoredUsers !== undefined && !admin) {
    res.status(403).json({ error: "Ceiling is admin-only" });
    return;
  }

  // Non-admins cannot change their own password via this endpoint
  // (they should use a dedicated change-password endpoint with current password verification)
  if (!admin && password) {
    res.status(403).json({ error: "Use the change-password endpoint to update your password" });
    return;
  }

  try {
    // Check for duplicate username/email
    if (username || email) {
      const existing = await prisma.user.findFirst({
        where: {
          // Audit fix: cross-collisions too — a username equal to another
          // account's email (or vice versa) would make login/reset ambiguous.
          OR: [
            ...(username ? [{ username }, { email: username }] : []),
            ...(email ? [{ email }, { username: email }] : []),
          ],
          id: { not: targetId },
        },
      });

      if (existing) {
        res.status(409).json({ error: "Username or email already in use" });
        return;
      }
    }

    const data: Record<string, any> = {};
    if (username) data.username = username;
    if (email) data.email = email;
    if (firstName !== undefined) data.firstName = firstName;
    if (lastName !== undefined) data.lastName = lastName;
    if (customInstructions !== undefined) data.customInstructions = customInstructions;
    if (textSize !== undefined) data.textSize = textSize;

    if (password) {
      const salt = await bcrypt.genSalt(SALT_ROUNDS);
      data.passwordHash = await bcrypt.hash(password, salt);
      data.salt = salt;
      // Admin-side password rotation: stamp the credential epoch in the SAME
      // update so the target's pre-rotation tokens are revoked by
      // authMiddleware (cache invalidation already runs below).
      data.tokensValidAfter = new Date();
    }

    // Phase 206 (D-11): admin ceiling edit (nullable — null clears the ceiling
    // back to the fail-closed default of 0).
    if (maxSponsoredUsers !== undefined) {
      data.maxSponsoredUsers = maxSponsoredUsers;
    }

    const user = await prisma.user.update({
      where: { id: targetId },
      data,
      include: {
        roles: {
          select: {
            role: {
              select: {
                id: true,
                name: true,
                isDefault: true,
                permissions: {
                  select: { permissionName: true },
                },
              },
            },
          },
        },
      },
    });

    // T-104-01: invalidate auth cache on password/role change
    if (password) {
      invalidateAuthCache(targetId).catch(() => {});
    }

    // Phase 206 (D-11/Pitfall 3): the ceiling feeds create-time enforcement —
    // invalidate so a stale cached payload cannot bypass a lowered ceiling.
    if (maxSponsoredUsers !== undefined) {
      invalidateAuthCache(targetId).catch(() => {});
    }

    res.json({
      id: user.id,
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      avatar: user.avatar,
      customInstructions: user.customInstructions,
      textSize: user.textSize,
      maxSponsoredUsers: user.maxSponsoredUsers ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      roles: user.roles.map((ur) => ({
        id: ur.role.id,
        name: ur.role.name,
        isDefault: ur.role.isDefault,
        permissions: ur.role.permissions.map((p) => p.permissionName),
      })),
    });
  } catch (err: unknown) {
    const errCode = (err as { code?: string }).code;
    if (errCode === "P2025") {
      res.status(404).json({ error: "User not found" });
      return;
    }
    sendInternalServerError(res, err);
  }
}

// DELETE /api/users/:id — delete user (admin-only)
router.delete("/:id", authMiddleware, tenantContextMiddleware, requireAdmin, async (req, res) => {
  const targetId = req.params.id as string;

  // Prevent admin from deleting themselves
  if (targetId === req.userId) {
    res.status(400).json({ error: "Cannot delete your own account" });
    return;
  }

  try {
    // Audit fix: the hard delete is GLOBAL (User is a global identity), while
    // this route is an org-admin action — refuse when the target is still a
    // live member of another organization, whose account, roles and artifacts
    // would otherwise be wiped by an admin of THIS org. Multi-org users are
    // removed by deleting their membership in this organization instead.
    const otherOrgMemberships = await prisma.organizationMember.count({
      where: {
        userId: targetId,
        deletedAt: null,
        organizationId: { not: req.organizationId! },
      },
    });
    if (otherOrgMemberships > 0) {
      res.status(409).json({
        error:
          "User belongs to other organizations — remove this organization membership instead of deleting the account",
      });
      return;
    }

    // Phase 263 (IMG-01/IMG-06, security review): generated-image rows are the
    // user's PII and their bytes live under the org storage trees. Purge them
    // FIRST: a provider failure then leaves the user intact (the request 500s
    // and a retry is possible) instead of orphaning objects behind a deleted
    // row. The read and the row delete use the UNEXTENDED client on purpose —
    // User is a global identity and this hard delete is global, while the
    // tenant extension would only surface the ACTIVE org's rows and silently
    // leave every other org's image bytes behind.
    const imageRows = await prismaUnscoped.generatedImage.findMany({
      where: { userId: targetId, storageKey: { not: null } },
      select: { organizationId: true, storageKey: true },
    });
    const providersByOrg = new Map<string, StorageProvider>();
    for (const image of imageRows) {
      if (!image.storageKey) continue;
      let provider = providersByOrg.get(image.organizationId);
      if (!provider) {
        provider = await getStorageProvider(image.organizationId);
        providersByOrg.set(image.organizationId, provider);
      }
      await provider.delete(image.storageKey);
    }
    // Explicit per-row delete BEFORE the user row (the purger's never-a-bare-
    // cascade doctrine; the FK's ON DELETE CASCADE remains the DB backstop).
    await prismaUnscoped.generatedImage.deleteMany({ where: { userId: targetId } });

    // Clean up user relations first
    await prisma.userRole.deleteMany({ where: { userId: targetId } });
    await prisma.projectAccess.deleteMany({ where: { userId: targetId } });
    await prisma.workspaceAccess.deleteMany({ where: { userId: targetId } });

    // ── Ownership transfer (work-artifact preservation) ──
    // The RESTRICT FKs (projects, archives, archive_pages, widgets,
    // html_snippets, chat_connectors, ocr_jobs, archive_import_jobs,
    // synthesis_runs, wiki_edit_runs, backup_destinations) block a hard delete
    // for ANY user who authored work artifacts — the route previously worked
    // only for pristine users (404/500 on everyone else, and the UI had no
    // delete arm at all). Policy per MIGRATION_SAFETY.md: NEVER wipe data —
    // the acting admin INHERITS authorship of the non-personal artifacts
    // (projects/workspaces stay reachable through the implicit-owner arm of
    // resolveWorkspaceRole; audit/process records keep their history). The
    // personal chain below stays delete-only (D-08: personal workspaces belong
    // to the user's identity). Cascades clean the rest (roles, accesses, keys,
    // tokens, quotas, sponsorships, organization membership).
    await prisma.project.updateMany({
      where: { createdBy: targetId, isPersonal: false },
      data: { createdBy: req.userId },
    });
    await prisma.archive.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.archivePage.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.widget.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.htmlSnippet.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.chatConnector.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.ocrJob.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.archiveImportJob.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.synthesisRun.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.wikiEditRun.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    await prisma.backupDestination.updateMany({ where: { createdBy: targetId }, data: { createdBy: req.userId } });
    // Storage-attribution transfer: the D-13 chain rides uploadDraft.uploadedBy —
    // without this arm the cascade (user delete drags drafts) would silently
    // drop the transferred documents' bytes from ANY user's accounting (org
    // bucket): the admin inherits the storage COST together with the artifacts.
    await prisma.uploadDraft.updateMany({
      where: { uploadedBy: targetId },
      data: { uploadedBy: req.userId },
    });

    // 189-REVIEW WR-02: the lazy personal-workspace provisioning (Phase 189
    // D-01) guarantees every onboarded user owns a personal Project with
    // createdBy=targetId, and Project.creator is Restrict — without this arm
    // the hard-delete below 500s with an FK violation for ANY onboarded
    // user. Delete the personal chain (workspaces first, then the personal
    // project) before the user hard-delete.
    const personalProjects = await prisma.project.findMany({
      where: { createdBy: targetId, isPersonal: true },
      select: { id: true },
    });
    if (personalProjects.length > 0) {
      await prisma.workspace.deleteMany({
        where: { projectId: { in: personalProjects.map((p) => p.id) } },
      });
      await prisma.project.deleteMany({
        where: { id: { in: personalProjects.map((p) => p.id) } },
      });
    }

    const user = await prisma.user.delete({
      where: { id: targetId },
      select: { id: true, username: true, email: true },
    });

    // T-104-01: clear auth cache for deleted user (hygiene — prevents stale cache entry)
    invalidateAuthCache(targetId).catch(() => {});

    // Audit: the delete + the ownership-transfer policy ride the standard
    // event log (event_logs.userId is SET NULL on user delete — the row
    // survives its own actor).
    await logEvent("user", targetId, "user.deleted", req.userId!, {
      username: user.username,
      email: user.email,
      transferredTo: req.userId,
    });

    res.json({ message: "User deleted", user });
  } catch (err: unknown) {
    const errCode = (err as { code?: string }).code;
    if (errCode === "P2025") {
      res.status(404).json({ error: "User not found" });
      return;
    }
    sendInternalServerError(res, err);
  }
});

export default router;
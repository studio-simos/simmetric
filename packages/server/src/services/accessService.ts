// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 (D-02, D-04, D-07, D-10) — THE single shared server access module.
 *
 * Every chat and document access decision composes the existing primitives
 * (`resolveWorkspaceRole`, `getVisibilityScope` / `creatorArm` /
 * `isCreatorInScope`, `getSetting`) with the `ADMIN_PRIVACY_MODE` skeleton.
 * No route re-implements a role or visibility query.
 *
 * Privacy mode semantics (D-07):
 *   - `full`     — admins bypass workspace/document grants (legacy behaviour).
 *   - `explicit` — default, fail-closed. Admins access only workspaces they
 *                  own or hold a grant on (`skipAdminBypass: true`).
 *   - `none`     — behaves like `explicit` in Phase 274 (break-glass/audit is
 *                  Phase 277).
 * Non-admins are unaffected by the mode. A missing, empty, unknown or
 * unreadable `ADMIN_PRIVACY_MODE` always resolves fail-closed to `explicit`.
 */

import { Prisma } from "@prisma/client";
import { adminPrivacyModeSchema, type AdminPrivacyMode } from "@simmetric-chat/shared";
import { resolveWorkspaceRole, type WorkspaceRole } from "../middleware/rbac";
import { isAdmin } from "../utils/auth";
import {
  getVisibilityScope,
  creatorArm,
  isCreatorInScope,
  type VisibilityScope,
} from "./visibilityScopeService";
import { getSetting } from "./systemConfigService";
import { logger } from "../utils/logger";
import prisma, { withSoftDelete } from "../utils/prisma";

export interface AccessActor {
  userId: string;
  /** JWT/API-key `req.user` payload. Omitted for service-account surfaces. */
  user?: unknown;
  organizationId?: string;
  /**
   * Phase 278 WR-01: public widget/connector retrieval evaluates the owner
   * principal WITHOUT an implicit admin bypass — even the resolved principal
   * being an admin (ADMIN_PRIVACY_MODE=full) must never expose roles-restricted
   * documents to an anonymous session.
   */
  disableAdminBypass?: boolean;
}

export interface AccessContext {
  actor: AccessActor;
  mode: AdminPrivacyMode;
  isAdmin: boolean;
  /** True only when the mode is `full` AND the actor is an admin (D-07). */
  bypassAdmin: boolean;
  scope: VisibilityScope;
  /**
   * True for the shared widget/connector service account
   * (`widget-service@system` / `widget-service`). It has no workspace role,
   * grant or project ownership; service-account agent runs stay scoped to the
   * resolved workspace (D-02/D-06) instead of evaluating an empty user
   * predicate.
   */
  isServiceAccount: boolean;
}

const SERVICE_ACCOUNT_USERNAMES = new Set(["widget-service"]);
const SERVICE_ACCOUNT_EMAILS = new Set(["widget-service@system"]);

function isServiceAccountUser(user: unknown): boolean {
  if (!user || typeof user !== "object") return false;
  const candidate = user as { username?: unknown; email?: unknown };
  return (
    (typeof candidate.username === "string" &&
      SERVICE_ACCOUNT_USERNAMES.has(candidate.username)) ||
    (typeof candidate.email === "string" &&
      SERVICE_ACCOUNT_EMAILS.has(candidate.email))
  );
}

type DocumentWithWorkspace = Prisma.DocumentGetPayload<{
  include: { workspace: { include: { project: true } } };
}>;
type DocumentWithChunks = Prisma.DocumentGetPayload<{
  include: { chunks: true };
}>;

export type DocumentAccessResult = DocumentWithWorkspace & {
  chunks?: DocumentWithChunks["chunks"];
};

/**
 * Phase 278 (D-03): role hierarchy ranks for per-document ACL rows —
 * viewer ⊂ editor ⊂ owner. `admin` is deliberately absent: admin access is
 * governed by ADMIN_PRIVACY_MODE (`ctx.bypassAdmin` in `full` mode), never by
 * an ACL row.
 */
const ACL_ROLE_RANK = { viewer: 1, editor: 2, owner: 3 } as const;
type AclRole = keyof typeof ACL_ROLE_RANK;

function isAclRole(value: string): value is AclRole {
  return Object.prototype.hasOwnProperty.call(ACL_ROLE_RANK, value);
}

/**
 * Phase 278 (D-01/D-02/D-03): evaluate per-document ACL rows against the
 * actor's effective workspace role. Fail-closed: empty rows (the explicit
 * `roles` + `[]` state), a null effective role (no workspace/project grant or
 * a soft-deleted workspace) and an admin/unrecognised effective role all deny.
 * Otherwise a row of rank R admits an actor whose effective role rank is >= R
 * (viewer admits any role, editor admits editor/owner, owner admits owner).
 * Unknown persisted row roles are ignored.
 */
function aclAllows(
  effectiveRole: WorkspaceRole | null,
  rows: Array<{ role: string }>,
): boolean {
  if (rows.length === 0) return false;
  if (effectiveRole === null || effectiveRole === "admin") return false;
  if (!isAclRole(effectiveRole)) return false;
  const effectiveRank = ACL_ROLE_RANK[effectiveRole];
  return rows.some(
    (row) => isAclRole(row.role) && ACL_ROLE_RANK[row.role] <= effectiveRank,
  );
}

/**
 * Read `ADMIN_PRIVACY_MODE` per request (no new caching; `getSetting` already
 * resolves DB > ENV > default). The seeded empty-string sentinel
 * (`CONFIG_DEFAULTS.ADMIN_PRIVACY_MODE = ""`) is the unconfigured default and
 * resolves silently to `explicit` (WR-05 — no warn on every request). A
 * genuinely unknown non-empty value, a missing/unreadable entry, or a thrown
 * `getSetting` logs a warning and fails closed to `explicit`. Never returns
 * `full` on failure (D-07, T-274-01).
 */
export async function readAdminPrivacyMode(
  organizationId?: string,
): Promise<AdminPrivacyMode> {
  try {
    const entry = await getSetting("ADMIN_PRIVACY_MODE", organizationId);
    const rawValue = entry?.value;
    if (rawValue === "") {
      // Default sentinel — effective mode is explicit, no warning.
      return "explicit";
    }
    if (rawValue === undefined || rawValue === null) {
      logger.warn("[access] ADMIN_PRIVACY_MODE missing — fail-closed to explicit", {
        value: rawValue,
      });
      return "explicit";
    }
    const parsed = adminPrivacyModeSchema.safeParse(rawValue);
    if (!parsed.success) {
      logger.warn("[access] ADMIN_PRIVACY_MODE invalid — fail-closed to explicit", {
        value: rawValue,
      });
      return "explicit";
    }
    return parsed.data;
  } catch (err: unknown) {
    logger.warn("[access] ADMIN_PRIVACY_MODE read failed — fail-closed to explicit", {
      error: err instanceof Error ? err.message : String(err),
    });
    return "explicit";
  }
}

/**
 * Resolve the per-request access context: privacy mode, actor identity,
 * admin flag, bypass flag and visibility scope. `actor.user` is used when
 * present (JWT / API-key); otherwise the DB user row is loaded with the same
 * roles + permissionOverrides select that `loadVisibilityScope` uses (service
 * accounts resolve no admin role).
 */
export async function resolveAccessContext(actor: AccessActor): Promise<AccessContext> {
  const mode = await readAdminPrivacyMode(actor.organizationId);

  let resolvedUser: unknown = actor.user;
  if (resolvedUser === undefined || resolvedUser === null) {
    resolvedUser = await prisma.user.findUnique({
      where: { id: actor.userId },
      select: {
        username: true,
        email: true,
        roles: {
          select: {
            role: {
              select: {
                permissions: { select: { permissionName: true } },
              },
            },
          },
        },
        permissionOverrides: { select: { permissionName: true } },
      },
    });
  }

  const scope = await getVisibilityScope(actor.userId, resolvedUser);
  const actorIsAdmin = isAdmin(resolvedUser);

  return {
    actor: { ...actor, user: resolvedUser },
    mode,
    isAdmin: actorIsAdmin,
    bypassAdmin: mode === "full" && actorIsAdmin && actor.disableAdminBypass !== true,
    scope,
    isServiceAccount: isServiceAccountUser(resolvedUser),
  };
}

/**
 * Resolve the actor's workspace role through the single role resolver,
 * driving `skipAdminBypass` from the privacy mode: `full` permits the admin
 * bypass tier, `explicit`/`none` require the admin's own grant.
 */
export async function resolveChatWorkspaceRole(
  ctx: AccessContext,
  workspaceId: string,
): Promise<WorkspaceRole | null> {
  return resolveWorkspaceRole(ctx.actor.userId, workspaceId, ctx.actor.user, {
    skipAdminBypass: !ctx.bypassAdmin,
  });
}

/**
 * Workspace-level access predicate built on `resolveChatWorkspaceRole`.
 * `opts.adminBypass === false` forces `skipAdminBypass: true` (the admin must
 * hold an underlying grant, mirroring the D-04 upload exception).
 */
export async function canAccessWorkspace(
  ctx: AccessContext,
  workspaceId: string,
  opts?: {
    minRole?: "viewer" | "editor" | "owner";
    adminBypass?: boolean;
    /** Resolve grants/ownership on a soft-deleted workspace (restore surface). */
    includeSoftDeleted?: boolean;
  },
): Promise<boolean> {
  const skipAdminBypass = opts?.adminBypass === false ? true : !ctx.bypassAdmin;
  const role = await resolveWorkspaceRole(ctx.actor.userId, workspaceId, ctx.actor.user, {
    skipAdminBypass,
    ...(opts?.includeSoftDeleted ? { includeSoftDeleted: true } : {}),
  });
  if (role === null) return false;

  const minRole = opts?.minRole ?? "viewer";
  if (minRole === "owner") {
    return role === "owner" || role === "admin";
  }
  if (minRole === "editor") {
    return role === "owner" || role === "editor" || role === "admin";
  }
  // viewer+: any resolved role.
  return true;
}

export interface ChatAccessTarget {
  id: string;
  workspaceId: string;
  createdBy?: string | null;
  deletedAt?: Date | null;
}

/**
 * Chat access predicate (D-04): the chat must exist, be non-soft-deleted and
 * belong to the requested workspace; access is granted when the actor has a
 * workspace role (privacy-mode aware) OR the chat's `createdBy` is in the
 * actor's visibility scope. A NULL-`createdBy` chat with no workspace role
 * resolves false (fail-closed service-account residual gap, D-02).
 */
export async function canAccessChat(
  ctx: AccessContext,
  chat: ChatAccessTarget | null | undefined,
  workspaceId?: string,
): Promise<boolean> {
  if (!chat) return false;
  if (chat.deletedAt !== null && chat.deletedAt !== undefined) return false;
  if (workspaceId !== undefined && chat.workspaceId !== workspaceId) return false;

  const role = await resolveChatWorkspaceRole(ctx, chat.workspaceId);
  if (role !== null) return true;

  return isCreatorInScope(ctx.scope, ctx.actor.userId, chat.createdBy);
}

/**
 * Prisma where-clause mirroring `canAccessChat` for chat list surfaces (D-04).
 * Uses `creatorArm` so a null `visibleUserIds` (admin terminal scope) is never
 * fed into an `in:` filter.
 */
export async function chatAccessWhere(
  ctx: AccessContext,
  workspaceId: string,
): Promise<Prisma.ChatWhereInput> {
  const role = await resolveChatWorkspaceRole(ctx, workspaceId);
  if (role !== null) {
    return { workspaceId, deletedAt: null };
  }
  return {
    workspaceId,
    deletedAt: null,
    createdBy: creatorArm(ctx.scope, ctx.actor.userId),
  };
}

/**
 * Document access predicate (D-10): returns the document only when it exists,
 * is non-soft-deleted and the actor accesses it via visibility scope
 * (creator), a `WorkspaceAccess` grant (role-graded when `minWorkspaceRole`
 * is supplied) or a `ProjectAccess` grant. In `full` mode an admin bypasses
 * the grant checks; in `explicit`/`none` the admin needs a grant, matching the
 * current document behaviour. Returns `null` for absent or inaccessible docs
 * (caller maps to a non-enumerating 404).
 */
export async function assertDocumentAccess(
  ctx: AccessContext,
  documentId: string,
  opts?: { minWorkspaceRole?: "owner" | "editor"; includeChunks?: boolean },
): Promise<DocumentAccessResult | null> {
  const where = withSoftDelete({ id: documentId, deletedAt: null });
  const document: DocumentAccessResult | null = opts?.includeChunks
    ? await prisma.document.findFirst({
        where,
        include: { workspace: { include: { project: true } }, chunks: true },
      })
    : await prisma.document.findFirst({
        where,
        include: { workspace: { include: { project: true } } },
      });

  if (!document) return null;
  if (ctx.bypassAdmin) return document;

  if (isCreatorInScope(ctx.scope, ctx.actor.userId, document.workspace?.project?.createdBy)) {
    return document;
  }

  const workspaceAccessWhere: Prisma.WorkspaceAccessWhereInput =
    opts?.minWorkspaceRole === "editor"
      ? {
          userId: ctx.actor.userId,
          workspaceId: document.workspaceId,
          role: { in: ["owner", "editor"] },
        }
      : opts?.minWorkspaceRole === "owner"
        ? { userId: ctx.actor.userId, workspaceId: document.workspaceId, role: "owner" }
        : { userId: ctx.actor.userId, workspaceId: document.workspaceId };

  const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
    where: workspaceAccessWhere,
  });

  let hasGrant = Boolean(hasWorkspaceAccess);
  if (!hasGrant) {
    const projectId = document.workspace?.projectId;
    if (projectId) {
      const hasProjectAccess = await prisma.projectAccess.findFirst({
        where: { userId: ctx.actor.userId, projectId },
      });
      hasGrant = Boolean(hasProjectAccess);
    }
  }

  // No underlying workspace/project grant → deny before ACL evaluation.
  if (!hasGrant) return null;

  // Phase 278 (D-02): ACL rows are ignored unless the persisted marker is
  // `roles`; workspace mode is byte-identical to the pre-278 grant semantics.
  if (document.aclMode !== "roles") return document;

  // Phase 278 (D-02/D-03/D-04): `roles` mode requires a compatible
  // DocumentRoleAccess row. `resolveChatWorkspaceRole` delegates to
  // `resolveWorkspaceRole` with `skipAdminBypass: !ctx.bypassAdmin`, so a
  // WorkspaceAccess row shadows ProjectAccess and a soft-deleted workspace
  // resolves null (deny). Empty rows fail closed (never workspace fallback).
  const effectiveRole = await resolveChatWorkspaceRole(ctx, document.workspaceId);
  const rows = await prisma.documentRoleAccess.findMany({
    where: { documentId: document.id },
    select: { role: true },
  });
  return aclAllows(effectiveRole, rows) ? document : null;
}

/**
 * Phase 278 (D-03/D-05): pure Prisma encoding of `resolveWorkspaceRole`'s
 * precedence for `roles`-mode ACL matching in list queries.
 *
 *   1. A WorkspaceAccess row's role shadows any ProjectAccess row (rbac.ts:
 *      the row is read before ProjectAccess). The `accessGrants: { none:
 *      { userId } }` guard on the ProjectAccess branch guarantees a lower
 *      WorkspaceAccess row cannot be outranked by a ProjectAccess row.
 *   2. ProjectAccess grants editor only when no WorkspaceAccess row exists
 *      and never upgrades to owner.
 *   3. A soft-deleted workspace yields effectiveRole null → every arm is
 *      scoped to `workspace.deletedAt: null`.
 *   4. Role lists exclude unknown persisted roles, mirroring aclAllows.
 */
function aclRoleArms(userId: string): Prisma.DocumentWhereInput[] {
  return [
    {
      roleAccess: { some: { role: "viewer" } },
      workspace: {
        deletedAt: null,
        OR: [
          {
            accessGrants: {
              some: { userId, role: { in: ["owner", "editor", "viewer"] } },
            },
          },
          {
            accessGrants: { none: { userId } },
            project: { accessGrants: { some: { userId } } },
          },
        ],
      },
    },
    {
      roleAccess: { some: { role: "editor" } },
      workspace: {
        deletedAt: null,
        OR: [
          {
            accessGrants: {
              some: { userId, role: { in: ["owner", "editor"] } },
            },
          },
          {
            accessGrants: { none: { userId } },
            project: { accessGrants: { some: { userId } } },
          },
        ],
      },
    },
    {
      roleAccess: { some: { role: "owner" } },
      workspace: {
        deletedAt: null,
        accessGrants: { some: { userId, role: "owner" } },
      },
    },
  ];
}

/**
 * Prisma where-clause mirroring `assertDocumentAccess` for document list
 * surfaces. In `full` mode an admin bypasses the grant arms; otherwise the
 * top-level OR has three arms: the creator arm (always allowed, never
 * ACL-filtered), the workspace-default arm (`aclMode != "roles"`, existing
 * grants; ACL rows ignored) and the roles-mode arm (`aclMode == "roles"`,
 * compatible DocumentRoleAccess row via `aclRoleArms`; empty rows fail closed).
 */
export function documentAccessWhere(ctx: AccessContext): Prisma.DocumentWhereInput {
  if (ctx.bypassAdmin) {
    return { deletedAt: null };
  }
  return {
    deletedAt: null,
    OR: [
      { workspace: { project: { createdBy: creatorArm(ctx.scope, ctx.actor.userId) } } },
      {
        AND: [
          { aclMode: { not: "roles" } },
          {
            OR: [
              { workspace: { accessGrants: { some: { userId: ctx.actor.userId } } } },
              { workspace: { project: { accessGrants: { some: { userId: ctx.actor.userId } } } } },
            ],
          },
        ],
      },
      {
        AND: [
          { aclMode: "roles" },
          { OR: aclRoleArms(ctx.actor.userId) },
        ],
      },
    ],
  };
}

/**
 * Phase 278 (D-09/D-10/D-11): retrieval visibility predicate for a single
 * workspace. Mirrors `documentAccessWhere` while binding the workspace and
 * keeping workspace-mode documents visible through the workspace binding:
 *  - `ctx === null` (anonymous widget/session with no resolvable principal):
 *    workspace-mode documents only (`aclMode != "roles"`), fail-closed.
 *  - `ctx.bypassAdmin` (full-mode admin): every non-deleted workspace document.
 *  - otherwise: workspace-mode documents + the creator arm + roles-mode
 *    documents matched by the precedence-aware `aclRoleArms` (WorkspaceAccess
 *    shadows ProjectAccess; soft-deleted workspaces excluded).
 */
export function documentRetrievalWhere(
  ctx: AccessContext | null,
  workspaceId: string,
): Prisma.DocumentWhereInput {
  if (ctx === null) {
    return { workspaceId, deletedAt: null, aclMode: { not: "roles" } };
  }
  if (ctx.bypassAdmin) {
    return { workspaceId, deletedAt: null };
  }
  return {
    workspaceId,
    deletedAt: null,
    OR: [
      { aclMode: { not: "roles" } },
      { workspace: { project: { createdBy: creatorArm(ctx.scope, ctx.actor.userId) } } },
      { AND: [{ aclMode: "roles" }, { OR: aclRoleArms(ctx.actor.userId) }] },
    ],
  };
}

/**
 * Phase 278 (D-09/D-10/D-11): resolve the visible-document allowlist for a
 * workspace. Fail-closed for EVERY `ctx`/`workspaceBound` combination and
 * never issues an unfiltered query:
 *  - `ctx === null` (anonymous) OR `workspaceBound === true`: uses
 *    `documentRetrievalWhere(ctx, workspaceId)` (workspace-bound semantics);
 *  - otherwise (`ctx` non-null, workspaceBound false/omitted): composes
 *    `{ AND: [{ workspaceId }, documentAccessWhere(ctx)] }`.
 * Every branch carries an explicit non-optional `where` with the workspace
 * binding. Logs a content-free structured retrieval ACL decision.
 */
export async function resolveRetrievalDocumentIds(
  ctx: AccessContext | null,
  workspaceId: string,
  opts?: { workspaceBound?: boolean; surface?: string },
): Promise<string[]> {
  let where: Prisma.DocumentWhereInput;
  if (ctx === null || opts?.workspaceBound === true) {
    where = documentRetrievalWhere(ctx, workspaceId);
  } else {
    where = { AND: [{ workspaceId }, documentAccessWhere(ctx)] };
  }

  const rows = await prisma.document.findMany({
    where,
    select: { id: true },
  });
  const ids = rows.map((row) => row.id);

  const reason = ctx?.bypassAdmin
    ? "admin_bypass"
    : ctx === null
      ? "anonymous_workspace_only"
      : opts?.workspaceBound === true
        ? "workspace_bound"
        : ids.length === 0
          ? "empty_allowlist"
          : "role_filtered";

  logger.debug("Retrieval ACL decision", {
    surface: opts?.surface ?? "retrieval",
    actorId: ctx?.actor.userId ?? "anonymous",
    workspaceId,
    allowedDocumentCount: ids.length,
    reason,
  });

  return ids;
}

/**
 * Phase 278 (D-05): classify a set of document ids into accessible ids and
 * live-but-restricted ids for surfaces that silently omit inaccessible rows
 * (uploads pending, DLP recomposition, etc.). Missing/soft-deleted ids appear
 * in neither set. Empty input short-circuits to empty sets with no DB query.
 */
export async function partitionDocumentIdsByAccess(
  ctx: AccessContext,
  documentIds: string[],
): Promise<{ accessible: Set<string>; restrictedExisting: Set<string> }> {
  const accessible = new Set<string>();
  const restrictedExisting = new Set<string>();
  if (documentIds.length === 0) return { accessible, restrictedExisting };

  const existing = await prisma.document.findMany({
    where: { id: { in: documentIds }, deletedAt: null },
    select: { id: true },
  });
  const allowed = await prisma.document.findMany({
    where: { AND: [{ id: { in: documentIds } }, documentAccessWhere(ctx)] },
    select: { id: true },
  });

  for (const row of allowed) accessible.add(row.id);
  for (const row of existing) {
    if (!accessible.has(row.id)) restrictedExisting.add(row.id);
  }
  return { accessible, restrictedExisting };
}

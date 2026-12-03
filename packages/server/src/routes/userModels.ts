// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (CLOUD-02, COSTS-01/02/03) — per-user model-layer routes.
 *
 * Three route families, one trust model each:
 *  1. Per-user pricing (put/delete/copy) — requirePermission("user:costs:manage")
 *     + SPONSOR-SCOPED target resolution (admin OR own sponsored sub-user;
 *     cross-scope → 404, 206 D-04 idiom). Cache invalidated on EVERY mutation
 *     (COSTS-03, D-12). Copy = whole-config bulk replace, PRICING ONLY —
 *     UserProviderKey rows are NEVER copied (D-11).
 *  2. Enablement (mode + allowlist) — requirePermission("agency:users:manage")
 *     + SPONSOR-SCOPED target resolution (quick 7, CLOUD-02 extension: admin
 *     OR the target's ACTIVE sponsor — the sponsor is who decides what its
 *     sub-users see; quota CLOUD-06 D-09 route idiom). Self-service refused
 *     (a user never widens its own surface — 209 D-09 pricing idiom);
 *     cross-scope → 404, never 403. Read shares the same scope.
 *     quick-7 follow-up (surface lattice): the non-admin actor's WRITES are
 *     also SURFACE-CEILINGED ⊆ its own visible surface (custom-mode sponsor
 *     → grants only within its allowlist, mode "all" refused; revocation and
 *     mode "custom" always allowed) — 403 policy; admins are terminal (no
 *     ceiling, their own mode is irrelevant).
 *  3. Own API keys (/api/me/provider-keys) — strictly SELF-service
 *     (authenticated user, own rows only; never accepts a target userId).
 *
 * Errors: 400 validation `details` / 401 auth / 403 permission / 404
 * scoped-miss / 500. No new error family. No key material in any response.
 */

import { Router, type Request, type Response } from "express";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import {
  invalidatePricingCacheForUser,
  invalidatePricingCacheForUserAll,
} from "../services/modelPricingService";
import { setCloudModelModeSchema, setUserModelPricingSchema, copyUserPricingSchema, userModelAccessSchema, userProviderKeySchema, perMillionToPerToken } from "@simmetric-chat/shared";
import {
  setUserProviderKey,
  deleteUserProviderKey,
  listUserProviderKeys,
  resolveOwnUserProviderKey,
} from "../services/userProviderKeyService";
import { probeProviderKey } from "../services/providerService";
import { getModelAccessContext, makeAccessKey, type UserModelAccessContext } from "../services/userModelService";
import { logEvent } from "../services/eventLogService";
import { isAdmin } from "../utils/auth";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { maskApiKey } from "../services/encryptionService";

const router = Router(); // mounted at /api/users — :userId routes (admin/authorized)
const meRouter = Router(); // mounted at /api/me — strictly self-service own-key family
router.use(authMiddleware);
router.use(tenantContextMiddleware);
meRouter.use(authMiddleware);
meRouter.use(tenantContextMiddleware);

/**
 * Sponsor-scope resolution (D-09): the actor may write pricing for a target
 * when the actor is ADMIN or the target is one of the actor's ACTIVE
 * sponsored sub-users. Everything else resolves to 404 (206 D-04 idiom —
 * scoped-miss, never a leaky 403).
 */
async function isPricingScopeAuthorized(
  actorUserId: string,
  actorIsAdmin: boolean,
  targetUserId: string,
  allowSelf = false,
): Promise<boolean> {
  if (actorIsAdmin) return true;
  if (actorUserId === targetUserId) return allowSelf; // TARGET self-service refused (D-09); SOURCE self is legitimate (copy your own config)
  const link = await prisma.userSponsorship.findFirst({
    where: { sponsorId: actorUserId, subUserId: targetUserId, deletedAt: null },
  });
  return !!link;
}

/**
 * Enablement sponsor-scope (quick 7, CLOUD-02 extension): the actor manages a
 * target's cloud-model surface when the actor is ADMIN (any target — the
 * admin arm keeps today's behavior byte-identical, self-management included)
 * or the target's ACTIVE sponsor (same AND-merge as the quota CLOUD-06 D-09
 * helper). TARGET self-service is REFUSED — a sub-user must never be able to
 * widen its own surface (pricing D-09 idiom; a user is never its own sponsor
 * in the DB, so the sponsorship arm is structurally self-free as well).
 * Everything else resolves to 404 (206 D-04 idiom — scoped-miss).
 */
async function isEnablementScopeAuthorized(
  actorUserId: string,
  actorIsAdmin: boolean,
  targetUserId: string,
): Promise<boolean> {
  if (actorIsAdmin) return true;
  if (actorUserId === targetUserId) return false; // self-service refused (D-09 idiom)
  const link = await prisma.userSponsorship.findFirst({
    where: { sponsorId: actorUserId, subUserId: targetUserId, deletedAt: null },
  });
  return !!link;
}

/**
 * quick-7 follow-up (surface lattice, D-09 submit-time invariant — quota
 * idiom "Sub-user storage quota cannot exceed your own limit"): a NON-ADMIN
 * enablement actor can only shape its sub-user's surface WITHIN its own
 * visible surface. Returns the actor's model-surface context for the
 * non-admin arm, null for admins (terminal authority — an admin's own mode
 * is irrelevant: it can enable anything for anyone, self included).
 */
async function actorModelSurfaceOrAdminNull(
  actorUserId: string,
  actorIsAdmin: boolean,
): Promise<UserModelAccessContext | null> {
  if (actorIsAdmin) return null;
  return getModelAccessContext(actorUserId);
}

// ── 1. Per-user pricing (COSTS-02/03) ────────────────────────────────────────

router.put(
  "/:userId/models/:providerId/:modelName/pricing",
  requirePermission("user:costs:manage"),
  async (req: Request, res: Response) => {
    try {
      const { userId: targetUserId, providerId, modelName } = req.params as { userId: string; providerId: string; modelName: string };
      const parsed = setUserModelPricingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
        return;
      }
      if (!(await isPricingScopeAuthorized(req.userId ?? "", isAdmin(req.user), targetUserId))) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      const inputPerToken = perMillionToPerToken(parsed.data.inputCostPerMillion);
      const outputPerToken = perMillionToPerToken(parsed.data.outputCostPerMillion);
      if (inputPerToken === null && outputPerToken === null) {
        res.status(400).json({ error: "At least one rate is required" });
        return;
      }
      const row = await prisma.userModelPricing.upsert({
        where: { userId_providerId_modelName: { userId: targetUserId, providerId, modelName } },
        update: {
          inputCostPerToken: inputPerToken,
          outputCostPerToken: outputPerToken,
          currency: parsed.data.currency ?? null,
          lastCostUpdated: new Date(),
          lastCostUpdatedBy: req.userId ?? null,
        },
        create: {
          userId: targetUserId,
          providerId,
          modelName,
          inputCostPerToken: inputPerToken,
          outputCostPerToken: outputPerToken,
          currency: parsed.data.currency ?? null,
          lastCostUpdated: new Date(),
          lastCostUpdatedBy: req.userId ?? null,
        },
      });
      // COSTS-03 (D-12): cache invalidation on EVERY mutation, in-flow.
      invalidatePricingCacheForUser(targetUserId, providerId, modelName);
      await logEvent("user", targetUserId, "user.modelPricing.updated", req.userId ?? null, {
        providerId,
        modelName,
        inputCostPerToken: inputPerToken,
        outputCostPerToken: outputPerToken,
        currency: parsed.data.currency ?? null,
      });
      res.json({
        providerId,
        modelName,
        inputCostPerToken: row.inputCostPerToken ? Number(row.inputCostPerToken) : null,
        outputCostPerToken: row.outputCostPerToken ? Number(row.outputCostPerToken) : null,
        currency: row.currency,
      });
    } catch (err: unknown) {
      logger.error("[userModels] Error setting per-user pricing", { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

router.delete(
  "/:userId/models/:providerId/:modelName/pricing",
  requirePermission("user:costs:manage"),
  async (req: Request, res: Response) => {
    try {
      const { userId: targetUserId, providerId, modelName } = req.params as { userId: string; providerId: string; modelName: string };
      if (!(await isPricingScopeAuthorized(req.userId ?? "", isAdmin(req.user), targetUserId))) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      await prisma.userModelPricing.deleteMany({ where: { userId: targetUserId, providerId, modelName } });
      invalidatePricingCacheForUser(targetUserId, providerId, modelName);
      await logEvent("user", targetUserId, "user.modelPricing.reset", req.userId ?? null, { providerId, modelName });
      res.json({ reset: true });
    } catch (err: unknown) {
      logger.error("[userModels] Error resetting per-user pricing", { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// Copy-config (COSTS-03, D-11): whole-config bulk replace — PRICING ONLY.
router.post("/:userId/pricing/copy", requirePermission("user:costs:manage"), async (req: Request, res: Response) => {
  try {
    const targetUserId = String(req.params.userId);
    const parsed = copyUserPricingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const sourceUserId = parsed.data.sourceUserId;
    if (
      !(await isPricingScopeAuthorized(req.userId ?? "", isAdmin(req.user), targetUserId)) ||
      !(await isPricingScopeAuthorized(req.userId ?? "", isAdmin(req.user), sourceUserId, true))
    ) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const copied = await prisma.$transaction(async (tx) => {
      const sourceRows = await tx.userModelPricing.findMany({
        where: { userId: sourceUserId },
        select: { providerId: true, modelName: true, inputCostPerToken: true, outputCostPerToken: true, currency: true },
      });
      // Bulk replace: delete ALL target rows, recreate from source (D-11).
      await tx.userModelPricing.deleteMany({ where: { userId: targetUserId } });
      if (sourceRows.length > 0) {
        await tx.userModelPricing.createMany({
          data: sourceRows.map((r) => ({
            userId: targetUserId,
            providerId: r.providerId,
            modelName: r.modelName,
            inputCostPerToken: r.inputCostPerToken,
            outputCostPerToken: r.outputCostPerToken,
            currency: r.currency,
            lastCostUpdated: new Date(),
            lastCostUpdatedBy: req.userId ?? null,
          })),
        });
      }
      return sourceRows.length;
    });
    // The target's WHOLE per-user cache tier is stale after a bulk replace.
    invalidatePricingCacheForUserAll(targetUserId);
    await logEvent("user", targetUserId, "user.modelPricing.copied", req.userId ?? null, {
      sourceUserId: sourceUserId,
      copiedRows: copied,
    });
    res.json({ copied: copied });
  } catch (err: unknown) {
    logger.error("[userModels] Error copying pricing config", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

// Editor reads (209-05): enablement reads ride the SAME sponsor-scope as the
// enablement writes (quick 7 — was the pricing permission, because the
// enablement family had no sponsor arm; read and write now share ONE trust
// model). Scoped like the writes — sponsor/admin may read the target's
// allowlist + mode (never keys — those are /api/me only).
router.get("/:userId/model-access", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    const targetUserId = String(req.params.userId);
    if (!(await isEnablementScopeAuthorized(req.userId ?? "", isAdmin(req.user), targetUserId))) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const [mode, rows] = await Promise.all([
      prisma.user.findUnique({ where: { id: targetUserId }, select: { cloudModelMode: true } }),
      prisma.userModelAccess.findMany({ where: { userId: targetUserId }, select: { providerId: true, modelName: true } }),
    ]);
    if (!mode) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ mode: mode.cloudModelMode ?? "all", rows: rows });
  } catch (err: unknown) {
    logger.error("[userModels] Error reading model access", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/:userId/pricing", requirePermission("user:costs:manage"), async (req: Request, res: Response) => {
  try {
    const targetUserId = String(req.params.userId);
    if (!(await isPricingScopeAuthorized(req.userId ?? "", isAdmin(req.user), targetUserId))) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const rows = await prisma.userModelPricing.findMany({
      where: { userId: targetUserId },
      select: { providerId: true, modelName: true, inputCostPerToken: true, outputCostPerToken: true, currency: true, lastCostUpdated: true, lastCostUpdatedBy: true },
      orderBy: { modelName: "asc" },
    });
    res.json({ rows: rows });
  } catch (err: unknown) {
    logger.error("[userModels] Error reading per-user pricing", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── 2. Enablement (CLOUD-02) — admin or sponsor-of-target (quick 7) ───────

// quick 7 (CLOUD-02 extension): the enablement trust model moved from
// requireAdmin to the 206 sponsor idiom — the SAME audience/gate as the
// quota manual-reset route (CLOUD-06 D-09): requirePermission
// ("agency:users:manage") admits admins (auto-gained via the
// PERMISSION_NAMES spread) + the Web Agency role held by sponsors;
// agency:users:manage is NON-delegable (206 D-03 denylist) so a sub-user can never reach these routes and widen its own surface.
// Cross-scope or nonexistent target → 404 fail-closed (206 D-04).

router.put("/:userId/cloud-model-mode", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    const targetUserId = String(req.params.userId);
    const parsed = setCloudModelModeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const actorIsAdmin = isAdmin(req.user);
    if (!(await isEnablementScopeAuthorized(req.userId ?? "", actorIsAdmin, targetUserId))) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true } });
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    // quick-7 follow-up (surface lattice D-09): a custom-mode (bounded) sponsor
    // cannot hand out mode "all" — that would grant its sub-user EVERY cloud
    // model, including ones the sponsor itself cannot see. mode "custom" is
    // always shapable (rows are individually surface-checked at grant time).
    const surface = await actorModelSurfaceOrAdminNull(req.userId ?? "", actorIsAdmin);
    if (surface && surface.mode === "custom" && parsed.data.mode === "all") {
      res.status(403).json({ error: "A custom-mode sponsor cannot set an unbounded sub-user surface" });
      return;
    }
    await prisma.user.update({ where: { id: targetUserId }, data: { cloudModelMode: parsed.data.mode } });
    await logEvent("user", targetUserId, "user.cloudModelMode.updated", req.userId ?? null, { mode: parsed.data.mode, actorIsAdmin });
    res.json({ mode: parsed.data.mode });
  } catch (err: unknown) {
    logger.error("[userModels] Error setting cloud-model mode", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/:userId/model-access", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    const targetUserId = String(req.params.userId);
    const parsed = userModelAccessSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    // Scope FIRST (404 user) — then the sponsor surface ceiling (403), then
    // the provider existence check (404 provider).
    const actorIsAdmin = isAdmin(req.user);
    if (!(await isEnablementScopeAuthorized(req.userId ?? "", actorIsAdmin, targetUserId))) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    // quick-7 follow-up (surface lattice D-09): BEFORE the provider probe — a
    // bounded sponsor cannot even exist-enumerate providers/models outside its
    // own visible surface (the 403 fires before the existence read).
    const surface = await actorModelSurfaceOrAdminNull(req.userId ?? "", actorIsAdmin);
    if (
      surface &&
      surface.mode === "custom" &&
      !surface.allowed.has(makeAccessKey(parsed.data.providerId, parsed.data.modelName))
    ) {
      res.status(403).json({ error: "Sponsors can only enable models within their own visible surface" });
      return;
    }
    const provider = await prisma.provider.findUnique({ where: { id: parsed.data.providerId }, select: { id: true } });
    if (!provider) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    await prisma.userModelAccess.upsert({
      where: {
        userId_providerId_modelName: {
          userId: targetUserId,
          providerId: parsed.data.providerId,
          modelName: parsed.data.modelName,
        },
      },
      update: {},
      create: { userId: targetUserId, providerId: parsed.data.providerId, modelName: parsed.data.modelName },
    });
    await logEvent("user", targetUserId, "user.modelAccess.granted", req.userId ?? null, {
      providerId: parsed.data.providerId,
      modelName: parsed.data.modelName,
      actorIsAdmin,
    });
    res.json({ granted: true, modelName: parsed.data.modelName });
  } catch (err: unknown) {
    logger.error("[userModels] Error granting model access", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/:userId/model-access", requirePermission("agency:users:manage"), async (req: Request, res: Response) => {
  try {
    const targetUserId = String(req.params.userId);
    const parsed = userModelAccessSchema.safeParse({
      providerId: String(req.query.providerId ?? ""),
      modelName: String(req.query.modelName ?? ""),
    });
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    // Scoped-miss → 404; the ADMIN arm keeps today's no-existence-check
    // behavior (deleteMany no-op → 200 — pre-quick shape preserved); the
    // sponsor arm inherently 404s on nonexistent targets (no link row).
    // NO surface check on revocation — narrowing is always within any
    // sponsor's authority (the surface ceiling only binds WIDENING grants).
    if (!(await isEnablementScopeAuthorized(req.userId ?? "", isAdmin(req.user), targetUserId))) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    await prisma.userModelAccess.deleteMany({
      where: { userId: targetUserId, providerId: parsed.data.providerId, modelName: parsed.data.modelName },
    });
    await logEvent("user", targetUserId, "user.modelAccess.revoked", req.userId ?? null, {
      providerId: parsed.data.providerId,
      modelName: parsed.data.modelName,
      actorIsAdmin: isAdmin(req.user),
    });
    res.json({ granted: false, modelName: parsed.data.modelName });
  } catch (err: unknown) {
    logger.error("[userModels] Error revoking model access", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── 3. Own API keys (COSTS-01) — strictly self-service ──────────────────────

meRouter.get("/provider-keys", async (req: Request, res: Response) => {
  try {
    const keys = await listUserProviderKeys(req.userId ?? "");
    res.json({ keys: keys }); // masked only — plaintext never leaves the service
  } catch (err: unknown) {
    logger.error("[userModels] Error listing provider keys", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

meRouter.put("/provider-keys/:providerId", async (req: Request, res: Response) => {
  try {
    const providerId = String(req.params.providerId);
    // Body carries the KEY only — the providerId comes from the URL param
    // (strict self-service: no client-supplied target user, ever).
    const parsed = userProviderKeySchema.omit({ providerId: true }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const provider = await prisma.provider.findUnique({ where: { id: providerId }, select: { id: true } });
    if (!provider) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    await setUserProviderKey(req.userId ?? "", providerId, parsed.data.apiKey);
    // Masked-only disclosure — the plaintext/ciphertext never leaves the service.
    res.json({ providerId: providerId, maskedKey: maskApiKey(parsed.data.apiKey), saved: true });
  } catch (err: unknown) {
    logger.error("[userModels] Error saving provider key", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

meRouter.delete("/provider-keys/:providerId", async (req: Request, res: Response) => {
  try {
    await deleteUserProviderKey(req.userId ?? "", String(req.params.providerId));
    res.json({ deleted: true });
  } catch (err: unknown) {
    logger.error("[userModels] Error deleting provider key", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

// Verify probe (D-08): cheap live call, structured result — NEVER the key,
// and never a blocking gate for saving (the key is already persisted).
// quick 261116-oxn: the probe reads the caller's OWN key only — a sub-user's
// probe must never exercise the sponsor's key, and use-side inheritance never
// becomes a read path here.
meRouter.post("/provider-keys/:providerId/verify", async (req: Request, res: Response) => {
  try {
    const providerId = String(req.params.providerId);
    const provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: { type: true, baseUrl: true, endpointType: true },
    });
    if (!provider) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    const apiKey = await resolveOwnUserProviderKey(req.userId ?? "", providerId);
    if (!apiKey) {
      res.status(400).json({ verified: false, error: "auth" });
      return;
    }
    const probe = await probeProviderKey(provider, apiKey);
    res.json(probe);
  } catch (err: unknown) {
    logger.error("[userModels] Error verifying provider key", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
export { meRouter as meProviderKeysRouter };
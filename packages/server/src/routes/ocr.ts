// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Prisma } from "@prisma/client";
import { Router, type Request, type Response, type NextFunction } from "express";
import path from "path";
import {
  ocrJobApproveSchema,
  ocrJobRejectSchema,
  ocrPreviewRequestSchema,
  ocrPreferencesSchema,
  ocrPageRetryRequestSchema,
  deriveDocumentName,
} from "@simmetric-chat/shared";
import { authMiddleware, sendAccountDisabled, sendPasswordRotationRequired } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import { assertArchiveAccess } from "../middleware/archiveAccess";
import { verifyToken, getUserWithRoles, isTokenBeforeCredentialEpoch } from "../services/authService";
import { isTokenRevoked } from "../services/tokenRevocation";
import {
  cancelOcrJob,
  deleteOcrJob,
  getOcrJob,
  getOcrJobsByArchive,
  parseOcrJobResult,
} from "../services/ocrJobService";
import { logger } from "../utils/logger";
import prisma from "../utils/prisma";
import { isLockCoordinationError } from "../services/distributedLock";
import { isAdmin } from "../utils/auth";
import { logEvent } from "../services/eventLogService";
import { getSetting, upsertSystemConfigRow } from "../services/systemConfigService";
import { resolveModelConfig, type OcrModelConfig } from "../ocr/modelRegistry";
import { repairOcrPages } from "../ocr/ocrRepair";
import {
  buildDeepseekOcrPrompt,
  buildGlmOcrPrompt,
  buildGenericOcrPrompt,
} from "../ocr/promptTemplates";
import type { OcrPrompt, BuildOcrPromptParams } from "../ocr/promptTemplates";

const router = Router();

/**
 * Audit fix — archive visibility scope for OCR job routes.
 *
 * The job routes only compared `job.archiveId` to the path `:id`; any caller
 * with `archive:read`/`archive:write` could read, approve or delete jobs of an
 * archive they cannot see (another user's archive in the same org). Routes
 * map a denial to the same non-enumerating 404 as a missing job (or a missing
 * archive on the list route).
 */
async function archiveVisibleToCaller(req: Request, archiveId: string): Promise<boolean> {
  if (!req.userId) return false;
  const access = await assertArchiveAccess(archiveId, req.userId, req.user);
  return access.ok;
}

const imageRouter = Router();

imageRouter.get(
  "/:id/jobs/:jobId/pages/:pageNumber/image",
  queryTokenAuth,
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.id);
      const jobId = String(req.params.jobId);
      const pageNumber = parseInt(String(req.params.pageNumber), 10);

      if (isNaN(pageNumber) || pageNumber < 1) {
        res.status(400).json({ error: "Invalid page number" });
        return;
      }

      const job = await getOcrJob(jobId);
      if (!job || job.archiveId !== archiveId) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      // CR-06 (185-05, T-185-22): the ?token= auth tier resolves WHO the
      // requester is, but pre-fix nothing asserted WHICH org the job belongs
      // to — any valid JWT could enumerate any org's OCR page images
      // (potential PHI). Assert the org: resolve the requester's org with
      // the D-01 membership shape and require job.organizationId ===
      // requesterOrg; platform admins keep global visibility. Mismatch →
      // the same 404 "Job not found" shape (existence hidden).
      if (!isAdmin(req.user)) {
        const membership = await prisma.organizationMember.findFirst({
          where: { userId: req.userId, deletedAt: null },
          orderBy: { joinedAt: "asc" },
          select: { organizationId: true },
        });
        const requesterOrg = membership?.organizationId;
        if (!requesterOrg || (job as { organizationId?: string | null }).organizationId !== requesterOrg) {
          res.status(404).json({ error: "Job not found" });
          return;
        }
      }

      // Audit fix: archive visibility scope — the org assertion keeps tenants
      // apart; within the org an unrelated member must not fetch another
      // user's scanned pages.
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      const result = parseOcrJobResult(job.result);
      const pageResult = result.pageResults?.find((p) => p.pageNumber === pageNumber);
      if (!pageResult?.imagePath) {
        res.status(404).json({ error: "No image for this page" });
        return;
      }

      const absolutePath = path.resolve(
        process.cwd(),
        "storage/archives",
        archiveId,
        pageResult.imagePath,
      );

      const archiveDir = path.resolve(process.cwd(), "storage/archives", archiveId);
      if (!absolutePath.startsWith(archiveDir)) {
        res.status(403).json({ error: "Invalid image path" });
        return;
      }

      res.sendFile(absolutePath);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Image serve error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

router.use(imageRouter);

router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate. NOTE: the imageRouter
// above runs BEFORE auth via queryTokenAuth (?token= JWT variant) — it stays
// outside the tenant slot by design (asset-serving auth-tier exception).
// CR-06 (185-05): the ?token= surface is no longer UNASSERTED — the handler
// above carries an explicit org assertion (job.organizationId vs the
// requester's D-01 membership org, admins global). The ?token= auth tier
// (asset-serving <img> tags cannot send an Authorization header) remains the
// ONLY exception aspect; the ocrCatalogRouter below gets its own slot.
router.use(tenantContextMiddleware);

/**
 * Lightweight auth for routes that can't send Authorization header (e.g., <img> tags).
 * Accepts JWT via ?token= query parameter instead of Authorization header.
 */
async function queryTokenAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.query.token as string | undefined;
  if (!token) {
    res.status(401).json({ error: "Missing token query parameter" });
    return;
  }
  try {
    const payload = verifyToken(token);
    // TEC-03b: a revoked token must not serve OCR images. The `payload.jti &&`
    // guard keeps pre-deploy tokens working (D-04).
    if (payload.jti && (await isTokenRevoked(payload.jti))) {
      res.status(401).json({ error: "Token revoked" });
      return;
    }
    const user = await getUserWithRoles(payload.userId);
    if (!user) {
      res.status(401).json({ error: "User not found" });
      return;
    }
    // Fail-closed disabled gate: this tier authenticates outside
    // authMiddleware, so it must refuse a disabled account itself.
    if (user.disabledAt) {
      sendAccountDisabled(res);
      return;
    }
    // quick 261117-jwt-epoch: the ?token= tier authenticates a user JWT
    // outside authMiddleware, so it must enforce the credential epoch too —
    // otherwise a token minted under a rotated password still serves OCR
    // images (data exposure).
    if (isTokenBeforeCredentialEpoch(user, payload.iat)) {
      res.status(401).json({ error: "Token issued before credential rotation" });
      return;
    }
    // Forced rotation applies here too: a temporary-password account must not
    // fetch OCR images. Same refusal as authMiddleware.
    if (user.mustChangePassword) {
      sendPasswordRotationRequired(res);
      return;
    }
    req.userId = payload.userId;
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

// --- Catalog Router (mounted separately at /api/ocr) ---
const ocrCatalogRouter = Router();
ocrCatalogRouter.use(authMiddleware);
// Phase 185 (D-09): tenant slot for the separately-mounted catalog router
// (same auth → tenant order as the main router above).
ocrCatalogRouter.use(tenantContextMiddleware);

// Keyed by organization: ProviderModel is tenant-scoped by the scoped-Prisma
// extension, so a single process-wide slot would hand the first caller's
// catalog to every other tenant for the whole TTL window (security review,
// 2026-11-16).
const catalogCache = new Map<string, { data: OcrModelConfig[]; timestamp: number }>();
const CATALOG_CACHE_TTL_MS = 60_000;

async function getCachedCatalog(organizationId: string): Promise<OcrModelConfig[]> {
  const now = Date.now();
  const cached = catalogCache.get(organizationId);
  if (cached && now - cached.timestamp < CATALOG_CACHE_TTL_MS) {
    return cached.data;
  }
  for (const [key, entry] of catalogCache) {
    if (now - entry.timestamp >= CATALOG_CACHE_TTL_MS) catalogCache.delete(key);
  }
  const models = await prisma.providerModel.findMany({ where: { isOcr: true } });
  const data: OcrModelConfig[] = models.map((model) => {
    const config = resolveModelConfig(model.name);
    return {
      ...config,
      name: model.name,
      namePattern: model.name,
    };
  });
  catalogCache.set(organizationId, { data, timestamp: now });
  return data;
}

/**
 * @openapi
 * /ocr/models:
 *   get:
 *     tags: [OCR]
 *     summary: List available OCR models with capabilities
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Array of OCR model configurations }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 */
ocrCatalogRouter.get("/models", requirePermission("archive:read"), async (req: Request, res: Response) => {
  try {
    res.json(await getCachedCatalog(req.organizationId!));
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[ocr] Catalog route error", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /ocr/preview:
 *   post:
 *     tags: [OCR]
 *     summary: Preview system prompt for a model+mode+instructions
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               model: { type: string }
 *               ocrMode: { type: string, enum: [text, table, figure, generic] }
 *               customInstructions: { type: string }
 *     responses:
 *       200: { description: System prompt preview }
 *       400: { description: Invalid request }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 *       500: { description: Internal server error }
 */
ocrCatalogRouter.post("/preview", requirePermission("archive:read"), async (req: Request, res: Response) => {
  try {
    const parsed = ocrPreviewRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const config = resolveModelConfig(parsed.data.model);

    const params: BuildOcrPromptParams = {
      pageNumber: 1,
      totalPages: 1,
      base64Image: "",
      ocrMode: parsed.data.ocrMode,
      customInstructions: parsed.data.customInstructions,
    };

    let prompt: OcrPrompt;
    switch (config.promptTemplate) {
      case "deepseek-ocr":
        prompt = buildDeepseekOcrPrompt(params);
        break;
      case "glm-ocr":
        prompt = buildGlmOcrPrompt(params);
        break;
      default:
        prompt = buildGenericOcrPrompt(params);
    }

    res.json({ systemPrompt: prompt.systemPrompt });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[ocr] Preview error", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /ocr/preferences:
 *   get:
 *     tags: [OCR]
 *     summary: Get OCR preferences for current user and workspace
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: workspaceId
 *         schema: { type: string, format: uuid }
 *         required: true
 *     responses:
 *       200: { description: User OCR preferences }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 *       500: { description: Internal server error }
 */
ocrCatalogRouter.get("/preferences", requirePermission("archive:read"), async (req: Request, res: Response) => {
  try {
    const workspaceId = String(req.query.workspaceId || "");
    const key = `ocr_prefs_${req.userId}`;
    // Phase 183 (SAAS-02): findFirst with explicit null-org filter — global
    // per-user blob, composite-unique-safe read shape.
    const config = await prisma.systemConfig.findFirst({
      where: { key, organizationId: null },
    });
    const allPrefs = config ? JSON.parse(config.value) : {};
    res.json(allPrefs[workspaceId] || {});
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[ocr] Preferences read error", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * @openapi
 * /ocr/preferences:
 *   post:
 *     tags: [OCR]
 *     summary: Save OCR preferences for current user and workspace
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               workspaceId: { type: string, format: uuid }
 *               model: { type: string }
 *               ocrMode: { type: string, enum: [text, table, figure, generic] }
 *               customInstructions: { type: string }
 *     responses:
 *       200: { description: Preferences saved }
 *       400: { description: Invalid request }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 *       500: { description: Internal server error }
 */
ocrCatalogRouter.post("/preferences", requirePermission("archive:write"), async (req: Request, res: Response) => {
  try {
    const parsed = ocrPreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }

    const { workspaceId, model, ocrMode, customInstructions } = parsed.data;
    const key = `ocr_prefs_${req.userId}`;
    // Phase 183 (SAAS-02): findFirst with explicit null-org filter — global
    // per-user blob, composite-unique-safe read shape.
    const existing = await prisma.systemConfig.findFirst({
      where: { key, organizationId: null },
    });
    const allPrefs = existing ? JSON.parse(existing.value) : {};

    const workspacePrefs: Record<string, unknown> = {};
    if (model !== undefined) workspacePrefs.model = model;
    if (ocrMode !== undefined) workspacePrefs.ocrMode = ocrMode;
    if (customInstructions !== undefined) workspacePrefs.customInstructions = customInstructions;

    allPrefs[workspaceId] = workspacePrefs;

    // Phase 183 (SAAS-02): helper-mediated find-first-then-write — global
    // row (per-user blob keys stay global-only, P3).
    await upsertSystemConfigRow(prisma, { key, value: JSON.stringify(allPrefs) });

    res.json({ message: "Preferences saved" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[ocr] Preferences write error", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/archives/:id/jobs/:jobId — get job status for polling
router.get(
  "/:id/jobs/:jobId",
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.id);
      const jobId = String(req.params.jobId);

      const job = await getOcrJob(jobId);
      if (!job || job.archiveId !== archiveId) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      // Audit fix: archive visibility scope (denial = same 404 as a missing job).
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      res.json(job);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Route error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// GET /api/archives/:id/jobs — list all jobs for archive
router.get(
  "/:id/jobs",
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.id);

      // Audit fix: archive visibility scope before listing any job.
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      const jobs = await getOcrJobsByArchive(archiveId);
      res.json(jobs);
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Route error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /api/archives/:id/jobs/:jobId/approve — approve OCR output
router.post(
  "/:id/jobs/:jobId/approve",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    const archiveId = String(req.params.id);
    const jobId = String(req.params.jobId);
    try {

      // Validate request body (empty object, per schema)
      const parsed = ocrJobApproveSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid request body",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const job = await getOcrJob(jobId);
      if (!job || job.archiveId !== archiveId) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      // Audit fix: archive visibility scope (denial = same 404 as a missing job).
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      if (job.status !== "COMPLETED") {
        res.status(400).json({
          error: "Only completed jobs can be approved",
        });
        return;
      }

      // Update result metadata with approval info
      const parsedResult = parseOcrJobResult(job.result);
      const updatedResult = {
        ...parsedResult,
        approved: true,
        approvedAt: new Date().toISOString(),
        approvedBy: req.userId,
      };

      await prisma.ocrJob.update({
        where: { id: jobId },
        data: { result: updatedResult as Prisma.InputJsonValue },
      });

      // Create a single archive page from OCR content (all pages concatenated)
      const pageResults = parsedResult.pageResults || [];
      if (pageResults.length > 0) {
        const { createPage, rebuildIndex } = await import("../services/archivePageService");
        const content = pageResults
          .map((pr) => `## Page ${pr.pageNumber}\n\n${pr.markdown}`)
          .join("\n\n---\n\n");
        // Phase 211 (DOCS-02, D-05): the OCR title chain routes through the
        // locked seam — with non-empty content the OCR-import terminal is
        // unreachable (extractedTitle arm 1; H1/sentence arms take over);
        // quick 261006-s8v: the empty-content arm yields the fileName
        // fallback (originalFileName), never the kind+timestamp literal.
        // createPage's D-12 rejection stays as defense-in-depth (D-07).
        const title = deriveDocumentName(
          {
            fileName: parsedResult.originalFileName,
            extractedTitle: parsedResult.extractedTitle,
            content: content.slice(0, 2000),
          },
          "ocr",
        );
        await createPage(
          archiveId,
          { title, content, category: "entities" },
          req.userId!,
        );
        await rebuildIndex(archiveId);
        logger.info("[ocr] Created archive page from approved job", {
          jobId,
          archiveId,
          title,
          pageCount: pageResults.length,
        });
      }

      // Fire-and-forget event log
      logEvent("ocr_job", jobId, "job.approved", req.userId!, {
        archiveId,
      }).catch((err: Error) => {
        logger.error("[ocr] Failed to log approval event", {
          jobId,
          error: err.message,
        });
      });

      // Fire-and-forget synthesis trigger (D-01: must not block the OCR response)
      import("../services/synthesisTriggerService")
        .then((m) =>
          m.onOcrJobCompleted(jobId, archiveId).catch((err: Error) =>
            logger.error("[synthesis] Trigger error", {
              error: err.message,
              jobId,
              archiveId,
            }),
          ),
        )
        .catch((err: Error) =>
          logger.error("[synthesis] Failed to load trigger service", {
            error: err.message,
          }),
        );

      logger.info("[ocr] Job approved", { jobId, archiveId });

      res.json({ message: "Job approved", jobId });
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const err_stack = err instanceof Error ? err.stack : undefined;
  const errCode = (err as { code?: string }).code;
      // Phase 249 (LOCK-03): `createPage` above takes the per-page lock, so a
      // proven contention or an unusable lock service must reach the
      // centralized 409/503 + Retry-After map instead of being flattened into a
      // generic 500 by this route's own catch.
      if (isLockCoordinationError(err)) throw err;
      logger.error("[ocr] Approve route error", {
        error: message,
        stack: err_stack,
        archiveId,
        jobId,
        code: errCode,
        cause: err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined,
      });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /api/archives/:id/jobs/:jobId/cancel — cooperative cancellation of a
// running OCR job (quick 260918-p3h, D-3 + T-P3H-02). Mirrors the approve
// route's ownership shape: getOcrJob load, 404 when missing or archiveId
// mismatch, 409 when already terminal. Flips ONLY the OcrJob — for the draft
// KB leg the uploads cancel route owns the AIJ flip, and a standalone OCR
// job may have no AIJ at all (the progress mirror naturally no-ops).
router.post(
  "/:id/jobs/:jobId/cancel",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    const archiveId = String(req.params.id);
    const jobId = String(req.params.jobId);
    try {
      const job = await getOcrJob(jobId);
      if (!job || job.archiveId !== archiveId) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      // Audit fix: archive visibility scope (denial = same 404 as a missing job).
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      if (
        job.status === "CANCELLED" ||
        job.status === "COMPLETED" ||
        job.status === "FAILED"
      ) {
        res.status(409).json({ error: "Job is not running" });
        return;
      }

      await cancelOcrJob(jobId, "Cancelled by user");

      // T-P3H-06: who cancelled? — same logEvent discipline as approve.
      logEvent("ocr_job", jobId, "job.cancelled", req.userId!, {
        archiveId,
      }).catch((err: Error) => {
        logger.error("[ocr] Failed to log cancellation event", {
          jobId,
          error: err.message,
        });
      });

      logger.info("[ocr] Job cancelled via API", { jobId, archiveId });
      res.json({ message: "Job cancelled", jobId, status: "CANCELLED" });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Cancel route error", {
        error: message,
        archiveId,
        jobId,
      });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /api/archives/:id/jobs/:jobId/reject — reject OCR output
router.post(
  "/:id/jobs/:jobId/reject",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.id);
      const jobId = String(req.params.jobId);

      // Validate request body
      const parsed = ocrJobRejectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid request body",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const job = await getOcrJob(jobId);
      if (!job || job.archiveId !== archiveId) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      // Audit fix: archive visibility scope (denial = same 404 as a missing job).
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      if (job.status !== "COMPLETED") {
        res.status(400).json({
          error: "Only completed jobs can be rejected",
        });
        return;
      }

      // Update result metadata with rejection info
      const updatedResult = {
        ...parseOcrJobResult(job.result),
        rejected: true,
        rejectedAt: new Date().toISOString(),
        rejectedBy: req.userId,
        rejectionReason: parsed.data.reason ?? null,
      };

      await prisma.ocrJob.update({
        where: { id: jobId },
        data: { result: updatedResult as Prisma.InputJsonValue },
      });

      // Fire-and-forget event log
      logEvent("ocr_job", jobId, "job.rejected", req.userId!, {
        archiveId,
        reason: parsed.data.reason ?? null,
      }).catch((err: Error) => {
        logger.error("[ocr] Failed to log rejection event", {
          jobId,
          error: err.message,
        });
      });

      logger.info("[ocr] Job rejected", {
        jobId,
        archiveId,
        reason: parsed.data.reason,
      });

      res.json({ message: "Job rejected", jobId });
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Route error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

// POST /api/archives/:id/jobs/:jobId/pages/retry — re-OCR only [FAILED:
// pages of a COMPLETED job (260919-kvm). Body via ocrPageRetryRequestSchema
// (omitted pages = every [FAILED: page); 409-guards non-COMPLETED jobs;
// >50 targets → 400.
router.post(
  "/:id/jobs/:jobId/pages/retry",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    const archiveId = String(req.params.id);
    const jobId = String(req.params.jobId);
    try {
      const parsed = ocrPageRetryRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid request body",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const job = await getOcrJob(jobId);
      if (!job || job.archiveId !== archiveId) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      // Audit fix: archive visibility scope (denial = same 404 as a missing job).
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      if (job.status !== "COMPLETED") {
        res.status(409).json({ error: "Job not completed" });
        return;
      }

      const outcome = await repairOcrPages(jobId, parsed.data.pages, req.userId ?? null);

      logger.info("[ocr] Pages repaired", {
        jobId,
        archiveId,
        repaired: outcome.repaired.filter((r) => !r.stillFailed).length,
        stillFailed: outcome.repaired.filter((r) => r.stillFailed).length,
      });

      res.json({
        repaired: outcome.repaired,
        failedPages: outcome.failedPages,
        qualityScore: outcome.qualityScore,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith("Too many failed pages")) {
        res.status(400).json({ error: "Too many failed pages (max 50 per request)" });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Repair route error", {
        error: message,
        archiveId,
        jobId,
      });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

/**
 * @openapi
 * /ocr/defaults:
 *   get:
 *     tags: [OCR]
 *     summary: Get global OCR defaults from SystemConfig
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Global OCR defaults }
 *       401: { description: Authentication required }
 *       403: { description: Insufficient permissions }
 *       500: { description: Internal server error }
 */
ocrCatalogRouter.get("/defaults", requirePermission("archive:read"), async (_req: Request, res: Response) => {
  try {
    const modelEntry = await getSetting("OCR_DEFAULT_MODEL").catch(() => null);
    const modeEntry = await getSetting("OCR_DEFAULT_MODE").catch(() => null);
    const instructionsEntry = await getSetting("OCR_DEFAULT_CUSTOM_INSTRUCTIONS").catch(() => null);
    res.json({
      model: modelEntry?.value ?? "",
      ocrMode: modeEntry?.value ?? "",
      customInstructions: instructionsEntry?.value ?? "",
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[ocr] Defaults read error", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/archives/:id/jobs/:jobId — delete an OCR/ingestion job
router.delete(
  "/:id/jobs/:jobId",
  requirePermission("archive:write"),
  async (req: Request, res: Response) => {
    try {
      const archiveId = String(req.params.id);
      const jobId = String(req.params.jobId);

      // Audit fix: archive visibility scope before deleting any job.
      if (!(await archiveVisibleToCaller(req, archiveId))) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      const deleted = await deleteOcrJob(jobId, archiveId);
      if (!deleted) {
        res.status(404).json({ error: "Job not found" });
        return;
      }

      res.json({ message: "Job deleted successfully" });
    } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
      logger.error("[ocr] Delete route error", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  }
);

export { ocrCatalogRouter };
export default router;

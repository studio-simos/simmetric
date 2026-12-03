// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireWorkspaceAccess } from "../middleware/rbac";
import prisma, { withSoftDelete } from "../utils/prisma";
import { sendError, sendInternalServerError } from "../utils/httpError";
import { logger } from "../utils/logger";
import { getVisibilityScope, isCreatorInScope } from "../services/visibilityScopeService";
import { getPrivacyLedger } from "../services/privacyLedgerService";
// OCR-jobs arm guard — the same permission the OCR jobs read route enforces.
import { requirePermission } from "../middleware/rbac";

/**
 * Phase 222 (PRIVIND-03, D-06/D-07) — SCOPED privacy-ledger reads for the
 * click-through request panel. These are surface-level reads, NOT the admin
 * history: the guard is the SAME access arm the underlying surface already
 * uses (workspace membership for chats — byte-identical 404s; document
 * ownership for the document arm), while `privacy:ledger:read` stays the
 * ADMIN panel's permission untouched (P-prohibition 5). The widget tier
 * (API-key) can never reach these JWT routes → visitors stay BOOLEAN ONLY
 * (hard-never: P5 contract).
 */

/** Chat arm — GET /api/workspaces/:workspaceId/chats/:chatId/privacy-ledger
 *
 * collector-260918 + ledger-router-jwt-shadow (2026-10-13): auth/tenant live in
 * the ROUTE chain, NOT router-level. This router is mounted at "/api/workspaces"
 * (index.ts:810) — a router.use(authMiddleware) would 401-end every later
 * /api/workspaces mount (express runs router-level middleware for EVERY
 * request entering the router, without Bearer → 401 END, later mounts never
 * reached). The sibling document/ocrJob/synthesis arms ("/api" mounts,
 * index.ts:811-813) shadowed the collector-secret routes (archive import
 * callback, embedding/vector-db config) with exactly this trap until fixed.
 */
export const chatPrivacyLedgerRoutes = Router();

chatPrivacyLedgerRoutes.get(
  "/:workspaceId/chats/:chatId/privacy-ledger",
  authMiddleware,
  // Phase 185 (D-09): chain order auth → tenant → permission (chatList idiom).
  tenantContextMiddleware,
  requireWorkspaceAccess,
  async (req: Request, res: Response) => {
    const chatId = req.params.chatId as string;
    const workspaceId = req.params.workspaceId as string;

    try {
      // Identical shape to the chatCrud reads — non-oracle 404 (existence and
      // membership are indistinguishable for a foreign requester).
      const chat = await prisma.chat.findFirst({
        where: { id: chatId, workspaceId },
        select: { id: true },
      });
      if (!chat) {
        res.status(404).json({ error: "Chat not found" });
        return;
      }
      const fromParam = typeof req.query.from === "string" ? req.query.from : undefined;
      const toParam = typeof req.query.to === "string" ? req.query.to : undefined;
      const from = fromParam ? new Date(fromParam) : undefined;
      const to = toParam ? new Date(toParam) : undefined;
      if (fromParam && Number.isNaN(from?.getTime())) {
        res.status(400).json({ error: "Invalid 'from' date" });
        return;
      }
      if (toParam && Number.isNaN(to?.getTime())) {
        res.status(400).json({ error: "Invalid 'to' date" });
        return;
      }
      const limitParam = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
      const result = await getPrivacyLedger({ chatId, from, to, limit: limitParam });
      res.json(result);
    } catch (err: unknown) {
      logger.error("[privacy-ledger] scoped chat read failed", { chatId, error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

/**
 * Document arm — GET /api/documents/:documentId/privacy-ledger (Task 222-01-02:
 * OCR cards / synthesis runs / upload outcomes). Guard rides the document
 * READ arm's identical posture.
 */
export const documentPrivacyLedgerRoutes = Router();

// ledger-router-jwt-shadow: PER-ROUTE (was router-level — mounted at "/api"
// it 401-ended the collector's callback/config routes mounted later).
documentPrivacyLedgerRoutes.get(
  "/documents/:documentId/privacy-ledger",
  authMiddleware,
  tenantContextMiddleware,
  async (req: Request, res: Response) => {
    try {
      // The GET /:documentId read guard, byte-aligned: visibleSet tri-check via
      // isCreatorInScope (Phase 215 D-02/D-05 — grep-gate family) + workspace
      // /project access — D-04: admin does NOT bypass. Non-oracle 404
      // ("document_not_found" identical body for absent and not-yours).
      const document = await prisma.document.findFirst({
        where: withSoftDelete({ id: req.params.documentId as string, deletedAt: null }),
        select: { id: true, workspaceId: true, workspace: { include: { project: { select: { createdBy: true } } } } },
      });
      if (!document) {
        sendError(res, 404, "document_not_found", "Document not found");
        return;
      }
      const scope = await getVisibilityScope(req.userId!, req.user);
      const isProjectOwner = isCreatorInScope(scope, req.userId!, document.workspace?.project?.createdBy);
      const hasWorkspaceAccess = await prisma.workspaceAccess.findFirst({
        where: { userId: req.userId!, workspaceId: document.workspaceId },
      });
      const hasProjectAccess = await prisma.projectAccess.findFirst({
        where: { userId: req.userId!, projectId: document.workspace?.projectId },
      });
      if (!isProjectOwner && !hasWorkspaceAccess && !hasProjectAccess) {
        sendError(res, 404, "document_not_found", "Document not found");
        return;
      }
      const limitParam = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
      const result = await getPrivacyLedger({ documentId: document.id, limit: limitParam });
      res.json(result);
    } catch (err: unknown) {
      logger.error("[privacy-ledger] scoped document read failed", { documentId: req.params.documentId, error: err instanceof Error ? err.message : String(err) });
      sendInternalServerError(res, err);
    }
  },
);

/**
 * OCR-job arm — GET /api/ocr-jobs/:jobId/privacy-ledger (Phase 222 D-09):
 * the archive-page OCR surface (OcrJobCard/OcrPreviewModal). Rows are scoped
 * SERVER-SIDE: pipeline="ocr" (the vision calls' caller-declared tag) within
 * the job's lifetime window [createdAt, updatedAt|now] — no client-supplied
 * filters. Guard = the same archive:read permission the OCR jobs list/read
 * route (routes/ocr.ts /:id/jobs) enforces + job-in-org 404 parity posture.
 */
export const ocrJobPrivacyLedgerRoutes = Router();

// ledger-router-jwt-shadow: PER-ROUTE (was router-level — mounted at "/api").
ocrJobPrivacyLedgerRoutes.get(
  "/ocr-jobs/:jobId/privacy-ledger",
  authMiddleware,
  tenantContextMiddleware,
  requirePermission("archive:read"),
  async (req: Request, res: Response) => {
    const jobId = req.params.jobId as string;
    try {
      const job = await prisma.ocrJob.findFirst({
        where: { id: jobId, organizationId: req.organizationId! },
        select: { id: true, createdAt: true, updatedAt: true, status: true },
      });
      if (!job) {
        res.status(404).json({ error: "OCR job not found" });
        return;
      }
      // In-flight job → rows arrive continuously; terminal job → the settled
      // window. The window is derived from the ROW (never client-supplied).
      const live = job.status === "PENDING" || job.status === "PROCESSING";
      const limitParam = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
      const result = await getPrivacyLedger({
        pipeline: "ocr",
        from: job.createdAt,
        to: live ? new Date() : job.updatedAt,
        limit: limitParam,
      });
      res.json(result);
    } catch (err: unknown) {
      logger.error("[privacy-ledger] scoped ocr-job read failed", { jobId, error: err instanceof Error ? err.message : String(err) });
      sendInternalServerError(res, err);
    }
  },
);

/**
 * Synthesis-run arm — GET /api/synthesis-runs/:runId/privacy-ledger (Phase
 * 222 D-09): rows scoped SERVER-SIDE — pipeline="synthesis" (Task 2 tag)
 * within the run window [createdAt, updatedAt|now]; the /status route parity
 * posture (D-04: user scope ADDED, gate NOT changed — runs are the same
 * org-visible list the synthesis surface already renders).
 */
export const synthesisRunPrivacyLedgerRoutes = Router();

// ledger-router-jwt-shadow: PER-ROUTE (was router-level — mounted at "/api").
synthesisRunPrivacyLedgerRoutes.get(
  "/synthesis-runs/:runId/privacy-ledger",
  authMiddleware,
  tenantContextMiddleware,
  async (req: Request, res: Response) => {
    const runId = req.params.runId as string;
    try {
      const run = await prisma.synthesisRun.findFirst({
        where: { id: runId, organizationId: req.organizationId! },
        select: { id: true, createdAt: true, updatedAt: true, status: true },
      });
      if (!run) {
        res.status(404).json({ error: "Synthesis run not found" });
        return;
      }
      const live = run.status === "PENDING" || run.status === "PROCESSING";
      const limitParam = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
      const result = await getPrivacyLedger({
        pipeline: "synthesis",
        from: run.createdAt,
        to: live ? new Date() : run.updatedAt,
        limit: limitParam,
      });
      res.json(result);
    } catch (err: unknown) {
      logger.error("[privacy-ledger] scoped synthesis-run read failed", { runId, error: err instanceof Error ? err.message : String(err) });
      sendInternalServerError(res, err);
    }
  },
);
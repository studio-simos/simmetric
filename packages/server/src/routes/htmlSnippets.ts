// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * htmlSnippets — Phase 212 (WIDGET-06, D-06): the org-scoped admin-curated
 * HTML snippet library ("Area admin", SC-6). Route-local CRUD per the
 * widgets.ts domain-router precedent — prisma calls in-handler, EVERY query
 * scoped to the tenant org (req.organizationId from tenantContextMiddleware).
 * Cross-org ids → the non-enumerating 404 shape. The router is admin-ONLY:
 * the 212-01 lead-access resolver does NOT extend here (prohibition pin) —
 * snippet management is requireAdmin surface.
 *
 * Store-clean: html passes through the APPROVED profile at write (the
 * admin-curated class may carry <script>); the config payload strips again
 * at serve (htmlSanitizeService doctrine).
 */

import { Router, type Request, type Response } from "express";
import {
  htmlSnippetCreateSchema,
  htmlSnippetUpdateSchema,
} from "@simmetric-chat/shared";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import { logger } from "../utils/logger";
import prisma from "../utils/prisma";
import { sanitizeApprovedWidgetHtml } from "../services/htmlSanitizeService";

const router = Router();

router.use(authMiddleware, tenantContextMiddleware);
// The WHOLE router is admin surface (SC-6 "Area admin") — one mount guards
// every CRUD route (prohibition: non-admins never reach snippet management).
router.use(requireAdmin);

// Phase 252 (S-251-14): the snippet contracts live in the shared barrel
// (htmlSnippetCreateSchema / htmlSnippetUpdateSchema) — no local copy here.

/**
 * GET /api/html-snippets — list THIS org's snippets.
 */
router.get("/", async (req: Request, res: Response) => {
  try {
    const snippets = await prisma.htmlSnippet.findMany({
      where: { organizationId: req.organizationId! },
      orderBy: { createdAt: "desc" },
    });
    res.json(snippets);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[htmlSnippets] Error listing snippets", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * POST /api/html-snippets — create (name + html, html stored sanitized).
 */
router.post("/", async (req: Request, res: Response) => {
  try {
    const parsed = htmlSnippetCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    // Store clean: the APPROVED profile strips the attr/URI vectors at write.
    const snippet = await prisma.htmlSnippet.create({
      data: {
        organizationId: req.organizationId!,
        name: parsed.data.name,
        html: sanitizeApprovedWidgetHtml(parsed.data.html),
        createdBy: req.userId!,
      },
    });
    res.status(201).json(snippet);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[htmlSnippets] Error creating snippet", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * PUT /api/html-snippets/:id — update (org-scoped; foreign id → 404).
 */
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const parsed = htmlSnippetUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const snippetId = req.params.id as string;
    const existing = await prisma.htmlSnippet.findFirst({
      where: { id: snippetId, organizationId: req.organizationId! },
    });
    if (!existing) {
      // Non-enumerating: a foreign-org id is indistinguishable from a
      // missing one (185 row's-org doctrine).
      res.status(404).json({ error: "Snippet not found" });
      return;
    }
    const snippet = await prisma.htmlSnippet.update({
      where: { id: snippetId },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        // Store clean: same APPROVED-profile strip as create.
        ...(parsed.data.html !== undefined ? { html: sanitizeApprovedWidgetHtml(parsed.data.html) } : {}),
      },
    });
    res.json(snippet);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[htmlSnippets] Error updating snippet", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * DELETE /api/html-snippets/:id — delete (org-scoped; foreign id → 404).
 * Linked widgets keep their snippetId reference and degrade gracefully to
 * `contactHtml: null` at payload time (Pitfall 7 — no FK on Widget.snippetId).
 */
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const snippetId = req.params.id as string;
    const existing = await prisma.htmlSnippet.findFirst({
      where: { id: snippetId, organizationId: req.organizationId! },
    });
    if (!existing) {
      res.status(404).json({ error: "Snippet not found" });
      return;
    }
    await prisma.htmlSnippet.delete({ where: { id: snippetId } });
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[htmlSnippets] Error deleting snippet", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
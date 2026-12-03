// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Provider Preset Catalog routes — mounted at `/api/provider-presets`.
 *
 * Mirrors the marketplace.ts pattern: list/detail are readable by any user
 * with `provider:read`; install requires `provider:write` (same gate as
 * manual provider create). Install creates a `Provider` row from the preset
 * (baseUrl/type/defaultModel precompiled), encrypts the admin-supplied
 * apiKey via encryptionService, and triggers `refreshModels` for
 * OpenAI-compatible types. OAuth presets reject with 422 (manual-only);
 * Phase 257 adds two more install gates that read the shared constant rather
 * than the DB row: a retired slug answers 404 (D-09) and a preset marked
 * `supported: false` answers 422 with `error.code === "unsupported"`
 * (D-06, T-257-09). Native types (gemini/xiaomi/minimax) create the record but
 * surface a "handler pending" lastError from refreshModels.
 */
import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requirePermission } from "../middleware/rbac";
import {
  PROVIDER_PRESETS,
  providerPresetIdParamSchema,
  installProviderPresetSchema,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { logEvent } from "../services/eventLogService";
import { encrypt } from "../services/encryptionService";
import { refreshModels, isNativeHandlerPending } from "../services/providerService";
import { isVerificationStale } from "../services/providerPresetVerification";

const router = Router();

type ProviderPresetEntry = (typeof PROVIDER_PRESETS)[number];

/**
 * Phase 257 (PROV-01, D-01/D-09) — slug → constant entry. The constant is the
 * single source of the verification metadata (`verification` lives here, not
 * in a Prisma column) and the filter for retired slugs: a row whose slug is
 * absent here is invisible to the API without any DELETE on the DB.
 */
const PRESETS_BY_SLUG = new Map<string, ProviderPresetEntry>(
  PROVIDER_PRESETS.map((preset) => [preset.id, preset] as const),
);

// All catalog routes require authentication
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// GET / — list all presets, augmented with `isInstalled` (Provider with same name exists)
// plus `supported` and `verification.stale` merged from the shared constant.
router.get("/", requirePermission("provider:read"), async (_req: Request, res: Response) => {
  try {
    const presets = await prisma.providerPreset.findMany({
      where: { slug: { in: [...PRESETS_BY_SLUG.keys()] } },
      orderBy: { name: "asc" },
    });
    if (presets.length === 0) {
      res.json([]);
      return;
    }
    // Single query to check which preset names already have a Provider row — no N+1.
    const presetNames = presets.map((p) => p.name);
    const installedProviders = await prisma.provider.findMany({
      where: { name: { in: presetNames } },
      select: { name: true },
    });
    const installedSet = new Set(installedProviders.map((p) => p.name));
    // The JS filter is not redundant with the `where`: a mock or an unexpected
    // row with an unknown slug must never reach the client (D-09, T-257-02).
    // Slugs compare by exact string equality — no trim, no case folding.
    res.json(
      presets.flatMap((row) => {
        const preset = PRESETS_BY_SLUG.get(row.slug);
        if (!preset) return [];
        const verification = preset.verification;
        return [
          {
            ...row,
            isInstalled: installedSet.has(row.name),
            supported: preset.supported,
            verification: verification
              ? { ...verification, stale: isVerificationStale(verification.date) }
              : null,
          },
        ];
      }),
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[providerPresets] Error listing presets", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /:presetId — single preset detail
router.get("/:presetId", requirePermission("provider:read"), async (req: Request, res: Response) => {
  try {
    const paramResult = providerPresetIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { presetId } = paramResult.data;
    // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
    // ProviderPreset is the GLOBAL read-only catalog (no org column,
    // not in TENANT_READ_MODELS); the org-owning resource is the Provider
    // row the install creates (schema @default org, D-04).
    const preset = await prisma.providerPreset.findUnique({ where: { id: presetId } });
    if (!preset) {
      res.status(404).json({ error: "Provider preset not found" });
      return;
    }
    // Phase 257 (D-09): a retired slug is no longer readable — the constant is
    // the catalog, the DB row is only a trace.
    const presetDefinition = PRESETS_BY_SLUG.get(preset.slug);
    if (!presetDefinition) {
      res.status(404).json({ error: "Provider preset not found" });
      return;
    }
    // Phase 257 (D-01): the detail carries the same constant-owned fields as
    // the list; `isInstalled` is not computed here today and stays that way.
    const verification = presetDefinition.verification;
    res.json({
      ...preset,
      supported: presetDefinition.supported,
      verification: verification
        ? { ...verification, stale: isVerificationStale(verification.date) }
        : null,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[providerPresets] Error fetching preset", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:presetId/install — install a preset as a Provider (provider:write gate)
router.post("/:presetId/install", requirePermission("provider:write"), async (req: Request, res: Response) => {
  try {
    const paramResult = providerPresetIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { presetId } = paramResult.data;

    const parsed = installProviderPresetSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    const { name: overrideName, apiKey } = parsed.data;

    // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
    // ProviderPreset is the GLOBAL read-only catalog (no org column,
    // not in TENANT_READ_MODELS); the org-owning resource is the Provider
    // row the install creates (schema @default org, D-04).
    const preset = await prisma.providerPreset.findUnique({ where: { id: presetId } });
    if (!preset) {
      res.status(404).json({ error: "Provider preset not found" });
      return;
    }

    // Phase 257 (D-09, T-257-09): the constant is the catalog. A retired slug
    // leaves its `provider_presets` row behind as a trace, but knowing the
    // UUID must not open an install path the list already hides. Same body as
    // an unknown id — the response never reveals that the row exists.
    const presetDefinition = PRESETS_BY_SLUG.get(preset.slug);
    if (!presetDefinition) {
      res.status(404).json({ error: "Provider preset not found" });
      return;
    }

    // OAuth presets are manual-only — no install path.
    if (preset.requiresOAuth) {
      res.status(422).json({
        error: "OAuth provider — manual configuration required",
        docsUrl: preset.docsUrl,
      });
      return;
    }

    // Phase 257 (D-06, T-257-09): a preset marked unsupported (no first-party
    // verification) stays visible in the catalog but cannot be installed. The
    // nested body shape is what lets `ApiError` populate `code` — the client
    // branches on `code === "unsupported"`, never on the message text. Keep
    // the OAuth arm above a plain string: it is a different contract.
    if (presetDefinition.supported === false) {
      res.status(422).json({
        error: {
          message: "Provider preset is marked as not supported and cannot be installed",
          code: "unsupported",
        },
      });
      return;
    }

    const providerName = overrideName || preset.name;

    // 409 if a Provider with that name already exists
    const existing = await prisma.provider.findFirst({ where: { name: providerName } });
    if (existing) {
      res.status(409).json({
        error: `A provider named "${providerName}" already exists. Rename it or delete the existing one before installing this preset.`,
      });
      return;
    }

    // T-ps2-01: baseUrl comes from the seeded preset (author-controlled),
    // NOT from the request body — no admin-controlled baseUrl injection.
    const provider = await prisma.provider.create({
      data: {
        name: providerName,
        type: preset.type,
        baseUrl: preset.baseUrl ?? "",
        apiKey: apiKey ? encrypt(apiKey) : null,
        isEnabled: true,
        // CR-03 (185-05, D-04): explicit org stamp (Provider is Tier-A —
        // 185-02's disposition already noted "self-created parent").
        organizationId: req.organizationId!,
      },
    });

    // Audit log
    await logEvent("provider", provider.id, "provider.installed_from_preset", req.userId!, {
      presetId,
      presetSlug: preset.slug,
      providerName,
    });

    // Refresh models. For native types, refreshModels throws a "handler pending"
    // error — catch it, store on lastError, and still return 201 (record exists).
    if (isNativeHandlerPending(preset.type)) {
      try {
        await refreshModels(provider.id);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(`[providerPresets] Native refreshModels failed for ${provider.id}: ${message}`);
        await prisma.provider.update({ where: { id: provider.id }, data: { lastError: message } });
        // T-185-10 disposition: self-created parent — provider.id was created
        // by THIS request inside the caller's org (D-04 @default); re-read
        // cannot cross orgs.
        const updated = await prisma.provider.findUnique({ where: { id: provider.id }, include: { models: true } });
        res.status(201).json(stripApiKey(updated));
        return;
      }
    } else {
      try {
        await refreshModels(provider.id);
      } catch (err: unknown) {
        // refreshModels already stored lastError on the provider record.
        const message = err instanceof Error ? err.message : String(err);
        logger.warn(`[providerPresets] refreshModels failed for ${provider.id}: ${message}`);
      }
    }

    // T-185-10 disposition: self-created parent (same rationale above).
    const fresh = await prisma.provider.findUnique({ where: { id: provider.id }, include: { models: true } });
    res.status(201).json(stripApiKey(fresh));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[providerPresets] Error installing preset", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

function stripApiKey(p: Record<string, unknown> | null) {
  if (!p) return p;
  const { apiKey: _omit, ...rest } = p;
  return { ...rest, apiKey: _omit ? "masked" : null };
}

export default router;
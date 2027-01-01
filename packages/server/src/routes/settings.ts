// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { timingSafeEqual } from "crypto";
import axios from "axios";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import {
  getAllSettings,
  getSetting,
  invalidateGlobalConfigCache,
  updateSettings,
  upsertSystemConfigRow,
} from "../services/systemConfigService";
import { decrypt } from "../services/encryptionService";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { isAdmin } from "../utils/auth";
import prisma from "../utils/prisma";
import { probeMilvusConnection } from "../services/vectorDbProbeService";
import {
  mailTestSchema,
  languagePolicySchema,
  avatarCapSchema,
  adminPrivacySettingSchema,
  showServerErrorsSettingSchema,
  mfaPolicySchema,
  imageSettingsSchema,
  NON_ADMIN_SETTINGS_READ_KEYS,
  orgIdQuerySchema,
  vectorDbTestSchema,
  webSearchTestSchema,
  dlpModelSettingSchema,
} from "@simmetric-chat/shared";
import { sendTestEmail } from "../services/mailService";
import { logEvent } from "../services/eventLogService";
import { bulkSetConfigSchema } from "@simmetric-chat/shared";
import { resolveOllamaUrl } from "../services/providerService";
import { sendInternalServerError } from "../utils/httpError";
import { setUiLanguagePolicy } from "../services/uiLanguagePolicyService";
import { setAvatarCap } from "../services/avatarPolicyService";
import {
  resolveAutoDlpModel,
  resolveDlpModelSelection,
  resolveDlpModelState,
  type ResolvedDlpModel,
} from "../services/dlpModelService";
import { isImageEgressBlocked } from "../services/images/egressGuard";
import { normalizeSearxngUrl, SEARXNG_TIMEOUT_MS } from "../services/webSearchUrl";
import {
  classifyWebSearchResponse,
  classifyWebSearchError,
  WEB_SEARCH_DETAIL,
  type WebSearchTestResult,
} from "../services/webSearchErrorClassifier";
import { guardSearxngRequest } from "../services/webSearchGuard";
import { logWebSearchFailure } from "../services/webSearchFailureLog";

const router = Router();

/**
 * Constant-time comparison of the X-Collector-Secret header (code review
 * CR-01/CR-02): both collector endpoints below return decrypted credentials
 * (a provider API key, the pgvector DATABASE_URL, the vector-DB API key), so
 * they cannot stay open. The collector is a service-to-service caller with no
 * principal; the project's established internal-auth mechanism is the shared
 * COLLECTOR_SECRET, compared in constant time.
 */
function secretEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function requireCollectorSecret(req: Request, res: Response): boolean {
  const presented = String(req.headers["x-collector-secret"] ?? "");
  if (!secretEquals(presented, getEnv().COLLECTOR_SECRET)) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

// GET /api/system/embedding-config — returns the active embedding provider config
// (internal: called by the collector, authenticated by X-Collector-Secret)
router.get("/embedding-config", async (req: Request, res: Response) => {
  if (!requireCollectorSecret(req, res)) return;
  try {
    const providerSetting = await getSetting("EMBEDDING_PROVIDER");
    const modelSetting = await getSetting("EMBEDDING_MODEL");
    const embeddingProviderType = providerSetting.value || "local";
    const embeddingModel = modelSetting.value || "";

    // Local embedding: return the model from SystemConfig so the collector
    // uses the model set in the settings page (not just the collector's .env).
    if (embeddingProviderType === "local") {
      res.json({
        providerId: "local",
        model: embeddingModel || "Xenova/all-MiniLM-L6-v2",
        type: "local",
        baseUrl: null,
        apiKey: null,
      });
      return;
    }

    // Ollama: resolve from the Provider table if available, otherwise
    // return a config using the model from SystemConfig + env OLLAMA_BASE_URL.
    if (embeddingProviderType === "ollama") {
      const provider = await prisma.provider.findFirst({
        where: {
          isEnabled: true,
          type: "ollama",
        },
        include: {
          models: {
            where: { isEmbedding: true, isEnabled: true, isAvailable: true },
            orderBy: { isDefault: "desc" },
          },
        },
      });

      if (provider && provider.models.length > 0) {
        const baseUrl = resolveOllamaUrl(provider.baseUrl);
        res.json({
          providerId: provider.id,
          model: embeddingModel || provider.models[0]!.name,
          type: "ollama",
          baseUrl,
          apiKey: null,
        });
        return;
      }

      // No Provider record — fall back to env-based Ollama config
      const env = getEnv();
      res.json({
        providerId: "ollama-env",
        model: embeddingModel || env.EMBEDDING_MODEL || "nomic-embed-text",
        type: "ollama",
        baseUrl: resolveOllamaUrl(env.OLLAMA_BASE_URL),
        apiKey: null,
      });
      return;
    }

    // OpenAI and other remote providers: require a Provider record
    const provider = await prisma.provider.findFirst({
      where: {
        isEnabled: true,
        type: embeddingProviderType,
      },
      include: {
        models: {
          where: { isEmbedding: true, isEnabled: true, isAvailable: true },
          orderBy: { isDefault: "desc" },
        },
      },
    });

    if (!provider || provider.models.length === 0) {
      res.status(404).json({ error: "No embedding provider configured" });
      return;
    }

    const apiKey = provider.apiKey ? decrypt(provider.apiKey) : null;
    const baseUrl = provider.type === "ollama" ? resolveOllamaUrl(provider.baseUrl) : provider.baseUrl;

    res.json({
      providerId: provider.id,
      model: embeddingModel || provider.models[0]!.name,
      type: provider.type,
      baseUrl,
      apiKey,
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[settings] Error fetching embedding config", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/system/settings/vector-db-config — returns the active vector database provider config
// (internal: called by the collector, authenticated by X-Collector-Secret)
router.get("/vector-db-config", async (req: Request, res: Response) => {
  if (!requireCollectorSecret(req, res)) return;
  try {
    const providerSetting = await getSetting("VECTOR_DB_PROVIDER");
    const urlSetting = await getSetting("VECTOR_DB_URL");
    const apiKeySetting = await getSetting("VECTOR_DB_API_KEY");

    const provider = providerSetting.value || "lancedb";
    let url: string | undefined = urlSetting.value || undefined;
    let apiKey: string | undefined = apiKeySetting.value || undefined;
    // D-02 (Phase 91-01): pgvector URL is sourced from the server's DATABASE_URL
    // at runtime. The "collector env has no DATABASE_URL" rule (CLAUDE.md
    // collector) stays literally true: the collector fetches this endpoint and
    // connects to PG, never reads DATABASE_URL from its own env.
    if (provider === "pgvector") {
      url = getEnv().DATABASE_URL;
      apiKey = undefined; // pgvector does not use an API key
    }
    // Phase 223 (D-02): milvus URL resolution order — the settings value
    // (runtime config, DB > ENV) wins; fall back to env VECTOR_DB_URL, then
    // to the env/compose alias MILVUS_URL. The bearer token rides the SAME
    // runtime-config slot as the other providers (VECTOR_DB_API_KEY).
    if (provider === "milvus") {
      url = urlSetting.value || getEnv().VECTOR_DB_URL || getEnv().MILVUS_URL;
    }

    res.json({ provider, url, apiKey });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[settings] Error fetching vector DB config", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// All settings routes require authentication. The WRITE routes are gated
// per-route with requireAdmin (below); the READ route is permission-aware
// (settings-panel logout fix): admins get the full console payload, non-admins
// get the NON_ADMIN_SETTINGS_READ_KEYS subset (readOnly forced). The two
// unauthenticated collector endpoints (embedding-config / vector-db-config)
// stay public and sit ABOVE this router gate.
router.use(authMiddleware, tenantContextMiddleware);

// Phase 252 (S-251-14): orgIdQuerySchema and vectorDbTestSchema live in the
// shared barrel — no local declarations here.

// WR-02 (183-REVIEW Fix Round 1): uuid-shape validation alone let a
// valid-uuid UNKNOWN organizationId through — the PUT then died as a raw
// P2003 FK violation (500 with Prisma driver internals) and the GET
// returned a global-equivalent view mislabeled as org-resolved. Both org
// surfaces now resolve the org (cheap findFirst on organizations, live
// rows only — deletedAt: null soft-delete norm) before doing any work;
// unknown org → 400 "Organization not found" (repo error shape: one-line
// string error, no driver details leaked).
async function resolveOrgIdOr400(
  organizationId: string,
  res: Response,
): Promise<boolean> {
  const org = await prisma.organization.findFirst({
    where: { id: organizationId, deletedAt: null },
  });
  if (!org) {
    res.status(400).json({ error: "Organization not found" });
    return false;
  }
  return true;
}

// GET /api/system/settings — retrieve system settings (permission-aware read).
// Optional ?organizationId=<uuid> returns the org-resolved view (cascade
// tenant > global > ENV > default) with a per-entry `source` flag (D-05).
// • Admin (isAdmin — admin:settings holder): the full payload, byte-identical
//   to the pre-fix output (global view has no source field — Pitfall P2).
// • Non-admin: ONLY the NON_ADMIN_SETTINGS_READ_KEYS subset (non-sensitive
//   keys consumed by non-admin-reachable surfaces — appearance branding,
//   ChatPanel header, UnifiedUploadPage's upload-toggle probe), every entry
//   readOnly:true (non-admins hold no settings write-path — anti-mismatch
//   rule: never enable a form the server 403s). Secrets (SMTP_PASS,
//   LLM_API_KEY, JWT_SECRET, ...) can never reach a non-admin response —
//   they are not on the whitelist.
// • The org-scoped view (?organizationId=) stays an ADMIN-only console
//   surface (fail-closed 403 for non-admins — tenant cascade is not a
//   per-user concern).
router.get("/", async (req: Request, res: Response) => {
  try {
    const orgParam = req.query.organizationId;
    if (orgParam !== undefined) {
      if (!isAdmin(req.user)) {
        res.status(403).json({ error: "Admin access required" });
        return;
      }
      const orgId = Array.isArray(orgParam) ? orgParam[0] : orgParam;
      const parsed = orgIdQuerySchema.safeParse({ organizationId: orgId });
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid organizationId",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }
      // WR-02 (Fix Round 1): unknown org → 400 (a uuid-shaped id that does
      // not resolve must not return a global-equivalent view labeled as an
      // org view).
      if (!(await resolveOrgIdOr400(parsed.data.organizationId, res))) return;
      const settings = await getAllSettings(parsed.data.organizationId);
      res.json(settings);
      return;
    }
    const settings = await getAllSettings();
    if (!isAdmin(req.user)) {
      // Permission-aware subset: whitelist-filtered, readOnly forced.
      res.json(
        settings
          .filter((s) => (NON_ADMIN_SETTINGS_READ_KEYS as readonly string[]).includes(s.key))
          .map((s) => ({ ...s, readOnly: true })),
      );
      return;
    }
    res.json(settings);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// PUT /api/system/settings — update system settings (ADMIN-only — the write
// surface never opens to the visibility lattice; the MODIFY lattice grants
// nothing below admin:settings for appearance, so a non-admin PUT has no
// reachable form).
// Phase 183 (SAAS-02, D-04): configs[] items may carry an optional
// organizationId (shared bulkSetConfigSchema, uuid-validated). It rides the
// parsed data into updateSettings untouched — tenant-row vs global-row
// routing is the service's single-write-helper concern. No route logic
// beyond the pre-existing schema gate; { updated, rejected } partial-success
// shape kept (repo API-shape convention). ALWAYS_READONLY keys are rejected
// for org-scoped items too (D-11 — service-side, probed below). WR-02 (Fix
// Round 1): org existence is validated BEFORE updateSettings — unknown org
// → 400 "Organization not found" instead of a raw P2003 500.
router.put("/", requireAdmin, async (req: Request, res: Response) => {
  try {
    const parsed = bulkSetConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      // Phase 252 plan 15 (T-252-33): the additive `message` field carries the
      // explicit text of the first issue (e.g. a duplicated config key) so the
      // client can surface it; `error` and `details` stay byte-identical.
      res.status(400).json({
        error: "Invalid request body",
        details: parsed.error.flatten().fieldErrors,
        message: parsed.error.issues[0]?.message,
      });
      return;
    }

    // WR-02 (Fix Round 1): every org-scoped item's organizationId must
    // resolve to a live org BEFORE any write is attempted. Pre-fix, an
    // unknown org escaped validation and the helper's create died as a raw
    // P2003 FK error → 500 with Prisma driver internals. One check per
    // DISTINCT org id (cheap findFirst each); unknown org → 400 — a whole-
    // request client error, not a per-item rejection (the client targeted
    // an org that does not exist; no item in the batch is meaningfully
    // writable against it).
    const requestedOrgIds = [
      ...new Set(
        parsed.data.configs
          .map((c) => c.organizationId)
          .filter((id): id is string => typeof id === "string"),
      ),
    ];
    for (const orgId of requestedOrgIds) {
      if (!(await resolveOrgIdOr400(orgId, res))) return;
    }

    const result = await updateSettings(parsed.data.configs);

    // Phase 252 plan 04 (S-251-06, D-03, T-252-09): a security-relevant config
    // change must leave a trace. One audit row per key that was ACTUALLY
    // updated (rejected keys are absent from `result.updated`), emitted from
    // the route because only the route holds the acting user. The metadata
    // carries the key NAME and the target organization — never the value in
    // any form: SMTP_PASS is ciphertext at the write seam (systemConfigService)
    // and a ciphertext in the audit log is still a leaked secret. logEvent
    // never throws to the caller, so a failed audit write cannot break the
    // response; Promise.all keeps the added latency to one round trip.
    // Phase 252 plan 15 (T-252-33): the audited organization is the one the
    // SERVICE reports it actually wrote (`AppliedSettingsEntry.organizationId`),
    // never a key→org map rebuilt from the request — that map's last-duplicate-
    // wins order could label a write with a scope it never touched. Duplicate
    // keys are rejected upstream by bulkSetConfigSchema, so each entry here is
    // unambiguous.
    await Promise.all(
      result.updated.map((entry) =>
        logEvent("system_config", entry.key, "config.updated", req.userId ?? null, {
          key: entry.key,
          organizationId: entry.organizationId,
        }),
      ),
    );

    // Return 200 with both updated and rejected — frontend handles partial success
    res.json({
      updated: result.updated,
      rejected: result.rejected,
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/languages — dedicated admin write surface for the
// instance UI-language policy (Phase 255, LANG-01, D-06/D-08). The body is the
// WHOLE policy; the two keys are global-only, so an organizationId body key
// (rejected by the strict schema) or an organizationId query param is an
// explicit 400 — never a 200 with a rejected[] item. The generic bulk PUT is
// NOT a second write path: bulkSetConfigSchema rejects both keys upstream.
// The 200 is the RESOLVED policy echo (D-10), exactly
// { enabledLanguages, defaultUiLanguage } — the same shape the public
// auth-config seam and Phase 256 consume.
router.put("/languages", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract (D-06): an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the language policy",
      });
      return;
    }
    const parsed = languagePolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid language policy",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    const resolved = await setUiLanguagePolicy(parsed.data);
    await Promise.all([
      logEvent("system_config", "UI_LANGUAGES_ENABLED", "config.updated", req.userId ?? null, {
        key: "UI_LANGUAGES_ENABLED",
        organizationId: null,
      }),
      logEvent("system_config", "UI_DEFAULT_LANGUAGE", "config.updated", req.userId ?? null, {
        key: "UI_DEFAULT_LANGUAGE",
        organizationId: null,
      }),
    ]);
    res.json(resolved);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/avatar-cap — dedicated admin write surface for the
// instance profile-image size cap (Phase 259, PROF-01). The body is the WHOLE
// cap ({ maxSizeKb: number | null }); the key is global-only, so an
// organizationId body key (rejected by the strict schema) or an
// organizationId query param is an explicit 400. The server clamps into
// [64, 5120] KB before persisting, invalidates the global config cache after
// every write, and the 200 is the stored + effective echo
// { maxSizeKb, maxAvatarBytes }. The generic bulk PUT is NOT a second write
// path: bulkSetConfigSchema rejects the key and updateSettings rejects it
// again for any service caller (defence in depth).
router.put("/avatar-cap", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract: an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the avatar cap",
      });
      return;
    }
    const parsed = avatarCapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid avatar cap",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    const echo = await setAvatarCap(parsed.data.maxSizeKb);
    await logEvent("system_config", "AVATAR_MAX_SIZE_KB", "config.updated", req.userId ?? null, {
      key: "AVATAR_MAX_SIZE_KB",
      organizationId: null,
    });
    res.json(echo);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/images — dedicated admin write surface for the
// instance-wide generated-image retention and per-workspace storage quota
// (Phase 264, IMG-03, D-11/D-12/D-13). The body is the WHOLE pair
// ({ retentionDays: number | null, quotaMb: number | null }); both keys are
// global-only, so an organizationId body key (rejected by the strict schema)
// or an organizationId query param is an explicit 400. `null` writes the empty
// sentinel (a row is never deleted): OFF for retention, UNLIMITED for quota.
// The global config cache is invalidated per key after every write, and the
// 200 is the effective echo. The generic bulk PUT is NOT a second write path:
// bulkSetConfigSchema rejects both keys and updateSettings rejects them again
// for any service caller (defence in depth — T-264-08).
router.put("/images", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract: an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for image settings",
      });
      return;
    }
    const parsed = imageSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid image settings",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    const retentionStored =
      parsed.data.retentionDays === null ? "" : String(parsed.data.retentionDays);
    const quotaStored = parsed.data.quotaMb === null ? "" : String(parsed.data.quotaMb);

    await upsertSystemConfigRow(prisma, {
      key: "image_retention_days",
      value: retentionStored,
    });
    await upsertSystemConfigRow(prisma, {
      key: "image_quota_mb",
      value: quotaStored,
    });
    await Promise.all([
      invalidateGlobalConfigCache("image_retention_days"),
      invalidateGlobalConfigCache("image_quota_mb"),
    ]);
    await Promise.all([
      logEvent("system_config", "image_retention_days", "config.updated", req.userId ?? null, {
        key: "image_retention_days",
        organizationId: null,
      }),
      logEvent("system_config", "image_quota_mb", "config.updated", req.userId ?? null, {
        key: "image_quota_mb",
        organizationId: null,
      }),
    ]);

    // The effective echo: "" (or a stored 0) for quota means unlimited, so the
    // panel's OFF/unlimited status line is derived from the same meaning the
    // resolver applies.
    const quotaEffective = quotaStored === "" || Number(quotaStored) === 0 ? null : Number(quotaStored);
    res.json({
      retentionDays: retentionStored === "" ? null : Number(retentionStored),
      quotaMb: quotaEffective,
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/admin-privacy — dedicated admin write surface for
// the instance admin-privacy mode (Phase 277, RBAC-03, D-03). The body is the
// WHOLE setting ({ mode: "full" | "explicit" | "none" }); the key is
// global-only, so an organizationId body key (rejected by the strict schema)
// or an organizationId query param is an explicit 400. The write persists the
// global row (organizationId null), invalidates the config cache, emits a
// key-name-only config.updated audit row (never the value), and the 200 is the
// resolved echo { mode }. The generic bulk PUT is NOT a second write path:
// bulkSetConfigSchema rejects the key and updateSettings rejects it again for
// any service caller (defence in depth — T-277-01).
router.put("/admin-privacy", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract: an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the admin privacy mode",
      });
      return;
    }
    const parsed = adminPrivacySettingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid admin privacy mode",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    await upsertSystemConfigRow(prisma, {
      key: "ADMIN_PRIVACY_MODE",
      value: parsed.data.mode,
    });
    await invalidateGlobalConfigCache("ADMIN_PRIVACY_MODE");
    await logEvent("system_config", "ADMIN_PRIVACY_MODE", "config.updated", req.userId ?? null, {
      key: "ADMIN_PRIVACY_MODE",
      organizationId: null,
    });
    res.json({ mode: parsed.data.mode });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/server-errors — dedicated admin write surface for
// the global SHOW_SERVER_ERRORS diagnostics flag (Phase 290, DIAG-01,
// D-01/D-02). The body is the WHOLE setting ({ enabled: boolean }); the key is
// global-only, so an organizationId body key (rejected by the strict schema)
// or an organizationId query param is an explicit 400. The write persists the
// global row (organizationId null) as "true"/"false", invalidates the config
// cache, emits a key-name-only config.updated audit row (never the value), and
// the 200 echoes { enabled }. The generic bulk PUT is NOT a second write path:
// bulkSetConfigSchema rejects the key and updateSettings rejects it again for
// any service caller (defence in depth — T-290-04).
router.put("/server-errors", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract: an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the server errors setting",
      });
      return;
    }
    const parsed = showServerErrorsSettingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid server errors setting",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    await upsertSystemConfigRow(prisma, {
      key: "SHOW_SERVER_ERRORS",
      value: String(parsed.data.enabled),
    });
    await invalidateGlobalConfigCache("SHOW_SERVER_ERRORS");
    await logEvent("system_config", "SHOW_SERVER_ERRORS", "config.updated", req.userId ?? null, {
      key: "SHOW_SERVER_ERRORS",
      organizationId: null,
    });
    res.json({ enabled: parsed.data.enabled });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/two-factor-policy — dedicated admin write surface
// for the global 2FA policy (Phase 279, SEC-04, D-16/D-17/T-279-09). The body
// is the WHOLE policy ({ requirement: "optional" | "instance" | "roles",
// roleIds: string[] }); the key is global-only, so an organizationId body key
// (rejected by the strict schema) or an organizationId query param is an
// explicit 400. The write persists the global row (organizationId null,
// JSON-encoded), invalidates the config cache, emits a key-name-only
// config.updated audit row (never the policy value), and the 200 is the
// resolved echo with sorted, deduped roleIds. The generic bulk PUT is NOT a
// second write path: bulkSetConfigSchema rejects the key and updateSettings
// rejects it again for any service caller (defence in depth).
router.put("/two-factor-policy", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract (D-16): an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the 2FA policy",
      });
      return;
    }
    const parsed = mfaPolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid 2FA policy",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    // Deterministic echo (Edge ordering): roleIds sorted ascending and deduped.
    // The shared schema transform already sorts/dedupes; the explicit sort keeps
    // the echo contract pinned even if the transform changes.
    const resolved = {
      requirement: parsed.data.requirement,
      roleIds: [...parsed.data.roleIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    };
    await upsertSystemConfigRow(prisma, {
      key: "MFA_POLICY",
      value: JSON.stringify(resolved),
    });
    await invalidateGlobalConfigCache("MFA_POLICY");
    await logEvent("system_config", "MFA_POLICY", "config.updated", req.userId ?? null, {
      key: "MFA_POLICY",
      organizationId: null,
    });
    res.json(resolved);
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// GET /api/system/settings/dlp-model — dedicated admin read surface for the
// global DLP analysis model (Phase 280, DLP-01, D-01/D-05). Returns the
// normalized setting, the resolved target with its server-computed cloud
// classification (or null), the runtime egress flag read only through
// isImageEgressBlocked() and the server-classified selectable options list.
// Global-only: an organizationId query param is an explicit 400.
router.get("/dlp-model", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the DLP model setting",
      });
      return;
    }
    res.json(await resolveDlpModelState());
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// PUT /api/system/settings/dlp-model — dedicated admin write surface for the
// global DLP analysis model (Phase 280, DLP-01, D-01/D-04/D-05/D-14). The body
// is the WHOLE setting ({ providerId, model, allowCloud }); the key is
// global-only, so an organizationId body key (rejected by the strict schema)
// or an organizationId query param is an explicit 400. The requested target is
// resolved against the provider rows BEFORE any write: unresolvable -> 400
// dlp_model_unresolvable; cloud without allowCloud -> 400 cloud_opt_in_required;
// local targets normalize allowCloud to false; auto stores the empty sentinel.
// A cloud save is never rejected solely because NETWORK_EGRESS_BLOCKED is set
// (the runtime gate prevails; the echo reports egressBlocked). The write
// persists the global row (organizationId null), invalidates the config cache,
// emits a key-name-only config.updated audit row (never the value) and the 200
// is the resolved echo { setting, resolved, egressBlocked } with no provider
// URL or API key. The generic bulk PUT is NOT a second write path:
// bulkSetConfigSchema rejects the key and updateSettings rejects it again for
// any service caller (defence in depth — T-280-12).
router.put("/dlp-model", requireAdmin, async (req: Request, res: Response) => {
  try {
    // Global-only by contract: an org target is never accepted.
    if (req.query.organizationId !== undefined) {
      res.status(400).json({
        error: "organizationId is not supported for the DLP model setting",
      });
      return;
    }
    const parsed = dlpModelSettingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid DLP model setting",
        details: parsed.error.flatten().fieldErrors,
        // An unrecognized_keys issue (e.g. organizationId) lands in
        // formErrors, not fieldErrors — keep the explicit message.
        message: parsed.error.issues[0]?.message,
      });
      return;
    }
    const setting = parsed.data;
    let normalizedSetting: { providerId: string; model: string; allowCloud: boolean };
    let resolvedTarget: ResolvedDlpModel | null;
    let storedValue: string;

    if (setting.providerId === "" && setting.model === "") {
      // Automatic — local Ollama sentinel persisted as the empty string.
      normalizedSetting = { providerId: "", model: "", allowCloud: false };
      resolvedTarget = await resolveAutoDlpModel();
      storedValue = "";
    } else {
      resolvedTarget = await resolveDlpModelSelection(
        setting.providerId,
        setting.model,
      );
      if (!resolvedTarget) {
        res.status(400).json({
          error: "DLP model could not be resolved",
          code: "dlp_model_unresolvable",
        });
        return;
      }
      if (resolvedTarget.cloud && !setting.allowCloud) {
        res.status(400).json({
          error: "Cloud models require explicit opt-in",
          code: "cloud_opt_in_required",
        });
        return;
      }
      normalizedSetting = {
        providerId: setting.providerId,
        model: setting.model,
        allowCloud: resolvedTarget.cloud ? setting.allowCloud : false,
      };
      storedValue = JSON.stringify(normalizedSetting);
    }

    await upsertSystemConfigRow(prisma, {
      key: "DLP_MODEL",
      value: storedValue,
    });
    await invalidateGlobalConfigCache("DLP_MODEL");
    await logEvent("system_config", "DLP_MODEL", "config.updated", req.userId ?? null, {
      key: "DLP_MODEL",
      organizationId: null,
    });
    res.json({
      setting: normalizedSetting,
      resolved: resolvedTarget
        ? {
            providerId: resolvedTarget.providerId,
            model: resolvedTarget.model,
            cloud: resolvedTarget.cloud,
          }
        : null,
      egressBlocked: isImageEgressBlocked(),
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});


// POST /api/system/settings/mail-test — requireAdmin-gated helper action for the
// Settings → Security panel. Sends one best-effort test message; the SMTP
// error CLASS is surfaced (never credentials — secret-echo-back forbidden).
// (The gate lives inline here — the router default is authentication only.)
router.post("/mail-test", requireAdmin, async (req, res) => {
  try {
    const parsed = mailTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const result = await sendTestEmail(parsed.data.to);
    res.status(200).json({ delivered: result.delivered, carrier: result.carrier });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// POST /api/system/settings/vector-db-test — requireAdmin-gated helper action
// (Phase 223, VDB-01/SC-2, D-10): explicit connection test with the PENDING
// form values (test-before-save). Currently serves the `milvus` provider
// (SDK checkHealth over gRPC); other providers return a structured 400 —
// honest, never a fake-green (extension tracked as a deferred idea).
// Never echoes the token/payload back (secret-echo-back forbidden — IN-01
// + mail-test doctrine).
// Phase 252 (S-251-14): vectorDbTestSchema is imported from the shared barrel.
router.post("/vector-db-test", requireAdmin, async (req, res) => {
  try {
    const parsed = vectorDbTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    if (parsed.data.provider !== "milvus") {
      // Honest, non-echoing arm (IN-01 doctrine) — the other providers' test
      // arms are a deferred extension, never a fake-green.
      res.status(400).json({ error: "Connection test not supported for this provider" });
      return;
    }
    const result = await probeMilvusConnection(parsed.data.url, parsed.data.apiKey, {
      // UAT F6-A (owner decision, 2026-10-07): the settings test is
      // requireAdmin + test-before-save — the operator tests their OWN
      // local/LAN Milvus (compose/bridge/LAN = the documented self-hosted
      // topology; ollama allowLoopback precedent). The WIZARD probe-vector
      // arm keeps the STRICT default (see vectorDbProbeService — same
      // helper, default opts, T-223-01 unchanged).
      allowLoopback: true,
      allowPrivate: true,
    });
    res.status(200).json({ ok: result.ok, error: result.error });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

// POST /api/system/settings/web-search-test — requireAdmin-gated diagnostic
// action (Phase 292, SEARCH-03, D-06/D-07/D-08). Tests a draft SearXNG URL
// (test-before-save); an absent/empty draft resolves like the runtime
// (SystemConfig searxng_url → env SEARXNG_URL). The endpoint is a diagnostic:
// it is NOT gated by ALLOW_WEB_SEARCH and performs no config/cache/audit write.
// 400 is reserved for schema-shape failures; every URL/network outcome answers
// 200 with the closed { ok, code, status?, detail? } shape. `detail` is a fixed
// phrase — never the upstream body, headers, key, query or userinfo.
// SSRF guard allows loopback/private (the internal compose instance) while
// cloud-metadata/link-local/ULA stay blocked; the validated IP is pinned via
// createPinnedLookup so Host/TLS SNI keep the original hostname (D-07).
router.post("/web-search-test", requireAdmin, async (req, res) => {
  const parsed = webSearchTestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }

  // Duration covers the guard + request up to the classified result; the
  // response body stays the classified result only (no duration, no body).
  const startTime = Date.now();

  // Draft test-before-save; empty/absent resolves as the runtime does. A
  // config-resolution failure answers the canonical JSON 500 envelope (never
  // Express's default error handler) and makes no outbound call.
  const draftUrl = parsed.data.url?.trim() ?? "";
  let rawUrl = draftUrl;
  if (rawUrl === "") {
    try {
      rawUrl = (await getSetting("searxng_url")).value || getEnv().SEARXNG_URL;
    } catch (err: unknown) {
      sendInternalServerError(res, err);
      return;
    }
  }

  const normalized = normalizeSearxngUrl(rawUrl);
  if (!normalized) {
    const result: WebSearchTestResult = {
      ok: false,
      code: "invalid_url",
      detail: WEB_SEARCH_DETAIL.invalid_url,
    };
    logWebSearchFailure({
      url: null,
      result,
      durationMs: Date.now() - startTime,
      source: "test",
    });
    res.status(200).json(result);
    return;
  }

  // SSRF validation + DNS pinning — the SAME shared guarded fetch path the
  // runtime `searchSearXNG` uses (D-07/D-08). The guard returns a URL whose
  // hostname is the pinned IP; we only consume that IP and connect to the
  // ORIGINAL normalized URL through a pinned lookup (Pitfall 6: keeps
  // Host/SNI intact).
  const guarded = await guardSearxngRequest(normalized);
  if (!guarded.ok) {
    const result: WebSearchTestResult = {
      ok: false,
      code: guarded.code,
      detail: WEB_SEARCH_DETAIL[guarded.code],
    };
    logWebSearchFailure({
      url: normalized,
      result,
      durationMs: Date.now() - startTime,
      source: "test",
    });
    res.status(200).json(result);
    return;
  }

  try {
    const resp = await axios.get(normalized.toString(), {
      params: { q: "simmetric-test", format: "json", pageno: 1 },
      timeout: SEARXNG_TIMEOUT_MS,
      validateStatus: () => true,
      // Never follow redirects: the SSRF guard validated only the initial URL
      // and the pinned agent is bound to that first lookup, so a redirect would
      // be replayed against the original pinned IP while carrying the target's
      // Host/SNI (and an http→https hop would be sent with the http agent).
      // A 3xx is classified as `http_error` with its numeric status.
      maxRedirects: 0,
      ...(guarded.agents.httpAgent ? { httpAgent: guarded.agents.httpAgent } : {}),
      ...(guarded.agents.httpsAgent ? { httpsAgent: guarded.agents.httpsAgent } : {}),
    });
    const result = classifyWebSearchResponse(resp.status, resp.data);
    logWebSearchFailure({
      url: normalized,
      result,
      durationMs: Date.now() - startTime,
      body: resp.data,
      source: "test",
    });
    res.status(200).json(result);
  } catch (err: unknown) {
    const result = classifyWebSearchError(err);
    const responseBody =
      typeof err === "object" && err !== null && "response" in err
        ? (err as { response?: { data?: unknown } }).response?.data
        : undefined;
    logWebSearchFailure({
      url: normalized,
      result,
      durationMs: Date.now() - startTime,
      body: responseBody,
      source: "test",
    });
    res.status(200).json(result);
  }
});

export default router;
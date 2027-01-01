// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
// Phase 203 (MCC-01/03): pricing sub-routes — provider:write/read gated.
import { invalidatePricingCache } from "../services/modelPricingService";
import { execFile } from "node:child_process";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin, requirePermission } from "../middleware/rbac";
import { assertSectionModify } from "../services/visibilityService"; // Phase 219 (SETP-02): section-modify gate
import { createProviderSchema, updateProviderSchema, probeProviderSchema, updateProviderModelSchema } from "@simmetric-chat/shared";
import { imageModelCatalogSchema } from "@simmetric-chat/shared";
import { requireFeature } from "../middleware/license";
import { maskApiKey } from "../services/encryptionService";
import * as providerService from "../services/providerService";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { isImageEgressBlocked } from "../services/images/egressGuard";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";
import { revokeUserProviderKeysForProvider } from "../services/userProviderKeyService";
import { updateModelPricingSchema } from "@simmetric-chat/shared";
import type { ProgressResponse } from "ollama";
import { sendInternalServerError } from "../utils/httpError";

const router = Router();

// All provider routes require authentication
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// GET /models/available — all enabled providers with their enabled+available models (for chat model selector)
// Must be before /:id routes to avoid route conflicts
router.get("/models/available", requirePermission("provider:read"), async (req: Request, res: Response) => {
  try {
    // Phase 273 (PROV-02, D-03/D-06): best-effort Ollama catalogue refresh on
    // the read path (chat users lack provider:write). The helper is throttled,
    // single-flighted, air-gap-safe and swallows its own errors; the inner
    // try/catch guarantees a sync failure never fails the listing.
    try {
      await providerService.refreshOllamaModelsBestEffort();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn("[providers] Ollama auto-refresh failed", { error: message });
    }
    // Phase 209 (CLOUD-02, D-03): user-scoped picker surface — the SAME
    // enablement truth the orchestrator gate enforces; local models never
    // filtered. Absent req.userId (theoretical) = legacy behavior.
    const providers = await providerService.listAvailableProviders(req.userId);
    res.json(providers);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[providers] Error listing available models", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /models/image — Phase 264 (IMG-04, D-03/D-28): the image-model catalog
// the composer picks from. A DEDICATED gate on purpose — `image:generate` +
// `image_generation`, never `provider:read`: whoever may generate an image
// must be able to choose a model without admin provider privileges. Must be
// before /:id routes (same reason as /models/available).
router.get(
  "/models/image",
  requirePermission("image:generate"),
  requireFeature("image_generation"),
  async (_req: Request, res: Response) => {
    try {
      const models = await providerService.listImageModels();
      res.json(imageModelCatalogSchema.parse({ models }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[providers] Error listing image models", { error: message });
      res.status(500).json({ error: "Internal server error" });
    }
  },
);

// POST /probe — Phase 258 (PROV-07, D-06): dry-run discovery BEFORE saving.
// Must be before /:id routes to avoid route conflicts (same reason as
// /models/available). The key arrives in the body and is never persisted or
// echoed: the response is { ok, models?, error? } with the error redacted.
router.post("/probe", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  const parsed = probeProviderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
    return;
  }
  const result = await providerService.probeDiscovery(parsed.data);
  res.json(result);
});

// Helper: mask API keys in provider response
function maskProvider(p: Record<string, unknown> | null) {
  if (!p) return p;
  const { apiKey, ...rest } = p;
  return { ...rest, apiKey: apiKey ? maskApiKey(apiKey as string) : null };
}

// Phase 252 plan 04 (S-251-07, T-252-10): host-only projection of a provider
// endpoint for the endpoint-change audit event — never the path, never any
// userinfo embedded in the URL. A malformed value degrades to "" rather than
// throwing inside a fire-and-forget audit call.
function endpointHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "";
  }
}

/**
 * The origin (scheme + host + port) the outbound client actually targets. The
 * personal-key revocation is keyed on THIS, not on the raw stored string: a
 * path-only edit cannot send a key to a different host, so it must not destroy
 * users' credentials (review finding — over-broad destructive trigger). A
 * malformed value yields "" and therefore differs from any real origin.
 */
function endpointOrigin(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return "";
  }
}

// Helper: load the path model ONLY when it is reachable through the caller's
// tenant. ProviderModel.organizationId is never stamped at creation (schema
// default DEFAULT_ORG_ID) and the tenant extension SKIPS findUnique by design,
// so the scoped parent `provider.findFirst` is the only usable route-level
// gate today (T-185-10 404-hide, same pattern as the pricing trio). Returns
// null when the parent provider is invisible to the caller's tenant or the
// model is not owned by that provider.
async function loadModelForProvider(providerId: string, modelId: string) {
  const provider = await prisma.provider.findFirst({ where: { id: providerId } });
  if (!provider) return null;
  const model = await providerService.getModelById(modelId);
  if (!model || model.providerId !== provider.id) return null;
  return model;
}

// Helper: run `docker exec <OLLAMA_CONTAINER_NAME> ollama login` via the host
// Docker socket (mounted in docker-compose.yml — the COOLIFY compose leaves it
// commented out: Ollama Cloud login also needs a matching OLLAMA_CONTAINER_NAME
// pointing at the real container). T-lwy-01/02: command args are fully static —
// container name comes from the Zod-validated env var, NOT from the request;
// execFile (not exec) prevents shell injection. T-lwy-04: 15s timeout + 1MB
// maxBuffer cap a stuck `ollama login` process.
// Returns { status: "pending", connectUrl } when stdout contains an
// https://ollama.com/connect?... URL, or { status: "authenticated" } when
// the daemon is already signed in (no URL in output).
// 20261014-oll: the URL is now extracted from stdout on BOTH the success path
// AND the timeout path — `ollama login` prints the connect URL and then WAITS
// for the ollama.com connect to complete, so the 15s cap can kill the process
// with the URL already printed; rejecting on timeout threw that URL away and
// turned the ordinary PENDING flow into a 500. Failure causes are additionally
// mapped to named tokens (OLLAMA_CONTAINER_NOT_FOUND / OLLAMA_CONTAINER_STOPPED
// / DOCKER_DAEMON_UNREACHABLE / OLLAMA_LOGIN_TIMEOUT) so respondOllamaLoginError
// can answer with an actionable body instead of a bare 500.
async function runOllamaLogin(
  providerId: string,
): Promise<{ status: "pending" | "authenticated"; connectUrl?: string }> {
  const provider = await providerService.getProvider(providerId);
  if (!provider) {
    throw new Error("Provider not found");
  }
  if (provider.type !== "ollama") {
    throw new Error("Ollama Cloud login is only supported for Ollama providers");
  }

  const containerName = getEnv().OLLAMA_CONTAINER_NAME;

  return new Promise((resolve, reject) => {
    execFile(
      "docker",
      ["exec", containerName, "ollama", "login"],
      { timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const match = stdout.match(/https:\/\/ollama\.com\/connect\?[^\s]+/);

        if (err) {
          const stderrText = stderr?.trim() || err.message;
          // ENOENT = the docker binary is not on PATH (non-Docker deployment).
          if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            reject(new Error("DOCKER_UNAVAILABLE"));
            return;
          }
          // execFile timeout → err.killed === true (SIGTERM). Do NOT lose the
          // connect URL that was printed before the kill.
          const timedOut = Boolean((err as unknown as { killed?: boolean }).killed);
          if (timedOut && match) {
            resolve({ status: "pending", connectUrl: match[0] });
            return;
          }
          if (/No such container|does not exist/i.test(stderrText)) {
            reject(
              new Error(
                `OLLAMA_CONTAINER_NOT_FOUND: ${stderrText} (OLLAMA_CONTAINER_NAME="${containerName}" — set it to the real Ollama container name, or run 'ollama login' manually inside the Ollama container)`,
              ),
            );
            return;
          }
          if (/is not running/i.test(stderrText)) {
            reject(new Error(`OLLAMA_CONTAINER_STOPPED: ${stderrText}`));
            return;
          }
          if (
            /Cannot connect to the Docker daemon|failed to connect to the docker API|dial unix .*docker\.sock|permission denied while trying to connect/i.test(stderrText)
          ) {
            reject(
              new Error(
                `DOCKER_DAEMON_UNREACHABLE: ${stderrText} (mount /var/run/docker.sock into the server container, or run 'ollama login' manually inside the Ollama container)`,
              ),
            );
            return;
          }
          if (timedOut) {
            reject(new Error(`OLLAMA_LOGIN_TIMEOUT: ${stderrText}`));
            return;
          }
          reject(new Error(stderrText));
          return;
        }
        if (match) {
          resolve({ status: "pending", connectUrl: match[0] });
        } else {
          resolve({ status: "authenticated" });
        }
      },
    );
  });
}

// Shared responder for the Ollama Cloud login endpoints (POST + status GET):
// maps the named failure tokens of runOllamaLogin to actionable statuses and
// bodies (code + details ride the ApiError envelope the frontend surfaces),
// and keeps the historical 404/400/501/500 arms byte-identical.
function respondOllamaLoginError(res: Response, message: string, verb: string): void {
  if (message === "Provider not found") {
    res.status(404).json({ error: "Provider not found" });
    return;
  }
  if (message === "Ollama Cloud login is only supported for Ollama providers") {
    res.status(400).json({ error: message });
    return;
  }
  if (message === "DOCKER_UNAVAILABLE") {
    res.status(501).json({
      error: "Ollama Cloud login is only available in Docker deployments. Run 'ollama login' on the Ollama host manually.",
    });
    return;
  }
  if (message.startsWith("OLLAMA_CONTAINER_NOT_FOUND")) {
    res.status(400).json({
      error: `Ollama container not found on the Docker host — set OLLAMA_CONTAINER_NAME to the real Ollama container name, or run 'ollama login' manually inside the Ollama container.`,
      details: message,
      code: "OLLAMA_CONTAINER_NOT_FOUND",
    });
    return;
  }
  if (message.startsWith("DOCKER_DAEMON_UNREACHABLE")) {
    res.status(503).json({
      error: `Docker daemon unreachable from the server container — mount /var/run/docker.sock into the server, or run 'ollama login' manually inside the Ollama container.`,
      details: message,
      code: "DOCKER_DAEMON_UNREACHABLE",
    });
    return;
  }
  if (message.startsWith("OLLAMA_CONTAINER_STOPPED")) {
    res.status(503).json({
      error: "The Ollama container exists but is not running — start it and retry.",
      details: message,
      code: "OLLAMA_CONTAINER_STOPPED",
    });
    return;
  }
  if (message.startsWith("OLLAMA_LOGIN_TIMEOUT")) {
    res.status(504).json({
      error: "'ollama login' did not complete within 15s and printed no connect URL — verify the Ollama container is healthy and retry, or run 'ollama login' manually inside the Ollama container.",
      details: message,
      code: "OLLAMA_LOGIN_TIMEOUT",
    });
    return;
  }
  logger.error("[providers] Error " + verb + " Ollama Cloud login", { error: message });
  res.status(500).json({ error: "Internal server error" });
}

// GET / — List all providers
router.get("/", requirePermission("provider:read"), async (_req: Request, res: Response) => {
  try {
    const providers = await providerService.listProviders();
    res.json(providers.map(maskProvider));
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[providers] Error listing providers", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /:id — Get single provider
router.get("/:id", requirePermission("provider:read"), async (req: Request, res: Response) => {
  try {
    const provider = await providerService.getProvider(req.params.id as string as string);
    if (!provider) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    res.json(maskProvider(provider));
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[providers] Error getting provider", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST / — Create provider
router.post("/", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    const parsed = createProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    // quick 261112-osa: the org comes from the server-side tenant resolution
    // (tenantContextMiddleware), never from the body. Phase 258 gave
    // createProviderSchema a `superRefine` (generic requires endpointType), so
    // the schema is now a ZodEffects — unknown keys (including organizationId)
    // are STILL stripped because the stripping happens on the inner z.object.
    // todo 2026-11-29 (258 UAT test 5): a platform/bypass surface reaches this
    // handler with no resolved org. `req.organizationId!` would only silence
    // TypeScript — Prisma would apply the schema default, writing the row into
    // org 0000… where every scoped read hides it (PUT 404, DELETE 500).
    // Fail closed with the tenant 404 shape instead of writing it.
    if (!req.organizationId) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const provider = await providerService.createProvider(parsed.data, req.organizationId);
    res.status(201).json(maskProvider(provider));
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[providers] Error creating provider", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /:id — Update provider
router.put("/:id", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    const parsed = updateProviderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    // Phase 252 plan 04 (S-251-07, T-252-10): read the CURRENT row through the
    // scoped `provider.findFirst`. `providerService.getProvider` uses
    // `findUnique`, which the tenant extension skips by design — comparing
    // against it could expose another organization's host. A provider invisible
    // to the caller's tenant is a 404, exactly as if it did not exist
    // (T-185-10 404-hide).
    const providerId = req.params.id as string;
    // Phase 258 (PROV-04, D-09): the type change is gated on the model count,
    // so the scoped read must bring the models along — without the include
    // `current.models` is undefined and the 409 could never fire.
    const current = await prisma.provider.findFirst({
      where: { id: providerId },
      include: { models: { select: { id: true } } },
    });
    if (!current) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }

    // Phase 258 (PROV-04, D-09): a type change re-derives the handler. It is
    // refused — never silently "fixed" by deleting the models — while any
    // model row exists. The resulting type must also carry a concrete
    // protocol: `endpointType` may be omitted (conserve the stored value), but
    // an explicit null or an absent value with nothing stored is a 400.
    const nextType = parsed.data.type ?? current.type;
    const nextEndpointType =
      parsed.data.endpointType !== undefined ? parsed.data.endpointType : current.endpointType;
    // todo 2026-11-29 (258 WR-02): an endpointType change re-derives the
    // handler exactly like a type change — both are gated on the model count.
    const typeChanges =
      parsed.data.type !== undefined && parsed.data.type !== current.type;
    const endpointTypeChanges =
      parsed.data.endpointType !== undefined &&
      parsed.data.endpointType !== current.endpointType;
    if ((typeChanges || endpointTypeChanges) && (current.models?.length ?? 0) > 0) {
      res.status(409).json({ error: "Remove the provider's models before changing its type" });
      return;
    }

    // Phase 263 (IMG-01, D-03/D-04): a kind or engine change re-derives the
    // discovery/generation handler exactly like a type change — gate it on the
    // model count so an existing model set can never be silently reinterpreted.
    const nextKind = parsed.data.kind ?? current.kind;
    const kindChanges =
      parsed.data.kind !== undefined && parsed.data.kind !== current.kind;
    const imageEngineChanges =
      parsed.data.imageEngine !== undefined &&
      parsed.data.imageEngine !== current.imageEngine;
    if ((kindChanges || imageEngineChanges) && (current.models?.length ?? 0) > 0) {
      res.status(409).json({
        error: "Remove the provider's models before changing its kind or image engine",
      });
      return;
    }
    if (nextKind === "image") {
      const nextImageEngine =
        parsed.data.imageEngine !== undefined
          ? parsed.data.imageEngine
          : current.imageEngine;
      if (!nextImageEngine) {
        res.status(400).json({ error: "Image engine is required for an image provider" });
        return;
      }
    } else if (nextType === "generic" && nextEndpointType == null) {
      // The generic-endpointType rule is a CHAT rule: an image provider is
      // generic only in the sense that it has no chat protocol (D-04).
      res.status(400).json({ error: "Endpoint type is required for a generic provider" });
      return;
    }

    // Retargeting guard: changing the endpoint without re-entering the
    // credential would turn `provider:write` into read access to the stored
    // secret on the next outbound call. The comparison is exact on the
    // schema-normalized value — never a substring. The message is deliberately
    // English and has no i18n key: the UI surfaces it verbatim through
    // `messageFor` (252-UI-SPEC).
    const nextBaseUrl = parsed.data.baseUrl;
    let endpointChange: { oldHost: string; newHost: string; revokedUserKeys: number } | null = null;
    // Personal keys are bound to the provider's ORIGIN, so only an origin
    // change makes them reachable by a new host; a path-only edit keeps them.
    let originChanged = false;
    if (nextBaseUrl !== undefined && nextBaseUrl !== current.baseUrl) {
      if (parsed.data.apiKey === undefined) {
        res.status(400).json({ error: "Re-enter the API key to change the provider address" });
        return;
      }
      const oldOrigin = endpointOrigin(current.baseUrl);
      const newOrigin = endpointOrigin(nextBaseUrl);
      // Fail closed: an origin we cannot parse counts as CHANGED, so a
      // destructive revocation is never skipped on uncertainty (review
      // finding). Only two parseable, equal origins keep the personal keys.
      originChanged =
        oldOrigin === "" || newOrigin === "" || oldOrigin !== newOrigin;
      // Phase 252 plan 15 (S-251-07, T-252-34): DELETE-FIRST. Revoke every
      // personal key for this provider BEFORE the provider row is updated, so
      // no `resolveUserProviderKey` call can hand a user's key to the new
      // host. If the update then fails the keys are already gone — users
      // re-enter them (a visible, recoverable degradation) rather than leak
      // them; the reverse order would leave a real exfiltration window between
      // the new row's commit and the deleteMany. The revoke emits one audit
      // event per affected user before this point.
      const revokedUserKeys = originChanged
        ? await revokeUserProviderKeysForProvider(providerId, req.userId ?? null)
        : 0;
      endpointChange = {
        oldHost: endpointHost(current.baseUrl),
        newHost: endpointHost(nextBaseUrl),
        revokedUserKeys,
      };
    }

    // todo 2026-11-29 (258 WR-01): a protocol is meaningful only while the row
    // stays generic. Normalizing here keeps a concrete provider free of a
    // stale endpointType that a later generic switch would silently inherit.
    // Phase 263 (IMG-01): same rule for the image engine — a text provider
    // never carries one. Only touch the payload when the request spoke about
    // kind/engine, so an ordinary name/enabled edit stays byte-identical.
    const updatePayload = {
      ...parsed.data,
      ...(parsed.data.endpointType !== undefined && nextType !== "generic"
        ? { endpointType: null }
        : {}),
      ...(nextKind !== "image" &&
      (parsed.data.kind !== undefined || parsed.data.imageEngine !== undefined)
        ? { imageEngine: null }
        : {}),
    };

    const provider = await providerService.updateProvider(providerId, updatePayload);

    // Post-update sweep (review finding): a personal key written between the
    // delete-first call and this commit would otherwise resolve against the
    // new host. A key written AFTER the sweep belongs to the already-updated
    // row — a deliberate credential for the new endpoint, not a leak.
    if (endpointChange && originChanged) {
      const swept = await revokeUserProviderKeysForProvider(
        providerId,
        req.userId ?? null,
      );
      if (swept > 0) {
        endpointChange = {
          ...endpointChange,
          revokedUserKeys: endpointChange.revokedUserKeys + swept,
        };
      }
    }

    // The metadata names BOTH hosts plus the revocation COUNT — never a path, a
    // tenant identifier or any key material. A path may carry a tenant
    // identifier and userinfo may carry a credential; the count is the only
    // trace of the revoked personal keys (T-252-35).
    if (endpointChange) {
      await logEvent("provider", providerId, "provider.endpoint_changed", req.userId ?? null, endpointChange);
    }

    res.json(maskProvider(provider));
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const errCode = (err as { code?: string }).code;
    if (errCode === "P2025") {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    logger.error("[providers] Error updating provider", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /:id — Delete provider
router.delete("/:id", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    await providerService.deleteProvider(req.params.id as string);
    res.json({ message: "Provider deleted successfully" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const errCode = (err as { code?: string }).code;
    // P2025 is the Prisma not-found arm; the service's own not-found contract
    // is mapped too, so a plain "Provider not found" never surfaces as 500
    // (todo 2026-11-29 — 258 UAT test 5).
    if (errCode === "P2025" || message === "Provider not found") {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    logger.error("[providers] Error deleting provider", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /:id/set-default — Set default provider
router.put("/:id/set-default", requirePermission("provider:read"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    await providerService.setDefaultProvider(req.params.id as string);
    const provider = await providerService.getProvider(req.params.id as string);
    res.json(maskProvider(provider));
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    // Phase 263 (IMG-01, T-263-17): an image provider is not a chat default.
    if (message === providerService.IMAGE_PROVIDER_DEFAULT_MESSAGE) {
      res.status(400).json({ error: message });
      return;
    }
    logger.error("[providers] Error setting default provider", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /:id/models — List models for a provider
router.get("/:id/models", requirePermission("provider:read"), async (req: Request, res: Response) => {
  try {
    const models = await providerService.listModels(req.params.id as string);
    res.json(models);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[providers] Error listing models", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:id/models/refresh — Refresh models from provider API
router.post("/:id/models/refresh", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    // Tenant gate BEFORE discovery: a cross-tenant refresh must never reach
    // the provider daemon or upsert model rows (T-261112-OS9-03).
    const provider = await prisma.provider.findFirst({ where: { id: String(req.params.id) } });
    if (!provider) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    const count = await providerService.refreshModels(req.params.id as string);
    const models = await providerService.listModels(req.params.id as string);
    res.json({ refreshed: count, models });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    if (message === "Provider not found") {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    logger.error("[providers] Error refreshing models", { error: message });
    sendInternalServerError(res, err);
  }
});

// POST /:providerId/models/pull — Pull/download an Ollama model (SSE progress)
router.post("/:providerId/models/pull", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  const { modelName } = req.body || {};
  if (!modelName || typeof modelName !== "string") {
    res.status(400).json({ error: "modelName is required (string)" });
    return;
  }

  try {
    // Tenant gate BEFORE the daemon and before any SSE header is set: an
    // invisible provider must not trigger a pull (T-261112-OS9-03).
    const provider = await prisma.provider.findFirst({ where: { id: String(req.params.providerId) } });
    if (!provider) {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    const { stream: ollamaStream, modelName: resolvedName } =
      await providerService.startOllamaPull(req.params.providerId as string, modelName);

    // SSE headers
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let clientDisconnected = false;
    // Audit fix (Node ≥ 16): `req` 'close' fires when the request stream ends
    // (body consumed), not on client disconnect — use the response's 'close'
    // and ignore the normal end (`writableEnded`).
    res.on("close", () => {
      if (!res.writableEnded) clientDisconnected = true;
    });

    const sendSSE = (event: string, data: unknown) => {
      if (clientDisconnected) return;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* client gone */ }
    };

    let pullSucceeded = false;

    // 92-02: ollama-js pull iterator — per-frame shapes mirror the old NDJSON
    // parser 1:1 (progress/error/success). A disconnected client does NOT
    // cancel the pull (flag-only semantics preserved — no iterator.abort()).
    // ollama-js 0.6.3 also THROWS Error(frame.error) on daemon error frames
    // (AbortableAsyncIterator) instead of yielding them; both paths surface
    // the same frozen { error } SSE shape (loop branch is duck-typed because
    // ProgressResponse doesn't declare `error`).
    for await (const progress of ollamaStream) {
      const frameError = (progress as ProgressResponse & { error?: string }).error;
      if (frameError) {
        sendSSE("error", { error: frameError });
        throw new Error(frameError);
      }
      if (progress.status === "success") {
        pullSucceeded = true;
      }
      sendSSE("progress", {
        status: progress.status,
        digest: progress.digest,
        total: progress.total,
        completed: progress.completed,
      });
    }

    if (pullSucceeded) {
      await providerService.refreshModels(req.params.providerId as string);
      sendSSE("done", { modelName: resolvedName });
    }

    res.end();
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    if (message === "Provider not found") {
      res.status(404).json({ error: "Provider not found" });
      return;
    }
    if (message === "Model pulling is only supported for Ollama providers") {
      res.status(400).json({ error: message });
      return;
    }
    if (typeof message === "string" && message.startsWith("Ollama unreachable")) {
      logger.error("[providers] Ollama connectivity error", { error: message });
      if (res.headersSent) {
        try { res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`); res.end(); } catch { /* client gone */ }
      } else {
        res.status(503).json({ error: "Ollama is unreachable", details: message });
      }
      return;
    }
    logger.error("[providers] Error pulling model", { error: message });
    if (res.headersSent) {
      try { res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`); res.end(); } catch { /* client gone */ }
    } else {
      sendInternalServerError(res, err);
    }
  }
});

// PUT /:providerId/models/:modelId — Update model
router.put("/:providerId/models/:modelId", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    const parsed = updateProviderModelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    // Bind the model to the path provider AND the caller's tenant
    // (T-261112-OS9-01/02): a request naming an invisible provider or a
    // provider that does not own the model must neither validate nor update
    // anything. updateModel is keyed by model id alone, so without this gate
    // it would write another provider's model.
    const modelRecord = await loadModelForProvider(
      String(req.params.providerId),
      String(req.params.modelId),
    );
    if (!modelRecord) {
      res.status(404).json({ error: "Model not found" });
      return;
    }

    // If enabling embedding on an Ollama model, verify the model exists on the
    // Ollama server — against the MODEL's own provider, never the unvalidated
    // path parameter.
    if (parsed.data.isEmbedding === true) {
      await providerService.validateOllamaModelAvailability(
        modelRecord.providerId,
        modelRecord.name,
      );
    }

    const model = await providerService.updateModel(req.params.modelId as string, parsed.data);
    res.json(model);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const errCode = (err as { code?: string }).code;
    if (errCode === "P2025") {
      res.status(404).json({ error: "Model not found" });
      return;
    }
    if (message.includes("not found on the Ollama server")) {
      res.status(400).json({ error: message });
      return;
    }
    if (message.includes("Cannot verify model availability")) {
      res.status(504).json({ error: message });
      return;
    }
    logger.error("[providers] Error updating model", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /:providerId/models/:modelId/set-default — Set default model
router.put("/:providerId/models/:modelId/set-default", requirePermission("provider:read"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    // Same tenant + provider binding as the other model writes before the
    // path model can become the default (T-261112-OS9-02).
    const modelRecord = await loadModelForProvider(
      String(req.params.providerId),
      String(req.params.modelId),
    );
    if (!modelRecord) {
      res.status(404).json({ error: "Model not found" });
      return;
    }
    await providerService.setDefaultModel(req.params.modelId as string);
    res.json({ message: "Default model updated" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const errCode = (err as { code?: string }).code;
    if (errCode === "P2025") {
      res.status(404).json({ error: "Model not found" });
      return;
    }
    // Phase 263 (IMG-01, T-263-17): an image model is not a chat default.
    if (message === providerService.IMAGE_MODEL_DEFAULT_MESSAGE) {
      res.status(400).json({ error: message });
      return;
    }
    logger.error("[providers] Error setting default model", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /:providerId/models/:modelId — Delete model
router.delete("/:providerId/models/:modelId", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    // deleteModel re-reads and deletes by model id alone, so the tenant and
    // provider binding must happen HERE: neither a cross-tenant model nor a
    // model owned by another provider may reach deleteModel (T-261112-OS9-02).
    const modelRecord = await loadModelForProvider(
      String(req.params.providerId),
      String(req.params.modelId),
    );
    if (!modelRecord) {
      res.status(404).json({ error: "Model not found" });
      return;
    }
    await providerService.deleteModel(req.params.modelId as string);
    res.json({ message: "Model deleted successfully" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  const errCode = (err as { code?: string }).code;
    if (errCode === "P2025") {
      res.status(404).json({ error: "Model not found" });
      return;
    }
    logger.error("[providers] Error deleting model", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// Phase 273 (PROV-02, D-05/D-07): after an authenticated Ollama cloud login,
// refresh the model catalogue best-effort so newly available :cloud models
// appear immediately. Bypasses the read-path throttle/single-flight (it calls
// refreshModels directly) but NEVER the air-gap guard: no outbound discovery
// while NETWORK_EGRESS_BLOCKED is active. Errors are logged at warn only and
// never fail the login response.
async function refreshAfterOllamaLogin(providerId: string): Promise<void> {
  if (isImageEgressBlocked()) return;
  try {
    await providerService.refreshModels(providerId, { silent: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("[providers] Ollama model refresh after login failed", {
      providerId,
      error: message,
    });
  }
}

// POST /:id/ollama-login — trigger `ollama login` inside the Ollama container
// (via the host Docker socket) to obtain the ollama.com/connect URL. Admin-only.
// No request body is parsed; container name comes from the Zod-validated
// OLLAMA_CONTAINER_NAME env var (T-lwy-02: no user-controlled input reaches
// docker CLI args — execFile with a static args array, never exec).
router.post("/:id/ollama-login", requireAdmin, async (req: Request, res: Response) => {
  try {
    const providerId = req.params.id as string;
    const result = await runOllamaLogin(providerId);
    if (result.status === "authenticated") {
      await refreshAfterOllamaLogin(providerId);
    }
    res.json(result);
  } catch (err: unknown) {
    respondOllamaLoginError(res, err instanceof Error ? err.message : String(err), "triggering");
  }
});

// GET /:id/ollama-login/status — re-run `ollama login` to check auth state.
// If the daemon is already signed in, `ollama login` exits 0 with no URL in
// stdout → { status: "authenticated" }. If still pending, it prints the
// connect URL again → { status: "pending", connectUrl }. Admin-only.
router.get("/:id/ollama-login/status", requireAdmin, async (req: Request, res: Response) => {
  try {
    const providerId = req.params.id as string;
    const result = await runOllamaLogin(providerId);
    if (result.status === "authenticated") {
      await refreshAfterOllamaLogin(providerId);
    }
    res.json(result);
  } catch (err: unknown) {
    respondOllamaLoginError(res, err instanceof Error ? err.message : String(err), "checking status of");
  }
});

// ── Phase 203 (MCC-01/03) — pricing sub-routes ──────────────────────────

// PUT /:id/models/:modelId/pricing — set per-token rates + currency.
router.put("/:id/models/:modelId/pricing", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    const parsed = updateModelPricingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    // ProviderModel.organizationId is never stamped at creation (schema
    // default DEFAULT_ORG_ID), so it is not a usable ownership field. Load the
    // parent provider with findFirst, NOT findUnique: the tenant extension
    // AND-merges organizationId into findFirst/findMany reads
    // (utils/scopedPrisma.ts). T-185-10 404-hide: a provider outside the
    // caller's tenant is indistinguishable from a missing one.
    const provider = await prisma.provider.findFirst({ where: { id: String(req.params.id) } });
    const model = provider
      ? await prisma.providerModel.findUnique({ where: { id: String(req.params.modelId) } })
      : null;
    if (!provider || !model || model.providerId !== provider.id) {
      res.status(404).json({ error: "Model not found" });
      return;
    }
    const updated = await prisma.providerModel.update({
      where: { id: String(req.params.modelId) },
      data: {
        inputCostPerToken: parsed.data.inputCostPerToken ?? 0,
        outputCostPerToken: parsed.data.outputCostPerToken ?? 0,
        currency: parsed.data.currency ?? "USD",
        // Phase 263 (IMG-01, D-03, T-263-18): persist the per-image price ONLY
        // when the body carries it — a token-only edit must never zero the
        // image price (which would make generation free).
        ...(parsed.data.pricePerImage !== undefined
          ? { pricePerImage: parsed.data.pricePerImage }
          : {}),
        lastCostUpdated: new Date(),
        lastCostUpdatedBy: req.userId ?? null,
      },
    });
    invalidatePricingCache(String(req.params.id), model.name);
    // quick 261116-ojl: the audit payload mirrors what was PERSISTED, so the
    // event describes the row. An omitted field persists the default — that is
    // inputCostPerToken: 0, outputCostPerToken: 0, currency: "USD" — never null.
    await logEvent("provider", String(req.params.id), "model.cost.updated", req.userId ?? null, {
      modelId: String(req.params.modelId),
      inputCostPerToken: parsed.data.inputCostPerToken ?? 0,
      outputCostPerToken: parsed.data.outputCostPerToken ?? 0,
      currency: parsed.data.currency ?? "USD",
      // Phase 263 (D-03): the audit mirrors what was PERSISTED — an omitted
      // pricePerImage was not written, so it does not appear in the payload.
      ...(parsed.data.pricePerImage !== undefined
        ? { pricePerImage: parsed.data.pricePerImage }
        : {}),
    });
    // quick 261116-ojl: null-safe reads — a null column (legacy row) reports
    // the default 0 instead of null, and a plain numeric 0 is truthy-safe here.
    res.json({
      inputCostPerToken: updated.inputCostPerToken != null ? Number(updated.inputCostPerToken) : 0,
      outputCostPerToken: updated.outputCostPerToken != null ? Number(updated.outputCostPerToken) : 0,
      // Phase 263 (D-03): same no-configured-price-means-zero rule.
      pricePerImage: updated.pricePerImage != null ? Number(updated.pricePerImage) : 0,
      currency: updated.currency ?? "USD",
      lastCostUpdated: updated.lastCostUpdated,
      lastCostUpdatedBy: updated.lastCostUpdatedBy,
    });
  } catch (err: unknown) {
    logger.error("[providers] Error updating pricing", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /:id/models/:modelId/pricing
router.get("/:id/models/:modelId/pricing", requirePermission("provider:read"), async (req: Request, res: Response) => {
  try {
    // Parent-provider read (scoped findFirst) — see the PUT arm for why the
    // model row's organizationId cannot be used.
    const provider = await prisma.provider.findFirst({ where: { id: String(req.params.id) } });
    const model = provider
      ? await prisma.providerModel.findUnique({ where: { id: String(req.params.modelId) } })
      : null;
    if (!provider || !model || model.providerId !== provider.id) { res.status(404).json({ error: "Model not found" }); return; }
    // quick 261116-ojl: a legacy row whose columns are still null reads as the
    // default 0 / 0 / USD, so the API never answers null for an unpriced model.
    res.json({
      inputCostPerToken: model.inputCostPerToken != null ? Number(model.inputCostPerToken) : 0,
      outputCostPerToken: model.outputCostPerToken != null ? Number(model.outputCostPerToken) : 0,
      // Phase 263 (IMG-01, D-03): the stored per-image value, 0 when unset.
      pricePerImage: model.pricePerImage != null ? Number(model.pricePerImage) : 0,
      currency: model.currency ?? "USD",
      lastCostUpdated: model.lastCostUpdated,
      lastCostUpdatedBy: model.lastCostUpdatedBy,
    });
  } catch (err: unknown) {
    logger.error("[providers] Error reading pricing", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:id/models/:modelId/pricing/reset — restore the default 0 / USD (idempotent, E3).
router.post("/:id/models/:modelId/pricing/reset", requirePermission("provider:write"), assertSectionModify("llm"), async (req: Request, res: Response) => {
  try {
    // Parent-provider read (scoped findFirst) — the model row's
    // organizationId is never stamped, so it cannot gate the reset.
    const provider = await prisma.provider.findFirst({ where: { id: String(req.params.id) } });
    const model = provider
      ? await prisma.providerModel.findUnique({ where: { id: String(req.params.modelId) } })
      : null;
    if (!provider || !model || model.providerId !== provider.id) { res.status(404).json({ error: "Model not found" }); return; }
    // quick 261116-ojl: reset restores the default 0 / USD (not null) — the
    // same state a newly discovered model starts in.
    await prisma.providerModel.update({
      where: { id: String(req.params.modelId) },
      // Phase 263 (IMG-01, D-03): reset restores the per-image default 0 too —
      // "no configured price" means 0, never NULL-N/A.
      data: { inputCostPerToken: 0, outputCostPerToken: 0, pricePerImage: 0, currency: "USD", lastCostUpdated: new Date(), lastCostUpdatedBy: req.userId ?? null },
    });
    invalidatePricingCache(String(req.params.id), model.name);
    await logEvent("provider", String(req.params.id), "model.cost.reset", req.userId ?? null, { modelId: String(req.params.modelId) });
    res.json({ success: true });
  } catch (err: unknown) {
    logger.error("[providers] Error resetting pricing", { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
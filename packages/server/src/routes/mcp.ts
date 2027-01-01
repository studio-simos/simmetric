// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
// Phase 185 (T-185-10): the CRUD router's findUnique sites below are
// post-fetch-org-asserted (Pitfall-2 grep-gate option b — the row is
// PK-keyed by connectionId and immediately updated, so a scoped findFirst
// would need a second query; the 404-hide assertion is equivalent).
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin, requirePermission } from "../middleware/rbac";
import { createMcpConnectionSchema, updateMcpConnectionSchema, toggleMcpConnectionSchema, mcpConnectionIdParamSchema, mcpHeadersSchema } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { connectMCPServer, disconnectMCPServer, getConnectionStatuses, testMCPServerConnection, clearConnectionError, resolveConnectionHeaders } from "../agent/mcpClient";
// Phase 290 (DIAG-02, D-07/D-08/D-09/D-10): closed classifier/sanitizer and
// persisted last-error helpers — every route response/log carries only fixed
// sanitized phrases, never raw err.message.
import {
  classifyMcpError,
  mcpErrorHintKeyFor,
  isMcpErrorCode,
  sanitizeMcpErrorText,
  sanitizeMcpFailure,
  sanitizeUrlForLog,
  type McpErrorCode,
} from "../services/mcpErrorClassifier";
import {
  recordMcpConnectionFailure,
  clearMcpConnectionFailure,
  logMcpEvent,
} from "../services/mcpLastErrorService";
import { unregisterSkillsForConnection } from "../agent/skills";
import { logEvent } from "../services/eventLogService";
// Phase 195 (MCPO-01): OAuth flow seams — registry (D-04/D-06), state (D-07/D-08),
// token lifecycle (exchange/decrypt/revoke through the AES-256-GCM blob).
import {
  resolveProvider,
  hasClientConfigured,
  hasRowOAuthClientCredentials,
  needsClientSecret,
  resolveMcpClientCredentials,
  buildAuthorizeUrl,
  resolveScopes,
  resolveRedirectUri,
  listProviderIds,
} from "../services/oauthProviderRegistry";
import { signOAuthState } from "../services/oauthStateService";
import { respondOAuthStartCapacity } from "./oauthStartCapacity";
import { revokeProviderToken, decryptTokenBlob } from "../services/oauthTokenLifecycle";
// Phase 197 (MCPO-03 D-08): the shared revoke+wipe helper consumed by both
// hard-delete paths (generic DELETE here + marketplace uninstall).
import { revokeAndWipeCredentials } from "../services/mcpUninstallService";
import { createPinnedMcpProbeTarget, type PinnedMcpProbeTarget } from "../services/mcpProbe";
// quick 261117-stu: the write-only static credential is stored as a
// plain-string AES-256-GCM blob; responses expose only `hasCredential`.
import { encrypt } from "../services/encryptionService";
// Phase 270 (CONN-02 D-03): derived `expiring` wire status, shared 5-min window.
// Phase 270 (CONN-04 D-10/D-11): unauthorized-OAuth reconnect guard predicate.
import { effectiveOauthStatus, isOAuthAuthorizedRow } from "../services/mcpOauthStatus";

const router = Router();

/** Phase 290 (D-09): metadata-only route error log — never raw err.message. */
function logMcpRouteError(
  message: string,
  err: unknown,
  extra: Record<string, unknown> = {},
): void {
  const classification = classifyMcpError(err, { phase: "route" });
  logger.error(message, { ...extra, code: classification.code, category: classification.category });
}

// All MCP connection management requires admin access
router.use(authMiddleware, tenantContextMiddleware, requireAdmin);

/**
 * Phase 196 (MCPO-02 D-03a): derive the sanitized provider-error summary —
 * the first ≤200 chars of the stored provider-prose oauthError, or null.
 * The raw text is safe to summarize: Phase 195 guarantees every write site
 * stores provider error_description prose (token-free — oauthTokenLifecycle
 * failure paths carry only descriptions). BOTH the sanitize helper and the
 * /statuses enrichment derive through this ONE helper to prevent drift.
 * Raw provider error JSON bodies are never included (message text only).
 */
function deriveOauthErrorSummary(oauthError: unknown): string | null {
  return typeof oauthError === "string" && oauthError.length > 0
    ? oauthError.slice(0, 200)
    : null;
}

/**
 * Phase 290 (DIAG-02, D-10): sanitize a persisted/runtime lastError before it
 * crosses a response boundary. Missing/empty → null (never an empty string).
 */
function sanitizeNullableLastError(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const sanitized = sanitizeMcpErrorText(value);
  return sanitized.length > 0 ? sanitized : null;
}

/** Closed-enum validation: only a known MCP error code (or null) is exposed. */
function validatedLastErrorCode(value: unknown): McpErrorCode | null {
  return isMcpErrorCode(value) ? value : null;
}

/** Normalize a persisted/runtime timestamp to an ISO string (or null). */
function normalizeLastErrorAt(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

/**
 * Phase 195 (MCPO-01, Pitfall 1 / T-195-09): strip the secret-bearing oauth
 * columns before ANY row spread reaches a response body.
 *
 * - credentialsEncrypted (AES-256-GCM blob) and oauthError (provider error
 *   text) are SECRET-BEARING / noise — never exposed.
 * - oauthStatus, tokenExpiresAt, authType, oauthProvider are NON-secret and
 *   Phase 196's UI badges need them — kept.
 * - Phase 196 (D-03a): oauthErrorSummary rides along — the sanitized
 *   ≤200-char provider-error prose the ✗ badge tooltip renders (the raw
 *   oauthError stays stripped).
 *
 * Applied at every former `...row` spread site (GET list, POST create, PUT
 * update, and the reconnect-warning arm of PUT). The headers deserialization
 * rides the same helper so all sites stay in one shape.
 *
 * WR-05 (defensive parse): headers are normally written via JSON.stringify,
 * but a legacy row, manual DB edit, or partial write can carry invalid JSON —
 * an unguarded JSON.parse here would turn ONE bad row into a 500 for the
 * entire admin list (GET /, POST /, PUT / all funnel responses through this
 * helper). A corrupt row degrades to `{}` instead (per-row, not wholesale).
 */
function sanitizeMcpConnection(row: Record<string, unknown>): Record<string, unknown> {
  const {
    credentialsEncrypted: _ce,
    oauthClientSecretEncrypted: _ose,
    oauthError: _oe,
    headers,
    ...rest
  } = row;
  let parsedHeaders: Record<string, unknown> = {};
  if (typeof headers === "string" && headers.length > 0) {
    try {
      const parsed: unknown = JSON.parse(headers);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsedHeaders = parsed as Record<string, unknown>;
      }
    } catch {
      parsedHeaders = {}; // corrupt JSON degrades per-row (WR-05)
    }
  } else if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    // Deserialized shape (should not occur on read paths, but never throw).
    parsedHeaders = headers as Record<string, unknown>;
  }
  // Phase 270 (CONN-02 D-03): derive the effective wire status (authorized →
  // expiring inside the refresh window); the persisted column is never written
  // with the derived value.
  const persistedStatus = typeof rest["oauthStatus"] === "string" ? rest["oauthStatus"] : "none";
  const tokenExpiresAt = rest["tokenExpiresAt"] instanceof Date ? rest["tokenExpiresAt"] : null;
  // Phase 290 (DIAG-02, D-10): the additive last-error columns ride the
  // response only in sanitized/validated form — invalid codes collapse to
  // null and hintKey derives from the validated code, never from raw text.
  const lastErrorCode = validatedLastErrorCode(rest["lastErrorCode"]);
  // Phase 293 (MCP-01, D-05): per-connection OAuth client credential
  // projection — oauthClientId is non-secret, the secret blob stays stripped.
  const oauthProvider = typeof rest["oauthProvider"] === "string" ? rest["oauthProvider"] : "";
  const oauthClientId = typeof rest["oauthClientId"] === "string" ? rest["oauthClientId"] : null;
  const hasOAuthClientSecret = typeof _ose === "string" && _ose.length > 0;
  const clientConfigured =
    oauthProvider.length > 0 &&
    hasRowOAuthClientCredentials(oauthProvider, {
      oauthClientId,
      oauthClientSecretEncrypted: typeof _ose === "string" ? _ose : null,
    });
  return {
    ...rest,
    lastError: sanitizeNullableLastError(rest["lastError"]),
    lastErrorCode,
    lastErrorAt: normalizeLastErrorAt(rest["lastErrorAt"]),
    hintKey: lastErrorCode ? mcpErrorHintKeyFor(lastErrorCode) : null,
    oauthStatus: effectiveOauthStatus({ oauthStatus: persistedStatus, tokenExpiresAt }),
    oauthErrorSummary: deriveOauthErrorSummary(_oe),
    headers: parsedHeaders,
    oauthClientId,
    clientConfigured,
    hasOAuthClientSecret,
    // quick 261117-stu: the ONLY credential-derived response field. The
    // plaintext never exists server-side after the write, the blob stays
    // stripped.
    hasCredential: typeof _ce === "string" && _ce.length > 0,
  };
}

/**
 * Audit follow-up — cross-org scope guard for create/update.
 *
 * `createMcpConnectionSchema` / `updateMcpConnectionSchema` only prove the
 * scope UUID has the right shape; the FK proves EXISTENCE, never org
 * ownership (connectors.ts T-198-04 pattern). The admin tenant bypass skips
 * the Prisma extension's organizationId filter, so a caller-supplied
 * workspaceId/projectId must be proven to belong to the caller's org before it
 * is bound to a connection row. Missing, soft-deleted and foreign-org targets
 * share ONE fail-closed 400 answer (no existence oracle).
 *
 * Returns the error message to send, or null when the scope is valid
 * (including the "no scope field supplied" update case).
 */
async function scopeOrgError(
  organizationId: string,
  scope: { workspaceId?: string; projectId?: string },
): Promise<string | null> {
  if (scope.workspaceId !== undefined) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: scope.workspaceId },
      select: { id: true, organizationId: true, deletedAt: true },
    });
    if (
      !workspace ||
      workspace.deletedAt !== null ||
      workspace.organizationId !== organizationId
    ) {
      return "Workspace not found in your organization";
    }
    return null;
  }
  if (scope.projectId !== undefined) {
    const project = await prisma.project.findUnique({
      where: { id: scope.projectId },
      select: { id: true, organizationId: true, deletedAt: true },
    });
    if (
      !project ||
      project.deletedAt !== null ||
      project.organizationId !== organizationId
    ) {
      return "Project not found in your organization";
    }
  }
  return null;
}

// Route 1: GET / — List all MCP connections
router.get("/", async (req: Request, res: Response) => {
  try {
    // Explicit org filter: the admin bypass on tenant scoping skips the
    // extension's org AND-merge, so without it an org admin would list every
    // organization's connections.
    const connections = await prisma.mCPConnection.findMany({
      where: { organizationId: req.organizationId! },
      orderBy: { createdAt: "desc" } as const,
    });
    res.json(connections.map(c => sanitizeMcpConnection(c)));
  } catch (err: unknown) {
    logMcpRouteError("[mcp] Error listing connections", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 1.5: GET /oauth/providers — OAuth-provider visibility signal (quick
// 20261007-mcp-oauth-providers — pending TODO quick-mcp-oauth-start-400: the
// Connect button fired OAuth blindly and a 400 "OAuth provider client not
// configured" was the admin's only feedback). Mirrors the Phase 200
// connectors precedent (routes/connectors.ts GET /oauth/providers):
// boolean surface ONLY — no client IDs, no redirect URIs, no secret material
// (T-200-13 posture). Registered BEFORE the /:connectionId POST routes so
// the "oauth" segment is never swallowed.
router.get("/oauth/providers", requirePermission("mcp:oauth:manage"), async (_req: Request, res: Response) => {
  // Phase 293 (MCP-02, D-09): the roster derives from the provider registry —
  // no hardcoded provider id array. Per-provider objects carry only
  // { id, configured, requiresSecret } (no client IDs, redirect URIs or secrets).
  const ids = listProviderIds();
  res.json({
    providers: ids.map((id) => ({
      id,
      configured: hasClientConfigured(id),
      requiresSecret: needsClientSecret(id),
    })),
    // Phase 270 (D-08 / Open Q2): additive top-level non-secret scope options
    // sourced from the registry's existing defaultScopes.
    scopeOptions: Object.fromEntries(
      ids.map((id) => [id, [...(resolveProvider(id)?.defaultScopes ?? [])]]),
    ),
    // Phase 270 (CONN-06, D-14): desktop readiness signal — a single boolean
    // saying whether the desktop fixed-loopback redirect override is configured.
    // Never exposes the redirect URI string, client IDs or any secret material.
    desktop: { redirectUriConfigured: Boolean(getEnv().MCP_OAUTH_REDIRECT_URI) },
  });
});

// Route 2: GET /statuses — Live connection status (MUST be before /:connectionId)
router.get("/statuses", async (req: Request, res: Response) => {
  try {
    // Explicit org filter — same admin-bypass rationale as GET /.
    const connections = await prisma.mCPConnection.findMany({
      where: { organizationId: req.organizationId! },
      orderBy: { createdAt: "desc" } as const,
    });
    const runtimeStatuses = getConnectionStatuses();

    const enriched = connections.map(c => {
      const runtime = runtimeStatuses.get(c.id);
      // Phase 290 (DIAG-02, D-10): runtime value wins, persisted row is the
      // fallback; both are sanitized. Code is validated against the closed
      // enum and hintKey derives only from a valid code.
      const lastError = sanitizeNullableLastError(runtime?.lastError ?? c.lastError ?? null);
      const lastErrorCode = validatedLastErrorCode(c.lastErrorCode);
      const lastErrorAt = normalizeLastErrorAt(c.lastErrorAt);
      const hintKey = lastErrorCode ? mcpErrorHintKeyFor(lastErrorCode) : null;
      return {
        id: c.id,
        name: c.name,
        url: c.url,
        transportType: c.transportType,
        enabled: c.enabled,
        projectId: c.projectId,
        workspaceId: c.workspaceId,
        liveStatus: runtime?.liveStatus ?? "disconnected",
        toolCount: runtime?.toolCount ?? 0,
        lastError,
        lastErrorCode,
        lastErrorAt,
        hintKey,
        lastSyncAt: c.lastSyncAt,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        // Phase 196 (MCPO-02 D-03a): the sanitized badge-matrix field set the
        // frontend OAuth badges render from — secrets stay stripped (the
        // statuses route hand-picks fields, so the summary derives through
        // the same shared helper as sanitizeMcpConnection).
        authType: c.authType,
        oauthProvider: c.oauthProvider,
        oauthStatus: effectiveOauthStatus(c),
        tokenExpiresAt: c.tokenExpiresAt,
        oauthScopes: c.oauthScopes,
        oauthErrorSummary: deriveOauthErrorSummary(c.oauthError),
        // Phase 293 (MCP-01, D-05): sanitized per-connection client
        // credential surface — client id + booleans, never the secret blob.
        oauthClientId: c.oauthClientId,
        clientConfigured: hasRowOAuthClientCredentials(c.oauthProvider ?? "", {
          oauthClientId: c.oauthClientId,
          oauthClientSecretEncrypted: c.oauthClientSecretEncrypted,
        }),
        hasOAuthClientSecret: Boolean(c.oauthClientSecretEncrypted),
        // quick 261117-stu: the edit form seeds its advanced row from the
        // non-secret shape and shows the "configured" indicator from
        // hasCredential — the blob itself stays stripped.
        hasCredential: Boolean(c.credentialsEncrypted),
        authHeaderName: c.authHeaderName,
        authValuePrefix: c.authValuePrefix,
        // CR-02: re-include the deserialized static headers. Phase 196
        // repointed the settings list to /statuses, which omitted headers —
        // the edit dialog seeded from `connection.headers` (always undefined
        // → empty rows) and every Save PUT an `headers: {}` over the row,
        // silently destroying the stored static auth headers. Route 1
        // already returns headers to this same admin-gated audience; the
        // parse rides the same defensive posture as sanitizeMcpConnection
        // (WR-05: a corrupt JSON row degrades to {} here too, keeping the
        // whole list page alive). Secret-bearing columns stay stripped.
        headers: (() => {
          if (typeof c.headers === "string" && c.headers.length > 0) {
            try {
              const parsed: unknown = JSON.parse(c.headers);
              return parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? parsed
                : {};
            } catch {
              return {}; // corrupt JSON degrades per-row (WR-05)
            }
          }
          return {};
        })(),
      };
    });

    res.json(enriched);
  } catch (err: unknown) {
    // Phase 290 (D-09): metadata-only — never the raw message.
    const classification = classifyMcpError(err, { phase: "statuses" });
    logger.error("[mcp] Error getting statuses", {
      phase: "statuses",
      code: classification.code,
      category: classification.category,
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 3: POST / — Create MCP connection
router.post("/", async (req: Request, res: Response) => {
  try {
    const parsed = createMcpConnectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    // D-12 write-side: validate headers against mcpHeadersSchema (hop-by-hop blocklist,
    // name regex, size limits) before persisting. Mitigates T-63-hopbyhop / T-63-oversize.
    if (parsed.data.headers && Object.keys(parsed.data.headers).length > 0) {
      const hdr = mcpHeadersSchema.safeParse(parsed.data.headers);
      if (!hdr.success) {
        res.status(400).json({
          error: "Invalid MCP headers",
          details: hdr.error.issues.map((i) => i.message),
        });
        return;
      }
    }

    const { name, url, transportType, projectId, workspaceId, headers, enabled, authType, oauthProvider, oauthScopes, oauthClientId, oauthClientSecret, clearOAuthClientCredentials, credential, authHeaderName, authValuePrefix } = parsed.data;

    // Phase 293 (MCP-01, D-02/D-06): clearing is an update-only operation.
    if (clearOAuthClientCredentials === true) {
      res.status(400).json({ error: "clearOAuthClientCredentials is only allowed on update" });
      return;
    }

    // Phase 293 (MCP-01, D-02): an override is a pair when the provider
    // requires a secret; a public client (tokenAuthMethod "none") accepts a
    // lone client id. A partial pair is rejected before any DB write.
    const trimmedOAuthClientId = (oauthClientId ?? "").trim();
    const hasOAuthClientId = trimmedOAuthClientId.length > 0;
    const hasOAuthClientSecret = typeof oauthClientSecret === "string" && oauthClientSecret.length > 0;
    if (authType === "oauth" || hasOAuthClientId || hasOAuthClientSecret) {
      const requiresSecret = needsClientSecret(oauthProvider ?? "");
      if (requiresSecret) {
        if (hasOAuthClientId !== hasOAuthClientSecret) {
          res.status(400).json({
            error: "OAuth client credentials override requires both client id and secret",
          });
          return;
        }
      } else if (hasOAuthClientSecret) {
        res.status(400).json({ error: "This provider does not use a client secret" });
        return;
      }
    }

    // Audit follow-up: the schema only checks the scope UUID shape — prove the
    // bound workspace/project belongs to the caller's org before writing.
    const createScopeError = await scopeOrgError(req.organizationId!, { workspaceId, projectId });
    if (createScopeError) {
      res.status(400).json({ error: createScopeError });
      return;
    }

    const connection = await prisma.mCPConnection.create({
      data: {
        name,
        url,
        transportType,
        projectId: projectId ?? null,
        workspaceId: workspaceId ?? null,
        headers: headers ? JSON.stringify(headers) : "{}",
        enabled: enabled ?? true,
        // Phase 195 (D-03/D-01): persist the validated OAuth fields. The
        // schema's refine already enforces provider-required-for-oauth and
        // rejects spurious oauth-* fields on non-oauth authTypes.
        authType: authType ?? "none",
        oauthProvider: oauthProvider ?? null,
        oauthScopes: oauthScopes ?? null,
        oauthClientId: hasOAuthClientId ? trimmedOAuthClientId : null,
        // Phase 293 (MCP-01, D-01/D-02): write-only secret stored only as an
        // AES-256-GCM JSON blob; plaintext never reaches the row or logs.
        ...(hasOAuthClientSecret && oauthClientSecret !== undefined
          ? { oauthClientSecretEncrypted: encrypt(JSON.stringify({ clientSecret: oauthClientSecret })) }
          : {}),
        // quick 261117-stu: the write-only credential arrives only for static
        // auth (schema refine) and is encrypted before it ever reaches the
        // row. The injection shape is persisted so the live path can build the
        // header; the plaintext is never in the Prisma data.
        ...(credential !== undefined ? { credentialsEncrypted: encrypt(credential) } : {}),
        authHeaderName: authHeaderName ?? "Authorization",
        authValuePrefix: authValuePrefix ?? "Bearer ",
        // CR-03 (185-05, D-04): explicit org stamp (MCPConnection is Tier-A —
        // cross-org reads hide as 404 via the post-fetch assertion; the row
        // itself must carry the creator's org to be self-visible).
        organizationId: req.organizationId!,
      },
    });

    // quick 261117-stu: audit the credential set by name only — the value is
    // never part of the event metadata.
    if (credential !== undefined) {
      await logEvent("mcp_connection", connection.id, "mcp.credential_set", req.userId!, {
        serverName: connection.name,
      });
    }

    // Phase 293 (MCP-01, D-04/D-19; WR-02): per-connection OAuth client
    // credentials set at create time leave the same metadata-only audit trail
    // as the update path — never the id, secret or ciphertext values.
    if (hasOAuthClientId || hasOAuthClientSecret) {
      await logEvent(
        "mcp_connection",
        connection.id,
        "mcp.oauth_client_credentials_changed",
        req.userId!,
        {
          provider: connection.oauthProvider ?? "",
          hasClientId: Boolean(connection.oauthClientId),
          hasClientSecret: Boolean(connection.oauthClientSecretEncrypted),
        },
      );
    }

    // Auto-connect if enabled. Phase 270 (CONN-04 D-11): a freshly created
    // OAuth row has no grant yet — never probe it until authorized.
    if (connection.enabled && connection.authType !== "oauth") {
      connectMCPServer(connection.id).catch((err: unknown) => {
        logMcpRouteError("[mcp] Auto-connect failed", err, { connectionId: connection.id });
      });
    }

    res.status(201).json(sanitizeMcpConnection(connection));
  } catch (err: unknown) {
    logMcpRouteError("[mcp] Error creating connection", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 4: PUT /:connectionId — Update MCP connection
router.put("/:connectionId", async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const parsed = updateMcpConnectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    // D-12 write-side: validate headers if present in the update payload.
    if (parsed.data.headers !== undefined && Object.keys(parsed.data.headers).length > 0) {
      const hdr = mcpHeadersSchema.safeParse(parsed.data.headers);
      if (!hdr.success) {
        res.status(400).json({
          error: "Invalid MCP headers",
          details: hdr.error.issues.map((i) => i.message),
        });
        return;
      }
    }

    const existing = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!existing || existing.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }

    // quick 261117-stu: the credential / header shape is only meaningful on a
    // static row. The shared refine catches an explicit non-static authType;
    // this catches an absent authType on a row that is not static today.
    const credential = parsed.data.credential;
    const oauthClientIdDraft = parsed.data.oauthClientId;
    const oauthClientSecretDraft = parsed.data.oauthClientSecret;
    const clearOAuthClientCredentials = parsed.data.clearOAuthClientCredentials === true;
    const {
      credential: _credential,
      oauthClientId: _oauthClientId,
      oauthClientSecret: _oauthClientSecret,
      clearOAuthClientCredentials: _clearOAuthClientCredentials,
      ...updatePayload
    } = parsed.data;
    const effectiveAuthType = parsed.data.authType ?? existing.authType;
    if (
      effectiveAuthType !== "static" &&
      (credential !== undefined ||
        parsed.data.authHeaderName !== undefined ||
        parsed.data.authValuePrefix !== undefined)
    ) {
      res.status(400).json({
        error: "credential and header shape are only allowed when authType is static",
      });
      return;
    }

    // Phase 293 (MCP-01, D-02/D-06): oauth credential fields are valid only
    // on an oauth row (catches an absent authType on a non-oauth row — the
    // shared schema refine only sees an explicit non-oauth authType).
    const oauthFieldSupplied =
      oauthClientIdDraft !== undefined ||
      oauthClientSecretDraft !== undefined ||
      parsed.data.clearOAuthClientCredentials !== undefined;
    if (effectiveAuthType !== "oauth" && oauthFieldSupplied) {
      res.status(400).json({ error: "oauth fields are only allowed when authType is oauth" });
      return;
    }

    // CR-01: a provider change on an OAuth row invalidates the stored
    // per-connection client credentials — the old provider's pair must never
    // become the client identity for the new provider. It also makes the old
    // pair unusable for the pair validation below.
    const authTypeChanged =
      parsed.data.authType !== undefined && parsed.data.authType !== existing.authType;
    const providerChanged =
      existing.authType === "oauth" &&
      parsed.data.oauthProvider !== undefined &&
      parsed.data.oauthProvider !== existing.oauthProvider;
    const leavingOAuth = authTypeChanged && effectiveAuthType !== "oauth";
    const existingHasOAuthClientId =
      existing.authType === "oauth" &&
      !providerChanged &&
      typeof existing.oauthClientId === "string" &&
      existing.oauthClientId.trim().length > 0;
    const existingHasOAuthClientSecret =
      existing.authType === "oauth" &&
      !providerChanged &&
      typeof existing.oauthClientSecretEncrypted === "string" &&
      existing.oauthClientSecretEncrypted.length > 0;
    const effectiveOAuthProvider = parsed.data.oauthProvider ?? existing.oauthProvider ?? "";
    const requiresClientSecretForProvider = needsClientSecret(effectiveOAuthProvider);
    const draftOAuthClientId = (oauthClientIdDraft ?? "").trim();
    const draftOAuthClientIdProvided = draftOAuthClientId.length > 0;
    const draftOAuthClientSecretProvided = oauthClientSecretDraft !== undefined;

    if (clearOAuthClientCredentials) {
      // Phase 293 (D-02): clear wins but the ambiguous combination is rejected.
      if (oauthClientIdDraft !== undefined || oauthClientSecretDraft !== undefined) {
        res.status(400).json({
          error: "clearOAuthClientCredentials cannot be combined with oauthClientId or oauthClientSecret",
        });
        return;
      }
    } else if (effectiveAuthType === "oauth" && oauthFieldSupplied) {
      if (requiresClientSecretForProvider) {
        // Resulting pair must be complete: "unchanged" blanks keep the row's
        // existing value (id-only edit with a saved secret, secret-only
        // rotation with a saved id).
        const resultingHasId = draftOAuthClientIdProvided || existingHasOAuthClientId;
        const resultingHasSecret = draftOAuthClientSecretProvided || existingHasOAuthClientSecret;
        if (
          (draftOAuthClientSecretProvided && !resultingHasId) ||
          (draftOAuthClientIdProvided && !resultingHasSecret)
        ) {
          res.status(400).json({
            error: "OAuth client credentials override requires both client id and secret",
          });
          return;
        }
      } else if (draftOAuthClientSecretProvided) {
        res.status(400).json({ error: "This provider does not use a client secret" });
        return;
      }
    }

    const updateData: Record<string, unknown> = { ...updatePayload };

    // Audit follow-up: a scope change must also prove the new workspace/
    // project belongs to the caller's org (the admin bypass skips the tenant
    // extension). Scope is exclusive, so re-pointing one axis clears the other
    // — the row never ends with both projectId and workspaceId set.
    if (parsed.data.workspaceId !== undefined || parsed.data.projectId !== undefined) {
      const updateScopeError = await scopeOrgError(req.organizationId!, {
        workspaceId: parsed.data.workspaceId,
        projectId: parsed.data.projectId,
      });
      if (updateScopeError) {
        res.status(400).json({ error: updateScopeError });
        return;
      }
      if (parsed.data.workspaceId !== undefined) {
        updateData.projectId = null;
      } else {
        updateData.workspaceId = null;
      }
    }

    // Phase 293 (MCP-01, D-02/D-04; CR-01): persist the validated pair/clear;
    // the write-only secret only ever lands encrypted as { clientSecret }.
    // A provider change or leaving oauth wipes the old pair first — any fresh
    // pair supplied in the same request was validated against itself above
    // and is persisted after the wipe.
    const clearClientCreds = providerChanged || leavingOAuth;
    if (clearOAuthClientCredentials) {
      updateData.oauthClientId = null;
      updateData.oauthClientSecretEncrypted = null;
    } else {
      if (clearClientCreds) {
        updateData.oauthClientId = null;
        updateData.oauthClientSecretEncrypted = null;
      }
      if (draftOAuthClientIdProvided) {
        updateData.oauthClientId = draftOAuthClientId;
      }
      if (draftOAuthClientSecretProvided && oauthClientSecretDraft !== undefined) {
        updateData.oauthClientSecretEncrypted = encrypt(
          JSON.stringify({ clientSecret: oauthClientSecretDraft }),
        );
      }
    }

    // WR-04: an auth-semantics transition (authType flip, or provider change
    // on an oauth row) invalidates the stored credential material — the old
    // blob belongs to the previous auth identity (a Google token under a
    // Microsoft-configured row, or a decryptable blob on a non-oauth row
    // that could be silently reused after flipping back). Clears in the SAME
    // update so the row never rests in a mixed state. A static → none|oauth
    // flip therefore clears the static blob here.
    // Security review: a provider write only invalidates the blob on an OAuth
    // row. On a static row the blob is the API key; a stray oauthProvider
    // write must not destroy it.
    // Phase 270 (CONN-04 D-10): retargeting the URL of an OAuth row would
    // point the stored grant at a different target — clear it in the same
    // update. Only OAuth rows: on static rows a url edit keeps the API key.
    const urlChanged =
      existing.authType === "oauth" &&
      parsed.data.url !== undefined &&
      parsed.data.url !== existing.url;
    // Phase 293 (MCP-01, D-04): changing or removing the per-connection OAuth
    // client credentials invalidates the grant in the same update.
    const oauthClientIdChanged =
      draftOAuthClientIdProvided &&
      draftOAuthClientId !== (existing.oauthClientId ?? "").trim();
    const existingHadOAuthOverride = existingHasOAuthClientId || existingHasOAuthClientSecret;
    const clearingExistingOAuthOverride = clearOAuthClientCredentials && existingHadOAuthOverride;
    // CR-01: a provider change / leaving oauth also invalidates the stored pair
    // (clearClientCreds), so it must fire the metadata-only audit event too.
    const clientCredentialsChanged =
      clearClientCreds ||
      oauthClientIdChanged ||
      draftOAuthClientSecretProvided ||
      clearingExistingOAuthOverride;
    if (authTypeChanged || providerChanged || urlChanged || clientCredentialsChanged) {
      // Phase 293 (MCP-01, D-04, Open Question 6 resolution): the grant is
      // being invalidated — best-effort provider-side revoke through the OLD
      // provider def when it exposes a compatible `?token=` revokeUrl (Google,
      // Zoom). Providers without one (Dropbox, Canva, Higgsfield, Lovable)
      // rely on the local blob wipe. Never blocks or throws: revoke/decrypt
      // failures log the provider id only (never token/secret/ciphertext).
      if (
        existing.authType === "oauth" &&
        existing.oauthProvider &&
        existing.credentialsEncrypted
      ) {
        try {
          const revokeDef = resolveProvider(existing.oauthProvider);
          if (revokeDef?.revokeUrl) {
            const decoded = decryptTokenBlob(existing.credentialsEncrypted);
            if (decoded.ok) {
              await revokeProviderToken(revokeDef, decoded.blob.accessToken);
            }
          }
        } catch {
          logger.warn("[mcp] provider revoke on grant invalidation failed", {
            connectionId,
            provider: existing.oauthProvider,
          });
        }
      }
      updateData.credentialsEncrypted = null;
      updateData.tokenExpiresAt = null;
      updateData.oauthStatus = "none";
      updateData.oauthError = null;
      updateData.lastError = null;
      updateData.lastErrorCode = null;
      updateData.lastErrorAt = null;
    }

    // quick 261117-stu: a supplied credential replaces the blob with a fresh
    // AES-256-GCM encryption. Placed AFTER WR-04 so a simultaneous auth-type
    // change cannot erase the credential just written.
    if (credential !== undefined) {
      updateData.credentialsEncrypted = encrypt(credential);
    }

    // Serialize headers if present in update
    if (updateData.headers) {
      updateData.headers = JSON.stringify(updateData.headers);
    }

    // If existing connection is enabled, disconnect before updating.
    // WR-06: skill unregistration is deferred until AFTER the Prisma update
    // succeeds. Previously it ran before the update, so a Prisma failure left
    // the DB row reflecting `enabled: true` while the skills were already gone
    // from the registry — the next chat found no MCP tools and only a server
    // restart re-registered them. Disconnect still runs first (correct
    // delete-first ordering for the Map entry); only the registry mutation is
    // reordered to after the DB write.
    if (existing.enabled) {
      await disconnectMCPServer(connectionId);
    }

    const updated = await prisma.mCPConnection.update({
      where: { id: connectionId },
      data: updateData,
    });

    // quick 261117-stu: audit set/clear by name only — never the value.
    if (credential !== undefined) {
      await logEvent("mcp_connection", connectionId, "mcp.credential_set", req.userId!, {
        serverName: updated.name,
      });
    }
    // Security review: audit EVERY wipe of a non-empty blob, whichever
    // transition produced it (authType flip or provider change) — not only the
    // static→other case. A supplied credential overwrites the column with a
    // fresh blob, so it is not a clear and the set audit above already fires.
    if (
      updateData.credentialsEncrypted === null &&
      typeof existing.credentialsEncrypted === "string" &&
      existing.credentialsEncrypted.length > 0
    ) {
      await logEvent("mcp_connection", connectionId, "mcp.credential_cleared", req.userId!, {
        serverName: updated.name,
      });
    }
    // Phase 293 (MCP-01, D-04/D-19): one metadata-only audit event per client
    // credential change — never the id, secret or ciphertext values.
    if (clientCredentialsChanged) {
      await logEvent(
        "mcp_connection",
        connectionId,
        "mcp.oauth_client_credentials_changed",
        req.userId!,
        {
          provider: updated.oauthProvider ?? "",
          hasClientId: Boolean(updated.oauthClientId),
          hasClientSecret: Boolean(updated.oauthClientSecretEncrypted),
        },
      );
    }

    // WR-06: only unregister skills once the DB update has committed.
    if (existing.enabled) {
      unregisterSkillsForConnection(existing.id);
    }

    // If the updated connection should be enabled, reconnect. Phase 270
    // (CONN-04 D-11): an OAuth row without an authorized grant + blob must
    // not be probed (avoids repeated connection errors); static/none rows
    // and authorized OAuth rows keep the existing reconnect + _warning path.
    const updatedOAuthUnauthorized =
      updated.authType === "oauth" && !isOAuthAuthorizedRow(updated);
    if (updated.enabled && !updatedOAuthUnauthorized) {
      clearConnectionError(connectionId);
      try {
        await connectMCPServer(connectionId);
      } catch (err: unknown) {
        const { lastError, classification } = sanitizeMcpFailure(err, { url: updated.url });
        logger.error("[mcp] Reconnect failed", {
          connectionId,
          code: classification.code,
          category: classification.category,
        });
        // Keep DB update, do NOT auto-disable, return response with warning
        res.json({
          ...sanitizeMcpConnection(updated),
          _warning: `Reconnect failed: ${lastError}`,
        });
        return;
      }
    }

    res.json(sanitizeMcpConnection(updated));
  } catch (err: unknown) {
    logMcpRouteError("[mcp] Error updating connection", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 5: DELETE /:connectionId — Delete MCP connection
router.delete("/:connectionId", async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!connection || connection.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }

    await disconnectMCPServer(connectionId);
    unregisterSkillsForConnection(connection.id);

    // Phase 197 (MCPO-03 D-08): best-effort provider-side revocation BEFORE
    // the hard delete — the generic DELETE can remove a marketplace-installed
    // oauth connection too; the blob dies with the row (no orphan
    // credentialsEncrypted after either path).
    await revokeAndWipeCredentials(connection);

    // IN-02: emit audit event for admin-initiated hard delete. The toggle route
    // logs mcp.enabled/mcp.disabled and the marketplace uninstall route logs
    // mcp.uninstalled, but the generic DELETE route previously left no audit
    // trail — a marketplace-installed connection deleted here would be invisible
    // in the event log when audit_log_immutable is enabled.
    await logEvent("mcp_connection", connectionId, "mcp.deleted", req.userId!, {
      workspaceId: connection.workspaceId,
      serverName: connection.name,
    });

    // quick 20261007-mcp-pin-fk (pending TODO quick-mcp-delete-500): the
    // ChatMCPPin.connection FK is onDelete: NoAction — a connection with one
    // or more live pins tripped the P2003 FK violation and this route
    // surfced it as a blind 500 (the card stayed because the mutation
    // invalidation sat behind the error). The pins die WITH the connection
    // (hard DELETE, D-05 parity with the marketplace uninstall): the chat
    // keeps its messages, it loses only the pin rows referencing the removed
    // tool source — unregisterSkillsForConnection above already dropped the
    // runtime skills, so no chat-side pin remnant can reference a dead
    // connection.
    await prisma.chatMCPPin.deleteMany({ where: { connectionId } });

    await prisma.mCPConnection.delete({ where: { id: connectionId } });

    res.json({ message: "MCP connection deleted" });
  } catch (err: unknown) {
    logMcpRouteError("[mcp] Error deleting connection", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 6: POST /:connectionId/toggle — Explicit enable/disable
router.post("/:connectionId/toggle", async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const parsed = toggleMcpConnectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { enabled: newEnabled } = parsed.data;

    const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!connection || connection.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }

    await prisma.mCPConnection.update({
      where: { id: connectionId },
      data: { enabled: newEnabled },
    });

    // Audit log: record enable/disable action (D-10)
    await logEvent("mcp_connection", connectionId, newEnabled ? "mcp.enabled" : "mcp.disabled", req.userId!, {
      catalogEntryId: connection.catalogEntryId,
      workspaceId: connection.workspaceId,
      connectionId,
      serverName: connection.name,
    });

    // Phase 270 (CONN-04 D-11): enabling an unauthorized OAuth row only flips
    // the flag (no probing); authorized OAuth and static/none rows connect.
    if (newEnabled) {
      if (isOAuthAuthorizedRow(connection)) {
        clearConnectionError(connectionId);
        connectMCPServer(connectionId).catch((err: unknown) => {
          logMcpRouteError("[mcp] Reconnect failed after toggle", err, { connectionId });
        });
      }
    } else {
      await disconnectMCPServer(connectionId);
      unregisterSkillsForConnection(connection.id);
    }

    res.json({ id: connectionId, enabled: newEnabled });
  } catch (err: unknown) {
    logMcpRouteError("[mcp] Error toggling connection", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 7: POST /:connectionId/test — Test connection
router.post("/:connectionId/test", async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!connection || connection.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }

    // Disconnect any active connection first
    await disconnectMCPServer(connectionId);

    const url = connection.url;
    const hostPath = sanitizeUrlForLog(url);

    // SSRF posture (quick 261117-smc): the shared pinned target validates the
    // URL once and returns the ONLY fetch this probe may use — name resolution
    // is pinned to the validated address and redirects fail closed. A rejected
    // target is a generic 400; the resolved address stays in the server log,
    // never in the response.
    let probeTarget: PinnedMcpProbeTarget;
    try {
      probeTarget = await createPinnedMcpProbeTarget(url);
    } catch (err: unknown) {
      // Phase 290 (D-09): metadata-only — host+path only, never the raw message.
      const classification = classifyMcpError(err, { phase: "test", hostPath });
      logger.warn("[mcp] Connection test target rejected", {
        connectionId,
        phase: "test",
        hostPath,
        code: classification.code,
        category: classification.category,
      });
      res.status(400).json({ error: "Connection URL is not a permitted test target" });
      return;
    }

    // Phase 195 (MCPO-01 D-15a): resolve headers through the SAME
    // resolveConnectionHeaders helper connectMCPServer uses — the admin
    // validates the config the same way the live path runs (oauth rows get
    // the server-built Bearer; none/static keep the mcpHeadersSchema path).
    // No duplicated OAuth/header logic in the route.
    const resolved = resolveConnectionHeaders(connection);
    if (!resolved.ok) {
      // Phase 290 (D-07/D-08/D-10): classify + persist, never raw message.
      const failure = await recordMcpConnectionFailure(connectionId, new Error(resolved.error), {
        url: connection.url,
        name: connection.name,
        transport: connection.transportType,
        phase: "test",
      });
      res.json({
        success: false,
        error: failure.lastError,
        code: failure.classification.code,
        hintKey: failure.classification.hintKey,
      });
      return;
    }
    const headers = resolved.headers;
    const transportType = connection.transportType as "sse" | "streamable-http" | undefined;

    // 10-second timeout — the handle is cleared in `finally` so a fast probe
    // does not leave a pending timer behind.
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error("Connection test timed out after 10 seconds")),
        10000,
      );
    });

    let result: {
      success?: boolean;
      toolCount?: number;
      error?: string;
      code?: McpErrorCode;
      hintKey?: string;
      tools?: Array<{ name: string; description: string }>;
    };
    try {
      // D-17: pass transportType so testMCPServerConnection honors StreamableHTTP
      // + 4xx fallback; the fourth argument is the pinned fetch (quick 261117-smc).
      result = await Promise.race([
        testMCPServerConnection(url, headers, transportType, probeTarget.fetch),
        timeoutPromise,
      ]);
    } catch (err: unknown) {
      // Phase 290 (D-07/D-08/D-10): timeout and thrown probe errors are
      // classified/sanitized and persisted — never res.json(raw err.message).
      const failure = await recordMcpConnectionFailure(connectionId, err, {
        url: connection.url,
        name: connection.name,
        transport: connection.transportType,
        phase: "test",
      });
      res.json({
        success: false,
        error: failure.lastError,
        code: failure.classification.code,
        hintKey: failure.classification.hintKey,
      });
      return;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      // Close on every path — success, probe failure and the timeout arm (it
      // aborts a still-in-flight probe). A close failure cannot replace an
      // already-sent response.
      try {
        await probeTarget.close();
      } catch (err: unknown) {
        const classification = classifyMcpError(err, { phase: "test", hostPath });
        logger.warn("[mcp] Probe dispatcher close failed", {
          connectionId,
          phase: "test",
          hostPath,
          code: classification.code,
          category: classification.category,
        });
      }
    }

    if (!result.success) {
      // Phase 290 (D-07/D-08/D-10): the probe returns a classified failure
      // (code/hintKey); the route persists it and answers the sanitized phrase.
      const failure = await recordMcpConnectionFailure(connectionId, result.error ?? "Unknown connection error", {
        url: connection.url,
        name: connection.name,
        transport: connection.transportType,
        phase: "test",
        code: result.code,
      });
      res.json({
        success: false,
        error: failure.lastError,
        code: failure.classification.code,
        hintKey: failure.classification.hintKey,
      });
      return;
    }

    // Phase 290 (D-08): a successful probe clears the persisted last error.
    await clearMcpConnectionFailure(connectionId);

    // On test success, if connection is enabled, auto-connect
    if (connection.enabled) {
      clearConnectionError(connectionId);
      connectMCPServer(connectionId).catch((err: unknown) => {
        const classification = classifyMcpError(err, { phase: "test", hostPath });
        logger.error("[mcp] Auto-connect after test failed", {
          connectionId,
          phase: "test",
          hostPath,
          code: classification.code,
          category: classification.category,
        });
      });
    }

    const toolCount =
      typeof result.toolCount === "number"
        ? result.toolCount
        : Array.isArray(result.tools)
          ? result.tools.length
          : 0;
    if (toolCount === 0) {
      // Zero-tool success is a classified empty_tools hint, not a failure.
      const code: McpErrorCode = result.code ?? "empty_tools";
      res.json({
        success: true,
        toolCount: 0,
        code,
        hintKey: result.hintKey ?? mcpErrorHintKeyFor(code),
      });
      return;
    }
    res.json({
      success: true,
      toolCount,
      ...(result.code ? { code: result.code, hintKey: result.hintKey ?? mcpErrorHintKeyFor(result.code) } : {}),
    });
  } catch (err: unknown) {
    const classification = classifyMcpError(err, { phase: "test" });
    logger.error("[mcp] Error testing connection", {
      phase: "test",
      code: classification.code,
      category: classification.category,
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 7.5: POST /:connectionId/reconnect — explicit Reconnect action
// (Phase 290 DIAG-02, D-10/D-11/D-12). Router-level requireAdmin applies;
// org-asserted 404; disabled and unauthorized OAuth rows are rejected 409.
// Reconnect goes ONLY through connectMCPServer, which owns the per-connection
// lock, lastError persistence/clearing, runtime maps and skill registration.
router.post("/:connectionId/reconnect", async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!connection || connection.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }
    if (!connection.enabled) {
      res.status(409).json({ error: "Connection is disabled" });
      return;
    }
    if (!isOAuthAuthorizedRow(connection)) {
      res.status(409).json({ error: "Connection is not authorized" });
      return;
    }

    const hostPath = sanitizeUrlForLog(connection.url);
    // connectMCPServer is idempotent under withConnectionLock and persists/
    // clears lastError*, invalidates runtime maps and skills.
    const result = await connectMCPServer(connectionId);

    if (result.code) {
      const classification = classifyMcpError(undefined, {
        phase: "reconnect",
        hostPath,
        code: result.code,
      });
      const sanitizedError = sanitizeMcpErrorText(result.lastError ?? "") || "Unknown connection error";
      logMcpEvent(
        "mcp.reconnect",
        {
          connectionId,
          name: connection.name,
          transport: connection.transportType,
          phase: "reconnect",
          hostPath,
          code: classification.code,
          category: classification.category,
        },
        "warn",
      );
      res.json({
        success: false,
        code: result.code,
        hintKey: result.hintKey ?? mcpErrorHintKeyFor(result.code),
        error: sanitizedError,
      });
      return;
    }

    const toolCount = Array.isArray(result.tools) ? result.tools.length : 0;
    logMcpEvent("mcp.reconnect", {
      connectionId,
      name: connection.name,
      transport: connection.transportType,
      phase: "reconnect",
      hostPath,
      toolCount,
    });
    if (toolCount === 0) {
      res.json({
        success: true,
        toolCount: 0,
        code: "empty_tools",
        hintKey: mcpErrorHintKeyFor("empty_tools"),
      });
      return;
    }
    res.json({ success: true, toolCount });
  } catch (err: unknown) {
    const classification = classifyMcpError(err, { phase: "reconnect" });
    logger.error("[mcp] Error reconnecting connection", {
      phase: "reconnect",
      code: classification.code,
      category: classification.category,
    });
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── Phase 195 (MCPO-01): OAuth authorize flow (D-06/D-07/D-14/D-15) ────
// Both routes ride the router-level admin gate AND layer a per-route
// requirePermission("mcp:oauth:manage") (D-15 — the archiveConfig.ts:23
// pattern), deliberately separate from requireAdmin so "configure but not
// authorize" delegations become possible.

// Route 8: POST /:connectionId/oauth/start — mint the signed state + PKCE
// pair, flip the row to pending, return { authorizeUrl } (D-07).
router.post("/:connectionId/oauth/start", requirePermission("mcp:oauth:manage"), async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!connection || connection.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }

    // The row must be an oauth-type connection with a known provider.
    if (connection.authType !== "oauth" || !connection.oauthProvider) {
      res.status(400).json({ error: "Connection is not configured for OAuth" });
      return;
    }
    const def = resolveProvider(connection.oauthProvider);
    if (!def) {
      res.status(400).json({ error: "Unknown OAuth provider" });
      return;
    }

    // D-06 + Phase 293 (MCP-01, D-03/D-05): resolve through the single
    // row→env resolver — a complete row override starts the flow even when
    // the provider env is unset; a partial override is not configured.
    if (!hasClientConfigured(connection.oauthProvider, connection)) {
      res.status(400).json({ error: "OAuth provider client not configured" });
      return;
    }

    // Mint the signed state (JWT_SECRET HS256, 10-min exp) + PKCE verifier.
    // The verifier lives in the process-memory Map ONLY (D-08) — it is used
    // to build the authorize URL below and never leaves the process.
    const { state, verifier } = signOAuthState(connectionId);

    // Scope-REDUCE-ONLY resolution (T-195-02): the row's stored oauthScopes
    // string is intersected with the provider defaults — never amplified.
    const scopes = resolveScopes(def, connection.oauthScopes ?? undefined);

    const authorizeUrl = buildAuthorizeUrl(def, {
      clientId: resolveMcpClientCredentials(connection.oauthProvider, connection).clientId,
      redirectUri: resolveRedirectUri(),
      scopes,
      state,
      codeVerifier: verifier,
    });

    await prisma.mCPConnection.update({
      where: { id: connectionId },
      data: { oauthStatus: "pending", oauthError: null },
    });

    // Audit trail (T-195-10): action + provider only. The state rides inside
    // authorizeUrl by the OAuth spec's design (the IdP echoes it back) — that
    // is the IdP contract, NOT a response leak; it is never echoed in a
    // second field here.
    await logEvent("mcp_connection", connectionId, "mcp.oauth_started", req.userId!, { provider: connection.oauthProvider });

    // oauthStartResponseSchema shape: exactly { authorizeUrl } — no
    // state/code/token field beyond it.
    res.json({ authorizeUrl });
  } catch (err: unknown) {
    // Capacity refusals are retryable (503 global / 429 per-connection);
    // every other error keeps the generic 500 path.
    if (respondOAuthStartCapacity(res, err)) return;
    logMcpRouteError("[mcp] Error starting OAuth flow", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Route 9: DELETE /:connectionId/oauth — provider-revoke (Google; MS skipped,
// RESEARCH A1) + wipe ALL credential columns + enabled=false (Phase 270 D-12:
// revoke disables the row and never reconnects; authType/oauthProvider stay).
router.delete("/:connectionId/oauth", requirePermission("mcp:oauth:manage"), async (req: Request, res: Response) => {
  try {
    const paramResult = mcpConnectionIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "Invalid connection ID", details: paramResult.error.flatten().fieldErrors });
      return;
    }
    const { connectionId } = paramResult.data;

    const connection = await prisma.mCPConnection.findUnique({ where: { id: connectionId } });
    // T-185-10 org assertion: cross-org connection hides as 404 (fail-closed).
    if (!connection || connection.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Connection not found" });
      return;
    }

    // quick 261117-stu (security review): this route wipes the SHARED
    // credentialsEncrypted column. A static connection stores its API key
    // there, so anything that is not an OAuth row must be refused — otherwise
    // "revoke OAuth" would silently destroy an unrelated credential.
    if (connection.authType !== "oauth") {
      res.status(400).json({ error: "Connection is not configured for OAuth" });
      return;
    }

    // Best-effort provider-side revocation (T-195-13): local blob wipe is
    // ALWAYS the primary revocation; Google's revoke endpoint is best-effort
    // (revoking the access token also revokes its refresh token); Microsoft
    // has no RFC-7009 endpoint and returns { ok: true, skipped: true }.
    if (connection.credentialsEncrypted && connection.oauthProvider) {
      const def = resolveProvider(connection.oauthProvider);
      if (def) {
        const decoded = decryptTokenBlob(connection.credentialsEncrypted);
        if (decoded.ok) {
          await revokeProviderToken(def, decoded.blob.accessToken);
        }
      }
    }

    await prisma.mCPConnection.update({
      where: { id: connectionId },
      data: {
        credentialsEncrypted: null,
        tokenExpiresAt: null,
        oauthStatus: "none",
        oauthError: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorAt: null,
        // D-12: revoke turns the connection OFF — it must stay disabled until
        // a fresh authorization succeeds (callback re-enables the row).
        enabled: false,
        // KEEP authType "oauth" + oauthProvider so re-authorizing needs no
        // reconfiguration (D-14: revoke ≠ unconfigure — the admin only drops
        // the grant, the connection keeps its OAuth identity).
      },
    });

    // D-12: drop the live connection and DO NOT reconnect — a revoked row has
    // no grant to authenticate with; reauthorization re-enables + kicks.
    await disconnectMCPServer(connectionId);

    // Security review: the shared blob was wiped — audit the credential clear
    // itself, not only the OAuth revoke, so the trail cannot miss it.
    if (
      typeof connection.credentialsEncrypted === "string" &&
      connection.credentialsEncrypted.length > 0
    ) {
      await logEvent("mcp_connection", connectionId, "mcp.credential_cleared", req.userId!, {
        serverName: connection.name,
      });
    }
    await logEvent("mcp_connection", connectionId, "mcp.oauth_revoked", req.userId!, { provider: connection.oauthProvider ?? "" });

    res.json({ revoked: true });
  } catch (err: unknown) {
    logMcpRouteError("[mcp] Error revoking OAuth", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
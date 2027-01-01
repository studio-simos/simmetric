// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { requireAdmin } from "../middleware/rbac";
import {
  installMcpServerSchema,
  uninstallMcpServerSchema,
  mcpCatalogEntryIdParamSchema,
  mcpHeadersSchema,
  mcpMarketplaceQuerySchema,
  createMcpCatalogEntrySchema,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { isAdmin } from "../utils/auth";
import { logEvent } from "../services/eventLogService";
import { connectMCPServer, disconnectMCPServer, testMCPServerConnection } from "../agent/mcpClient";
import { unregisterSkillsForConnection } from "../agent/skills";
// Phase 197 (MCPO-03 D-08): the shared revoke+wipe helper — the uninstall
// route inlines its flow (it does not delegate to uninstallMcpServer), so
// the hook inserts at the route between the skill unregister and the delete.
import { revokeAndWipeCredentials } from "../services/mcpUninstallService";
import { createPinnedMcpProbeTarget, redactProbeError, type PinnedMcpProbeTarget } from "../services/mcpProbe";
// quick 261117-stu: a static entry's install credential is encrypted before it
// reaches the row; the plaintext is never stored or returned.
import { encrypt } from "../services/encryptionService";
// Phase 293 (MCP-01 D-05 / MCP-03 D-19): row-aware client-configured boolean
// for the install 201 projection (never exposes the secret).
import { hasRowOAuthClientCredentials } from "../services/oauthProviderRegistry";

const router = Router();

/**
 * A catalog row's health is only meaningful once something measured it.
 *
 * The scheduled health-check job iterates installed+enabled MCPConnection rows
 * only (mcpHealthCheckJob.runHealthCheckCycle), so an entry nobody installed
 * would otherwise keep its database default for life. Before this mapping that
 * default was "healthy" and the marketplace presented an unmeasured row as a
 * working server (debug marketplace-dead-mcp-entries). `lastHealthCheck ===
 * null` is the never-measured marker — surface it as the explicit "unknown"
 * state instead of asserting a health nobody observed.
 *
 * This is a read-time mapping so existing rows are fixed immediately, without
 * a data-rewrite migration.
 */
function withMeasuredHealth<
  T extends { healthStatus: string; lastHealthCheck: Date | null },
>(entry: T): T {
  // Truthy check (not `!== null`) also covers a legacy/partial row whose field
  // is absent — the safe reading is always "never measured".
  if (entry.lastHealthCheck) return entry;
  return { ...entry, healthStatus: "unknown" };
}

/**
 * Authorize a query-string workspace before it drives `isInstalled`.
 *
 * Both catalog reads (list and detail) call this, so the gate cannot diverge.
 * Mirrors the app's workspace-access posture (memories.ts
 * `userCanAccessWorkspace`): admins keep their global read; otherwise the
 * caller must own the parent project, carry an explicit WorkspaceAccess grant,
 * or have ProjectAccess on that project.
 *
 * A workspace the caller cannot read is an explicit 403 at the route, not a
 * silent `isInstalled: false` — the boolean itself is what a same-org user
 * could otherwise use to probe another workspace's install state.
 */
async function canReadWorkspace(
  userId: string,
  user: unknown,
  workspaceId: string,
  organizationId: string,
): Promise<boolean> {
  // Audit follow-up: the admin tenant bypass skips the Prisma extension's org
  // filter, so the workspace lookup itself pins the caller's org — even for
  // admins. A foreign-org workspace resolves as missing (same 403 below).
  const workspace = await prisma.workspace.findFirst({
    where: { id: workspaceId, organizationId, deletedAt: null },
    include: { project: true },
  });
  if (!workspace) return false;
  if (isAdmin(user)) return true;
  if (workspace.project?.createdBy === userId) return true;
  const [workspaceAccess, projectAccess] = await Promise.all([
    prisma.workspaceAccess.findFirst({ where: { userId, workspaceId } }),
    prisma.projectAccess.findFirst({ where: { userId, projectId: workspace.project?.id ?? "" } }),
  ]);
  return Boolean(workspaceAccess || projectAccess);
}

/**
 * Validate the catalog read query and, when a workspace is named, authorize
 * it. Returns the workspace id (or undefined) on success; on failure it has
 * already written the response and returns `{ ok: false }`.
 */
async function resolveCatalogWorkspace(
  req: Request,
  res: Response,
): Promise<{ ok: true; workspaceId: string | undefined } | { ok: false }> {
  const queryResult = mcpMarketplaceQuerySchema.safeParse(req.query);
  if (!queryResult.success) {
    res.status(400).json({
      error: "Invalid request body",
      details: queryResult.error.flatten().fieldErrors,
    });
    return { ok: false };
  }
  const workspaceId = queryResult.data.workspaceId;
  if (!workspaceId) return { ok: true, workspaceId: undefined };
  if (
    !req.userId ||
    !(await canReadWorkspace(req.userId, req.user, workspaceId, req.organizationId ?? ""))
  ) {
    res.status(403).json({ error: "Workspace access denied" });
    return { ok: false };
  }
  return { ok: true, workspaceId };
}

// GET / — List all catalog entries (auth only; any authenticated user can browse)
router.get("/", authMiddleware, tenantContextMiddleware, async (req: Request, res: Response) => {
  try {
    const workspaceResult = await resolveCatalogWorkspace(req, res);
    if (!workspaceResult.ok) return;
    const { workspaceId } = workspaceResult;

    const entries = await prisma.mcpCatalogEntry.findMany({
      // quick 260918-qts (D-2): soft-deleted entries are invisible to every
      // catalog reader — the filter also blocks boot-seed resurrection from
      // ever being surfaced to admins
      where: { deletedAt: null },
      orderBy: { name: "asc" },
    });

    let installedSet: Set<string> = new Set();

    if (workspaceId) {
      const connections = await prisma.mCPConnection.findMany({
        // Explicit org filter: the admin bypass skips the tenant extension.
        where: { workspaceId, source: "marketplace", organizationId: req.organizationId! },
        select: { catalogEntryId: true },
      });
      installedSet = new Set(
        connections
          .map((c) => c.catalogEntryId)
          .filter((id): id is string => id !== null)
      );
    }

    const entriesWithInstalled = entries.map((entry) => ({
      ...withMeasuredHealth(entry),
      isInstalled: installedSet.has(entry.id),
    }));

    res.json(entriesWithInstalled);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error listing catalog", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /:id — Get single catalog entry detail (auth only; any authenticated user can browse)
router.get("/:entryId", authMiddleware, tenantContextMiddleware, async (req: Request, res: Response) => {
  try {
    const paramResult = mcpCatalogEntryIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { entryId } = paramResult.data;

    // Validate + authorize the workspace BEFORE any connection lookup: an
    // unreadable workspace must not answer the installed-state question.
    const workspaceResult = await resolveCatalogWorkspace(req, res);
    if (!workspaceResult.ok) return;
    const { workspaceId } = workspaceResult;

    // T-185-10 disposition (Pitfall-2 grep-gate): exempt model —
    // McpCatalogEntry is the GLOBAL marketplace catalog (no org column,
    // not in TENANT_READ_MODELS); the org-owning resource is the
    // MCPConnection the install creates.
    const entry = await prisma.mcpCatalogEntry.findUnique({
      where: { id: entryId },
    });

    if (!entry || entry.deletedAt) {
      res.status(404).json({ error: "Catalog entry not found" });
      return;
    }

    // Parity with the list route above: `isInstalled` is a workspace-scoped
    // fact, so the detail read cannot answer it without a workspace. The
    // frontend's useMarketplaceEntry sends the active id; a request without
    // one gets false (resolveCatalogWorkspace validated/authorized it above).
    let isInstalled = false;

    if (workspaceId) {
      // `source: "marketplace"` is load-bearing: a manually created connection
      // sharing this catalogEntryId must not make the catalog offer Uninstall,
      // which would 404 on the uninstall route.
      const connection = await prisma.mCPConnection.findFirst({
        where: { catalogEntryId: entryId, workspaceId, source: "marketplace", organizationId: req.organizationId! },
        select: { id: true },
      });
      isInstalled = connection !== null;
    }

    res.json({ ...withMeasuredHealth(entry), isInstalled });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error fetching catalog entry", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// All other marketplace operations require admin access
// Phase 185 (D-09): tenant slot between the gates — auth → tenant → admin.
// McpCatalogEntry reads here are org-agnostic catalog rows; the slot keeps
// the ALS store open for the downstream Tier-A MCPConnection installs.
router.use(authMiddleware, tenantContextMiddleware, requireAdmin);

// POST / — Create a catalog entry (admin only, used by E2E tests and admin panel)
router.post("/", async (req: Request, res: Response) => {
  try {
    // T-197-06 (Phase 197 MCPO-03 D-04): the raw req.body destructure is the
    // closed trust-boundary gap — every field now validates through the
    // shared Zod schema (incl. the oauth⇔provider refines) before the DB.
    const parsed = createMcpCatalogEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    const { name, url, transportType, description, category, version, author, verificationTier, headers, authType, oauthProvider, authHeaderName, authValuePrefix } = parsed.data;

    // D-12 write-side parity: validate admin-supplied catalog headers against
    // mcpHeadersSchema (hop-by-hop blocklist, name regex, size limits) before
    // persisting. Without this, invalid headers could be copied verbatim into
    // MCPConnection.headers on every install that does not pass an override.
    // (Post-schema the field is Record<string,string> | undefined — the old
    // string-form acceptance died with the raw destructure.)
    if (headers !== undefined) {
      const hdr = mcpHeadersSchema.safeParse(headers);
      if (!hdr.success) {
        res.status(400).json({
          error: "Invalid MCP headers",
          details: hdr.error.issues.map((i) => i.message),
        });
        return;
      }
    }

    const entry = await prisma.mcpCatalogEntry.create({
      data: {
        name,
        url,
        transportType: transportType || "sse",
        description: description || null,
        category: category || null,
        version: version || null,
        author: author || null,
        verificationTier: verificationTier || "unverified",
        headers: headers ? JSON.stringify(headers) : "{}",
        // Phase 197 (D-04): additive OAuth fields — install-count/health
        // columns stay admin/runtime-owned (never client-writable).
        authType: authType ?? "none",
        oauthProvider: oauthProvider ?? null,
        // quick 261117-stu: the non-secret injection shape for a static
        // entry. An entry never stores the credential itself.
        authHeaderName: authHeaderName ?? "Authorization",
        authValuePrefix: authValuePrefix ?? "Bearer ",
      },
    });

    res.status(201).json(entry);
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error creating catalog entry", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:entryId/install — Install an MCP server from the catalog (MCP-03, per D-01 through D-04)
router.post("/:entryId/install", async (req: Request, res: Response) => {
  try {
    // 1. Validate entryId param (UUID)
    const paramResult = mcpCatalogEntryIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { entryId } = paramResult.data;

    // 2. Validate request body (D-01: workspaceId required)
    const parsed = installMcpServerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    const { workspaceId, name: overrideName, headers: overrideHeaders, credential } = parsed.data;

    // D-12 write-side parity: validate override headers against mcpHeadersSchema
    // (hop-by-hop blocklist, name regex, size limits) before persisting.
    // Mirrors the write-side guard in mcp.ts POST/PUT routes.
    if (overrideHeaders && Object.keys(overrideHeaders).length > 0) {
      const hdr = mcpHeadersSchema.safeParse(overrideHeaders);
      if (!hdr.success) {
        res.status(400).json({
          error: "Invalid MCP headers",
          details: hdr.error.issues.map((i) => i.message),
        });
        return;
      }
    }

    // 2b. Audit follow-up: prove the target workspace belongs to the caller's
    // org before installing. The admin tenant bypass skips the Prisma
    // extension's org filter, and the workspaceId FK only proves existence —
    // without this an admin could install into another org's workspace (same
    // guard as connectors.ts T-198-04). Missing, soft-deleted and foreign-org
    // targets share one fail-closed 400 answer.
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, organizationId: true, deletedAt: true },
    });
    if (
      !workspace ||
      workspace.deletedAt !== null ||
      workspace.organizationId !== req.organizationId
    ) {
      res.status(400).json({ error: "Workspace not found in your organization" });
      return;
    }

    // 3. Find catalog entry -- 404 if not found
    // T-185-10 disposition: exempt global catalog model (rationale above).
    const catalogEntry = await prisma.mcpCatalogEntry.findUnique({
      where: { id: entryId },
    });
    // quick 260918-qts: soft-deleted entries cannot be installed (D-2)
    if (!catalogEntry || catalogEntry.deletedAt) {
      res.status(404).json({ error: "Catalog entry not found" });
      return;
    }

    // Phase 293 (MCP-03, D-14, T-293-07): honest availability gate. It runs
    // BEFORE the static-credential and duplicate checks so a non-available
    // entry always answers the honest 409 regardless of credential/duplicate
    // input; the flat { error, code } body is parsed by the frontend ApiError.
    if (catalogEntry.availabilityStatus !== "available") {
      res.status(409).json({
        error:
          catalogEntry.availabilityNote ??
          "This provider is not available for installation yet.",
        code: "provider_unavailable",
      });
      return;
    }

    // quick 261117-stu: a static entry requires the write-only credential; a
    // credential on a non-static entry is spurious (rejected, never silently
    // ignored). The value is encrypted below and never echoed.
    if (catalogEntry.authType === "static" && !credential) {
      res.status(400).json({ error: "This catalog entry requires a credential" });
      return;
    }
    if (catalogEntry.authType !== "static" && credential !== undefined) {
      res.status(400).json({
        error: "This catalog entry does not accept a credential",
      });
      return;
    }

    // 4. Check for duplicate install (D-03: reject with 409)
    // WR-05: filter by source: "marketplace" to match the uninstall route's
    // eligibility predicate. Without this, a manual MCPConnection sharing a
    // catalogEntryId would 409 on install but 404 on uninstall.
    const existing = await prisma.mCPConnection.findFirst({
      where: { catalogEntryId: entryId, workspaceId, source: "marketplace", organizationId: req.organizationId! },
    });
    if (existing) {
      res.status(409).json({
        error:
          "This MCP server is already installed in the selected workspace. Enable or disable it from the MCP Connections settings.",
      });
      return;
    }

    // 5. Build connection data (D-02: copy url, transportType from catalog; override name/headers from body)
    // IN-01: type as Prisma.MCPConnectionUncheckedCreateInput so field-name
    // typos surface at compile time rather than as a runtime Prisma error.
    // Uses the Unchecked variant because the install path sets scalar FK
    // fields (workspaceId, projectId, catalogEntryId) directly instead of
    // using the relation-connect syntax required by MCPConnectionCreateInput.
    const connectionData: Prisma.MCPConnectionUncheckedCreateInput = {
      name: overrideName || catalogEntry.name,
      url: catalogEntry.url,
      transportType: catalogEntry.transportType || "sse",
      workspaceId,
      projectId: null,
      enabled: true,
      catalogEntryId: entryId,
      source: "marketplace",
      // CR-03 (185-05, D-04): explicit org stamp (Tier-A model — same
      // self-visibility class as the mcp.ts create).
      organizationId: req.organizationId!,
      // Phase 197 (MCPO-03 D-05): copy the entry's OAuth identity so the
      // admin completes authorization through the 195 Connect flow. Non-oauth
      // entries keep the column defaults (spread arm empty — byte-identical).
      // Phase 270 (D-17): an install starts in "none" (needs Connect) — never a
      // fake "pending"; only a real oauth/start flow may show pending.
      ...(catalogEntry.authType === "oauth"
        ? { authType: "oauth", oauthProvider: catalogEntry.oauthProvider, oauthStatus: "none" }
        : {}),
    };

    // quick 261117-stu: a static install copies the entry's injection shape and
    // stores the supplied credential encrypted. Neither is oauth, so the
    // auto-connect branch below still fires.
    if (catalogEntry.authType === "static") {
      connectionData.authType = "static";
      connectionData.authHeaderName = catalogEntry.authHeaderName;
      connectionData.authValuePrefix = catalogEntry.authValuePrefix;
      if (credential !== undefined) {
        connectionData.credentialsEncrypted = encrypt(credential);
      }
    }

    if (overrideHeaders) {
      connectionData.headers = JSON.stringify(overrideHeaders);
    } else if (catalogEntry.headers && catalogEntry.headers !== "{}") {
      // D-12 write-side parity: validate catalog-supplied headers before copying
      // them into the new MCPConnection row. Bad catalog headers surface as a
      // 400 here rather than a misleading 201 + broken next-status-poll.
      let parsedCatalogHeaders: unknown;
      try {
        parsedCatalogHeaders = JSON.parse(catalogEntry.headers);
      } catch {
        res.status(400).json({
          error: "Catalog entry has invalid headers",
          details: ["stored headers are not valid JSON"],
        });
        return;
      }
      const hdr = mcpHeadersSchema.safeParse(parsedCatalogHeaders);
      if (!hdr.success) {
        res.status(400).json({
          error: "Catalog entry has invalid headers",
          details: hdr.error.issues.map((i) => i.message),
        });
        return;
      }
      connectionData.headers = catalogEntry.headers; // Phase 22 stores as JSON string
    } else {
      connectionData.headers = "{}";
    }

    // 6. Create MCPConnection in DB
    const connection = await prisma.mCPConnection.create({ data: connectionData });

    // Audit log: record install action (D-10)
    await logEvent("mcp_connection", connection.id, "mcp.installed", req.userId!, {
      catalogEntryId: entryId,
      workspaceId,
      serverName: connection.name,
    });

    // quick 261117-stu: the credential was stored on the row — audit it by
    // name only, never the value.
    if (catalogEntry.authType === "static" && credential !== undefined) {
      await logEvent("mcp_connection", connection.id, "mcp.credential_set", req.userId!, {
        catalogEntryId: entryId,
        workspaceId,
        serverName: connection.name,
      });
    }

    // 7. Fire-and-forget auto-connect (D-04: connection failure logged, NOT propagated to HTTP)
    // Phase 197 (MCPO-03 D-05): OAuth entries skip auto-connect — there is no
    // URL to connect until the token exists; the admin completes via the 195
    // Connect flow (oauth/start), then the callback reconnects. Skipping also
    // avoids a pointless connectionErrors entry against the placeholder URL.
    if (catalogEntry.authType !== "oauth") {
      connectMCPServer(connection.id).catch((err: unknown) => {
        logger.error("[marketplace] Auto-connect failed after install", {
          connectionId: connection.id,
          catalogEntryId: entryId,
          error: (err instanceof Error ? err.message : String(err)),
        });
      });
    }

    // 8. Return 201 with connection (same shape as POST /api/mcp-connections)
    // Phase 197 (T-197-06 posture): the secret-bearing oauth columns are
    // stripped from the 201 response — mcp.ts POST returns the row through
    // sanitizeMcpConnection (credentialsEncrypted/oauthError removed), and
    // this route must hold the same leak-pin contract (the E2E leak pin
    // asserts BOTH the connection-list AND the install response). The
    // non-secret oauth badge fields (authType/oauthStatus/oauthProvider)
    // stay — the UI renders from them.
    const {
      credentialsEncrypted: _ce,
      oauthClientSecretEncrypted: _ose,
      oauthError: _oe,
      ...connectionPublic
    } = connection;
    res.status(201).json({
      ...connectionPublic,
      headers: JSON.parse(connection.headers),
      // quick 261117-stu: the only credential-derived response field.
      hasCredential: Boolean(connection.credentialsEncrypted),
      // Phase 293 (MCP-01 D-05 / MCP-03 D-19, T-293-09): booleans only — the
      // encrypted per-connection client secret never leaves the server.
      hasOAuthClientSecret: typeof _ose === "string" && _ose.length > 0,
      clientConfigured: hasRowOAuthClientCredentials(
        connection.oauthProvider ?? "",
        {
          oauthClientId: connection.oauthClientId,
          oauthClientSecretEncrypted: _ose,
        },
      ),
    });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error installing MCP server", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /:entryId/uninstall — Uninstall an MCP server (MCP-05, per D-05 through D-07)
router.post("/:entryId/uninstall", async (req: Request, res: Response) => {
  try {
    // 1. Validate entryId param (UUID)
    const paramResult = mcpCatalogEntryIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { entryId } = paramResult.data;

    // 2. Validate request body (D-06: workspaceId required)
    const parsed = uninstallMcpServerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    const { workspaceId } = parsed.data;

    // 3. Find MCPConnection by catalogEntryId + workspaceId (only marketplace-installed)
    const connection = await prisma.mCPConnection.findFirst({
      where: { catalogEntryId: entryId, workspaceId, source: "marketplace", organizationId: req.organizationId! },
    });
    if (!connection) {
      res.status(404).json({
        error:
          "No installed connection found for this catalog entry in the specified workspace.",
      });
      return;
    }

    // 4. Disconnect runtime + unregister skills (D-05: hard delete cleanup)
    await disconnectMCPServer(connection.id);
    unregisterSkillsForConnection(connection.id);

    // Phase 197 (MCPO-03 D-08): best-effort provider-side revocation BEFORE
    // the hard delete (fail-open-to-wipe) — the blob dies with the row.
    await revokeAndWipeCredentials(connection);

    // 5. Hard delete DB record (D-05: no soft-delete, no tombstone -- D-07: reinstall = just install again).
    // Clear chat pins first: chat_mcp_pins.connectionId is a NoAction FK, so a
    // pinned connection made the delete throw P2003 (500) AFTER the runtime was
    // already torn down — leaving a dead but still-listed connection.
    await prisma.chatMCPPin.deleteMany({ where: { connectionId: connection.id } });
    await prisma.mCPConnection.delete({ where: { id: connection.id } });

    // Audit log: record uninstall action (D-10)
    await logEvent("mcp_connection", connection.id, "mcp.uninstalled", req.userId!, {
      catalogEntryId: entryId,
      workspaceId,
      serverName: connection.name,
    });

    // 6. Success (UI-SPEC copy)
    res.json({ message: "MCP server uninstalled" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error uninstalling MCP server", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Record a manual catalog probe using the SAME staleness ladder as
 * mcpHealthCheckJob.runHealthCheckCycle: success resets to healthy/0, the 1st
 * and 2nd consecutive failure stay "stale" (counter 1 then 2), and the 3rd+
 * is "down". One ladder means a manual test can never contradict the job.
 */
async function recordCatalogProbe(
  entryId: string,
  success: boolean,
  error?: string,
): Promise<void> {
  const now = new Date();

  if (success) {
    await prisma.mcpCatalogEntry.update({
      where: { id: entryId },
      data: {
        healthStatus: "healthy",
        lastHealthCheck: now,
        lastHealthError: null,
        consecutiveFailures: 0,
      },
    });
    return;
  }

  const entry = await prisma.mcpCatalogEntry.findUnique({
    where: { id: entryId },
    select: { consecutiveFailures: true },
  });
  const failures = (entry?.consecutiveFailures ?? 0) + 1;

  await prisma.mcpCatalogEntry.update({
    where: { id: entryId },
    data: {
      healthStatus: failures >= 3 ? "down" : "stale",
      lastHealthCheck: now,
      lastHealthError: error ?? "Probe failed",
      consecutiveFailures: failures,
    },
  });
}

// POST /:entryId/test — Probe a catalog entry BEFORE installing it (admin only)
//
// The install flow copies url+headers+transportType into a new MCPConnection,
// so a catalog test is exactly the connection test minus the row: this route
// reuses testMCPServerConnection (the same side-effect-free helper behind
// POST /api/mcp-connections/:connectionId/test) and persists nothing except
// the probe result on the catalog row.
//
// SSRF posture: both this route and the existing connection-test path call
// createPinnedMcpProbeTarget (services/mcpProbe) before the outbound connect,
// resolve DNS once and connect only to the validated IP through the returned
// fetch — the guard cannot diverge between them. A rejected target is a
// generic 400; the resolved address stays in the server log.
//
// OAuth entries are refused: their health signal is the token refresh job, not
// an anonymous transport ping (mcpHealthCheckJob excludes authType="oauth" for
// the same reason). Probing one would measure the login wall and could flip a
// live entry to stale/down.
router.post("/:entryId/test", async (req: Request, res: Response) => {
  try {
    const paramResult = mcpCatalogEntryIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { entryId } = paramResult.data;

    const entry = await prisma.mcpCatalogEntry.findUnique({ where: { id: entryId } });
    if (!entry || entry.deletedAt) {
      res.status(404).json({ error: "Catalog entry not found" });
      return;
    }

    if (entry.authType === "oauth") {
      res.json({
        success: false,
        error:
          "OAuth catalog entries cannot be probed before installation; install and authorize first.",
      });
      return;
    }

    let headers: Record<string, string> | undefined;
    try {
      const parsed: unknown = JSON.parse(entry.headers || "{}");
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        Object.keys(parsed).length > 0
      ) {
        headers = parsed as Record<string, string>;
      }
    } catch {
      res.status(400).json({
        error: "Catalog entry has invalid headers",
        details: ["stored headers are not valid JSON"],
      });
      return;
    }

    // Same write-side guard the install route applies before copying catalog
    // headers into a connection: a header config error is a 400, NOT a probe
    // failure — recording it as stale/down would blame the server for bad data.
    if (headers) {
      const hdr = mcpHeadersSchema.safeParse(headers);
      if (!hdr.success) {
        res.status(400).json({
          error: "Catalog entry has invalid headers",
          details: hdr.error.issues.map((i) => i.message),
        });
        return;
      }
    }

    // SSRF posture (quick 261117-smc): the catalog URL is admin-curated but
    // still attacker-influenced when an admin pastes an entry. The shared
    // pinned target validates it once and supplies the only fetch the probe
    // may use (pinned name resolution, redirects fail closed); the resolved
    // target is never echoed to the client.
    let probeTarget: PinnedMcpProbeTarget;
    try {
      probeTarget = await createPinnedMcpProbeTarget(entry.url);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      logger.warn("[marketplace] Catalog probe target rejected", { entryId, error: detail });
      await logEvent("mcp_catalog_entry", entryId, "mcp_catalog.probe", req.userId ?? null, {
        success: false,
        reason: "target rejected",
      });
      res.status(400).json({ error: "Catalog entry URL is not a permitted probe target" });
      return;
    }

    // 10-second timeout — mirror POST /api/mcp-connections/:connectionId/test.
    // The handle is cleared in `finally` so a fast probe does not leave a
    // pending timer behind (open-handle warning in tests / process shutdown).
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error("Connection test timed out after 10 seconds")),
        10000,
      );
    });

    let result: {
      success: boolean;
      error?: string;
      toolCount?: number;
      tools?: Array<{ name: string; description: string }>;
    };
    try {
      result = await Promise.race([
        testMCPServerConnection(
          entry.url,
          headers,
          entry.transportType as "sse" | "streamable-http",
          probeTarget.fetch,
        ),
        timeoutPromise,
      ]);
    } catch (err: unknown) {
      result = { success: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      // Close on every path, including the timeout arm; a dispatcher failure
      // is logged and must not skip recordCatalogProbe below.
      try {
        await probeTarget.close();
      } catch (err: unknown) {
        logger.warn("[marketplace] Probe dispatcher close failed", {
          entryId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // The raw transport error may carry resolved internal IPs/ports. It is
    // logged here and returned to the calling administrator, but the catalog
    // column is readable by every authenticated user — persist a redacted
    // reason only.
    if (!result.success) {
      logger.warn("[marketplace] Catalog probe failed", { entryId, error: result.error });
    }
    const persistedReason = result.success ? undefined : redactProbeError(result.error);
    await recordCatalogProbe(entryId, result.success, persistedReason);
    await logEvent("mcp_catalog_entry", entryId, "mcp_catalog.probe", req.userId ?? null, {
      success: result.success,
      ...(result.success ? {} : { reason: persistedReason }),
    });
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error testing catalog entry", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /:entryId — Delete a single catalog entry (quick 260918-qts, D-1)
// Inherits the router.use(authMiddleware, tenantContextMiddleware, requireAdmin)
// chain above — admin-only, exactly like install/uninstall.
router.delete("/:entryId", async (req: Request, res: Response) => {
  try {
    // 1. Validate entryId param (UUID)
    const paramResult = mcpCatalogEntryIdParamSchema.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({
        error: "Invalid request body",
        details: paramResult.error.flatten().fieldErrors,
      });
      return;
    }
    const { entryId } = paramResult.data;

    // 2. Load the entry — 404 when missing OR already soft-deleted
    // T-185-10 disposition: exempt global catalog model (rationale above).
    const entry = await prisma.mcpCatalogEntry.findUnique({
      where: { id: entryId },
    });
    if (!entry || entry.deletedAt) {
      res.status(404).json({ error: "Catalog entry not found" });
      return;
    }

    // 3. In-use guard (T-QTS-02): a catalog entry still referenced by any
    // MCPConnection cannot be deleted — the admin must uninstall it from
    // those workspaces first. No cascade surprise (explicit D-1 disposition).
    const inUseCount = await prisma.mCPConnection.count({
      where: { catalogEntryId: entryId },
    });
    if (inUseCount > 0) {
      res.status(409).json({
        error:
          "This catalog entry is still installed in one or more workspaces. Uninstall it from those workspaces before deleting it from the marketplace.",
      });
      return;
    }

    // 4. Soft delete (repo norm + D-2): update deletedAt instead of a hard
    // delete so the boot-time seed upsert (whose update clause never touches
    // deletedAt) cannot resurrect the entry on restart.
    await prisma.mcpCatalogEntry.update({
      where: { id: entryId },
      data: { deletedAt: new Date() },
    });

    // 5. Audit log (T-QTS-03): mirrors install/uninstall audit discipline
    await logEvent("mcp_catalog_entry", entryId, "mcp.catalog_entry_deleted", req.userId!, {
      name: entry.name,
    });

    res.json({ message: "Catalog entry deleted" });
  } catch (err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
    logger.error("[marketplace] Error deleting catalog entry", { error: message });
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

// ===== MCP Connection Schemas =====
// Per BACK-03: Zod validation for MCP connection CRUD routes.
// Per D-01: Transport type enum restricted to sse and streamable-http only (stdio excluded).
// Per D-05: Scope fields (projectId, workspaceId) are mutually exclusive, exactly one required.
// Per D-07/D-08: Schema names follow camelCase convention, type names use Input suffix.

// Internal transport type enum -- D-01: stdio excluded at schema level
const mcpTransportTypeEnum = z.enum(["sse", "streamable-http"]);

// Header-name grammar -- D-12. Declared BEFORE any schema object because
// `z.string().regex(headerNameRegex)` in a catalog/connection field is
// evaluated at module load: a later `const` would hit the TDZ.
const headerNameRegex = /^[A-Za-z0-9-]+$/;

// Write-only static credential -- quick 261117-stu. The value is accepted on
// create/update/install and never returned by any route; the only
// credential-derived response field is `hasCredential`.

// Non-secret injection shape for a static credential: the header the value is
// injected under and the prefix concatenated before it.
const authHeaderNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(headerNameRegex, { message: "Invalid header name" })
  // quick 261117-stu (security review): the injected header must obey the same
  // hop-by-hop blocklist as mcpHeadersSchema — an admin-supplied injection name
  // must not smuggle `Connection`/`Transfer-Encoding` past the gate.
  .refine((name) => !HOP_BY_HOP_BLOCKLIST.has(name.toLowerCase()), {
    message: "Hop-by-hop headers are blocked",
  });
// CR/LF/NUL in a header value is the injection vector; everything else
// (including UTF-8 secrets and prefixes) is left untouched.
const headerValueHasInjection = (value: string): boolean => /[\r\n\0]/.test(value);
const authValuePrefixSchema = z
  .string()
  .max(64)
  .refine((value) => !headerValueHasInjection(value), {
    message: "Invalid header value prefix",
  });
const credentialSchema = z
  .string()
  .min(1, "Credential must not be empty")
  .max(4096, "Credential max 4096 chars")
  .refine((value) => !headerValueHasInjection(value), {
    message: "Credential contains invalid characters",
  });

// Health status enum -- D-04: operational status of MCP server connectivity
const healthStatusSchema = z.enum(["healthy", "stale", "down"]);
type HealthStatus = z.infer<typeof healthStatusSchema>;

// Verification tier enum -- D-06: trust signal for catalog entries
const verificationTierSchema = z.enum(["official", "verified_community", "unverified"]);
type VerificationTier = z.infer<typeof verificationTierSchema>;

// --- OAuth Schemas (Phase 195, MCPO-01 D-03) ---

// Internal auth type enum -- D-01: "none" = no header semantics (legacy rows
// never backfilled to "static", spec §9-4); "static" = explicit headers;
// "oauth" = connection-level OAuth 2.0 authorization-code flow.
const mcpAuthTypeEnum = z.enum(["none", "static", "oauth"]);
type McpAuthType = z.infer<typeof mcpAuthTypeEnum>;

// OAuth lifecycle status -- D-01: mirrors the MCPConnection.oauthStatus
// column. EXPORTED for the Phase 196 UI badges (authorized/error/pending).
// @latentByDesign — Phase 196 shipped the badges rendering the status
// inline; the named schema awaits the badge-type wiring (195-01 intent).
export const oauthStatusSchema = z.enum(["none", "pending", "authorized", "error"]);
/** @latentByDesign — paired inferred type of oauthStatusSchema (Phase 196 UI). */
export type OauthStatus = z.infer<typeof oauthStatusSchema>;

// OAuth start response -- D-07: the shape of POST /:connectionId/oauth/start.
// Phase 196 UI consumers open { authorizeUrl } in the browser/popup.
// @latentByDesign — the start route validates inline today; the named shape
// is the 195-01 cross-phase contract for the deferred UI consumer.
export const oauthStartResponseSchema = z.object({
  authorizeUrl: z.string().min(1),
});
/** @latentByDesign — paired inferred type of oauthStartResponseSchema. */
export type OauthStartResponse = z.infer<typeof oauthStartResponseSchema>;

// --- Create Schema ---

export const createMcpConnectionSchema = z
  .object({
    name: z.string().min(1, "Connection name is required").max(200),
    url: z.string().url("Invalid MCP connection URL"),
    transportType: mcpTransportTypeEnum.default("sse"),
    projectId: z.string().uuid("Invalid project ID").optional(),
    workspaceId: z.string().uuid("Invalid workspace ID").optional(),
    headers: z.record(z.string(), z.string()).optional().default({}),
    enabled: z.boolean().optional().default(true),
    // Phase 195 (D-03): optional OAuth fields. oauthScopes is a
    // space-separated string resolved through the server-side registry
    // (scope-reduce-only — the registry may only REDUCE provider defaults).
    authType: mcpAuthTypeEnum.optional(),
    oauthProvider: z.string().optional(),
    oauthScopes: z.string().optional(),
    oauthClientId: z.string().max(4096).optional(),
    // Phase 293 (MCP-01, D-06): write-only per-connection OAuth client secret
    // and explicit clear flag; never returned by any route.
    oauthClientSecret: z.string().min(1).max(4096).optional(),
    clearOAuthClientCredentials: z.boolean().optional(),
    // quick 261117-stu: write-only static credential + its non-secret
    // injection shape. CREATE treats an absent authType as "none", so these
    // are only meaningful with an explicit "static".
    credential: credentialSchema.optional(),
    authHeaderName: authHeaderNameSchema.optional(),
    authValuePrefix: authValuePrefixSchema.optional(),
  })
  .refine(
    (data) =>
      (data.projectId && !data.workspaceId) ||
      (!data.projectId && data.workspaceId),
    { message: "Exactly one of projectId or workspaceId is required" }
  )
  // quick 261117-stu: a credential / header shape is only meaningful for
  // static auth. Absent authType = "none" default, so it is rejected too.
  .refine(
    (data) =>
      data.authType === "static" ||
      (data.credential === undefined &&
        data.authHeaderName === undefined &&
        data.authValuePrefix === undefined),
    { message: "credential and header shape are only allowed when authType is static" }
  )
  // Phase 195 (D-03): authType "oauth" requires a provider (registry key).
  .refine(
    (data) => data.authType !== "oauth" || (data.oauthProvider !== undefined && data.oauthProvider.length > 0),
    { message: "oauthProvider is required when authType is oauth" }
  )
  // Phase 195 (D-03): spurious oauth fields are only meaningful with
  // authType "oauth". CREATE treats an ABSENT authType as its "none" default
  // (Prisma column default), so oauth fields with no authType are spurious —
  // oauth fields are allowed ONLY when authType === "oauth".
  .refine(
    (data) =>
      data.authType === "oauth" ||
      (data.oauthProvider === undefined &&
        data.oauthScopes === undefined &&
        data.oauthClientId === undefined &&
        data.oauthClientSecret === undefined &&
        data.clearOAuthClientCredentials === undefined),
    { message: "oauth fields are only allowed when authType is oauth" }
  );

export type McpConnectionCreateInput = z.infer<typeof createMcpConnectionSchema>;

// --- Update Schema ---
// Per Pitfall 4: Do NOT use .partial() to derive from create schema.
// .partial() strips .refine() calls. Define as its own z.object with all fields optional.

export const updateMcpConnectionSchema = z
  .object({
    name: z.string().min(1, "Connection name is required").max(200).optional(),
    url: z.string().url("Invalid MCP connection URL").optional(),
    transportType: mcpTransportTypeEnum.optional(),
    projectId: z.string().uuid("Invalid project ID").optional(),
    workspaceId: z.string().uuid("Invalid workspace ID").optional(),
    headers: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    // Phase 195 (D-03): same optional OAuth fields as create (no .partial()).
    authType: mcpAuthTypeEnum.optional(),
    oauthProvider: z.string().optional(),
    oauthScopes: z.string().optional(),
    oauthClientId: z.string().max(4096).optional(),
    // Phase 293 (MCP-01, D-06): write-only per-connection OAuth client
    // secret and explicit clear flag.
    oauthClientSecret: z.string().min(1).max(4096).optional(),
    clearOAuthClientCredentials: z.boolean().optional(),
    // quick 261117-stu: write-only static credential + injection shape.
    credential: credentialSchema.optional(),
    authHeaderName: authHeaderNameSchema.optional(),
    authValuePrefix: authValuePrefixSchema.optional(),
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    { message: "At least one field must be provided for update" }
  )
  // quick 261117-stu: rejected only when authType is EXPLICITLY non-static;
  // an absent authType is allowed because the route must compare it with the
  // row it loads.
  .refine(
    (data) =>
      !(data.authType !== undefined && data.authType !== "static") ||
      (data.credential === undefined &&
        data.authHeaderName === undefined &&
        data.authValuePrefix === undefined),
    { message: "credential and header shape are only allowed when authType is static" }
  )
  .refine(
    (data) => {
      // If neither scope field is present in the update, skip mutual exclusivity check
      // (allows updating name/url without touching scope -- D-06)
      if (data.projectId === undefined && data.workspaceId === undefined) return true;
      // Exactly one of projectId or workspaceId must be set
      return (
        (data.projectId !== undefined && data.workspaceId === undefined) ||
        (data.projectId === undefined && data.workspaceId !== undefined)
      );
    },
    { message: "Exactly one of projectId or workspaceId is required" }
  )
  // Phase 195 (D-03): authType "oauth" requires a provider (skipped when
  // authType is absent so unrelated updates never trip it).
  .refine(
    (data) => data.authType !== "oauth" || (data.oauthProvider !== undefined && data.oauthProvider.length > 0),
    { message: "oauthProvider is required when authType is oauth" }
  )
  // Phase 195 (D-03): spurious oauth fields rejected on non-oauth authType
  // (skipped when authType is absent — the row keeps its current value, which
  // may legitimately already be "oauth" via the dedicated authorize flow).
  .refine(
    (data) =>
      !(data.authType !== undefined && data.authType !== "oauth") ||
      (data.oauthProvider === undefined &&
        data.oauthScopes === undefined &&
        data.oauthClientId === undefined &&
        data.oauthClientSecret === undefined &&
        data.clearOAuthClientCredentials === undefined),
    { message: "oauth fields are only allowed when authType is oauth" }
  );

export type McpConnectionUpdateInput = z.infer<typeof updateMcpConnectionSchema>;

// --- Catalog Entry Schemas (Phase 197, MCPO-03 D-04) ---

// Catalog entries are "none" | "static" | "oauth" (quick 261117-stu makes
// "static" legal: a static entry describes how its install credential is
// injected). Legacy entries remain "none" | "oauth".
const mcpCatalogAuthTypeEnum = z.enum(["none", "static", "oauth"]);

export const createMcpCatalogEntrySchema = z
  .object({
    name: z.string().min(1).max(200),
    url: z.string().url("Invalid MCP connection URL"),
    transportType: mcpTransportTypeEnum.default("sse"),
    description: z.string().optional(),
    category: z.string().optional(),
    version: z.string().optional(),
    author: z.string().optional(),
    verificationTier: verificationTierSchema.optional(),
    headers: z.record(z.string(), z.string()).optional(),
    // Phase 197 (D-04): additive OAuth fields — catalog entries are
    // none|static|oauth (quick 261117-stu adds "static"; the header shape
    // below describes how the install credential is injected).
    authType: mcpCatalogAuthTypeEnum.optional(),
    oauthProvider: z.string().optional(),
    // quick 261117-stu: non-secret injection shape for static entries. The
    // route applies the "Authorization" / "Bearer " defaults.
    authHeaderName: authHeaderNameSchema.optional(),
    authValuePrefix: authValuePrefixSchema.optional(),
  })
  // Phase 197 (D-04, 195 D-03 refine conventions): oauth requires a provider.
  .refine(
    (data) => data.authType !== "oauth" || (data.oauthProvider !== undefined && data.oauthProvider.length > 0),
    { message: "oauthProvider is required when authType is oauth" }
  )
  // Phase 197 (D-04, 195 D-03 refine conventions): spurious oauth field on a
  // non-oauth entry is rejected (absent authType resolves to the "none"
  // column default — provider with no oauth flag is spurious).
  .refine(
    (data) => data.authType === "oauth" || data.oauthProvider === undefined,
    { message: "oauthProvider is only allowed when authType is oauth" }
  );

export type CreateMcpCatalogEntryInput = z.infer<typeof createMcpCatalogEntrySchema>;

// Per Pitfall 4 (195 D-03): do NOT derive with .partial() — it strips
// .refine() calls. Define as its own z.object with all fields optional.
// Shape parity + future PUT support; no route consumes it yet (UI-SPEC §5
// create-only — no PUT route is invented).
export const updateMcpCatalogEntrySchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    url: z.string().url("Invalid MCP connection URL").optional(),
    transportType: mcpTransportTypeEnum.optional(),
    description: z.string().optional(),
    category: z.string().optional(),
    version: z.string().optional(),
    author: z.string().optional(),
    verificationTier: verificationTierSchema.optional(),
    headers: z.record(z.string(), z.string()).optional(),
    authType: mcpCatalogAuthTypeEnum.optional(),
    oauthProvider: z.string().optional(),
    authHeaderName: authHeaderNameSchema.optional(),
    authValuePrefix: authValuePrefixSchema.optional(),
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    { message: "At least one field must be provided for update" }
  )
  .refine(
    (data) => data.authType !== "oauth" || (data.oauthProvider !== undefined && data.oauthProvider.length > 0),
    { message: "oauthProvider is required when authType is oauth" }
  )
  .refine(
    (data) =>
      !(data.authType !== undefined && data.authType !== "oauth") || data.oauthProvider === undefined,
    { message: "oauthProvider is only allowed when authType is oauth" }
  );

/**
 * @latentByDesign — 197-02 shipped this update schema deliberately (own
 * z.object, never .partial(), 15 tests) with NO PUT route yet: the marketplace
 * is create-only per UI-SPEC §5 (197-VERIFICATION "Latent only"). It becomes
 * the live gate when the catalog-update route lands.
 */
export type UpdateMcpCatalogEntryInput = z.infer<typeof updateMcpCatalogEntrySchema>;

// --- Toggle Schema (D-01) ---

export const toggleMcpConnectionSchema = z.object({
  enabled: z.boolean(),
});
type ToggleMcpConnectionInput = z.infer<typeof toggleMcpConnectionSchema>;

// --- Connection ID Param Schema (D-02) ---

export const mcpConnectionIdParamSchema = z.object({
  connectionId: z.string().uuid("Invalid connection ID"),
});
type McpConnectionIdParam = z.infer<typeof mcpConnectionIdParamSchema>;

// --- Catalog Entry ID Param Schema ---

export const mcpCatalogEntryIdParamSchema = z.object({
  entryId: z.string().uuid("Invalid catalog entry ID"),
});
type McpCatalogEntryIdParam = z.infer<typeof mcpCatalogEntryIdParamSchema>;

// --- Install Schema (MCP-03, per D-01, D-02) ---

export const installMcpServerSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  name: z.string().min(1).max(200).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  // quick 261117-stu: write-only credential for a static catalog entry. The
  // route requires it for authType "static" and encrypts it (never echoed).
  credential: z.string().min(1, "Credential must not be empty").max(4096, "Credential max 4096 chars").optional(),
});
type InstallMcpServerInput = z.infer<typeof installMcpServerSchema>;

// --- Uninstall Schema (MCP-05, per D-06) ---

export const uninstallMcpServerSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
});
type UninstallMcpServerInput = z.infer<typeof uninstallMcpServerSchema>;

// --- Marketplace Read Query Schema (quick 261117-s7p review) ---
// Both catalog reads (list and detail) resolve `isInstalled` for this
// workspace. The id arrives as a query string, so it is validated here and
// authorized in the route before any connection lookup.

export const mcpMarketplaceQuerySchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID").optional(),
});
type McpMarketplaceQuery = z.infer<typeof mcpMarketplaceQuerySchema>;

// --- MCP Headers Schema (D-12) ---
// Per D-12: hop-by-hop blocklist + name regex + size limits.
// Mitigates T-63-hopbyhop (header injection) and T-63-oversize (DoS).
// This schema is the trust boundary for MCP connection header config —
// Plan 02 wires it into mcpClient.ts read-side and mcp.ts write-side routes.

const HOP_BY_HOP_BLOCKLIST = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "upgrade",
]);

export const mcpHeadersSchema = z
  .record(z.string(), z.string())
  .refine((rec) => Object.keys(rec).length <= 20, { message: "Max 20 headers" })
  .refine((rec) => Object.keys(rec).every((k) => headerNameRegex.test(k)), {
    message: "Header names must match ^[A-Za-z0-9-]+$",
  })
  .refine((rec) => Object.values(rec).every((v) => v.length <= 4096), {
    message: "Header values max 4096 chars",
  })
  // quick 261117-stu (security review): reject CR/LF/NUL in every header value,
  // not just the injected credential — the merged record is built from both.
  .refine(
    (rec) => Object.values(rec).every((v) => !headerValueHasInjection(v)),
    { message: "Header values must not contain control characters" }
  )
  .refine(
    (rec) => !Object.keys(rec).some((k) => HOP_BY_HOP_BLOCKLIST.has(k.toLowerCase())),
    { message: "Hop-by-hop headers are blocked" }
  );

export type McpHeaders = z.infer<typeof mcpHeadersSchema>;
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 140 (EPA-01) — Enterprise Plugin Architecture contract.
 *
 * Structural TypeScript interfaces describing the plugin seam between the
 * server boot sequence and the optional `@simmetric-chat/enterprise` package.
 *
 * IMPORTANT: This file lives in `@simmetric-chat/shared`, which has a strict
 * zero-runtime-dep rule (only `zod`). It MUST NOT import `express` or
 * `@prisma/client` — both would violate the shared kernel boundary. Instead
 * we declare structural interfaces (`MinimalExpressApp`,
 * `MinimalPrismaClient`) that describe only the surface the plugin contract
 * needs. The enterprise package casts `ctx.app as unknown as Express` at its
 * own boundary (per 140-CONTEXT.md D-01 / 140-RESEARCH Pattern 3).
 *
 * Decisions locked in 140-CONTEXT.md:
 *  - D-01/D-02: PluginContext + EnterprisePlugin shape (EPA-01 surface)
 *  - D-03: apiVersion runtime check (`API_VERSION = 1 as const`)
 *  - D-07: register-throws → process.exit(1) (enforced in the loader, not here)
 *  - D-10/D-11 (Phase 144): auditLog is a typed `AuditLog` contract +
 *    `registerAuditLogWriter(fn)` hook (replaces the Phase 140 throwing stub)
 *  - overrideFeatureLimit is a stub until Phase 147
 *
 * Phase 186 (SAAS-05) — contract v2 (additive bump, D-01):
 *  - API_VERSION 1 → 2 (the SAAS gate; enterprise acceptance stays
 *    loader-side per D-03)
 *  - `SaaSPluginContext extends PluginContext` — additive interface, NOT
 *    optional props scattered into the base (D-01): 4 hook-registration
 *    methods + `issueTenantLicense`. The stub BODIES (throwing) live in
 *    the ctx BUILD (pluginLoaderCore.ts / D-02) — the interface is the
 *    contract only.
 *  - `BillingProvider` / `QuotaEnforcer` / `PlanResolver` /
 *    `TenantProvisioner`: minimal Part I hook interfaces (the
 *    `ConfigKeyValidator` call-signature pattern); Parte II widens
 *    additively.
 *  - `SaaSPlugin`: mirrors EnterprisePlugin with `apiVersion: 2`.
 *  - NO signing surface (D-04): no LICENSE_PRIVATE_KEY, no signing code —
 *    the real tenant-license implementation is Parte II plugin infra.
 */

import { z } from "zod";
import type { EntityType, LicenseInfo } from "../types";
import type { ConfigKey } from "./config.schema";
// quick 261026-27y (TB-05): the frontend-module contract reuses the existing
// permission and feature vocabularies as IN-PACKAGE runtime values. The
// shared zero-runtime-dep rule (only `zod`) is preserved — both modules are
// part of this package, no new dependency is introduced.
import { permissionNameSchema } from "../constants/permissions";
import { FEATURE_FLAGS } from "../constants/license";
// Phase 1 (web-studio spike) — only the types are needed; both are Node
// builtins, so the shared zero-runtime-dep rule (only `zod`) is preserved.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

/**
 * Phase 144 (EPA-04 — D-10): the input shape for an audit log write.
 * The community `logEvent()` shim builds this object from its positional
 * args and passes it to the enterprise writer via `registerAuditLogWriter`.
 *
 */
export interface AuditLogEvent {
  entityType: EntityType;
  entityId: string;
  action: string;
  userId: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Phase 144 (EPA-04 — D-10): the audit log contract the enterprise plugin
 * implements. Replaces the Phase 140 `auditLog(event: unknown): Promise<void>`
 * throwing stub. The enterprise `register(ctx)` provides an `AuditLog`
 * implementation that writes to `event_logs` via the `simmetric_audit_writer`
 * role (D-05). The community `logEvent()` shim does NOT call `ctx.auditLog`
 * directly — it delegates via the `registerAuditLogWriter` hook (D-11) so the
 * shim never imports the enterprise package.
 *
 */
export interface AuditLog {
  log(event: AuditLogEvent): Promise<void>;
}

/**
 * Phase 145 (EPA-05 — D-01): a config-key validator injected by the
 * enterprise plugin. The community `updateSettings()` loop calls every
 * registered validator for each config key, passing the resolved
 * `LicenseInfo`. Returns `{ allowed: false, reason }` to reject a key,
 * `{ allowed: true }` to allow it, or `null` to express no opinion (the
 * branding validator returns `null` for non-`BRANDING_*` keys). Same IoC
 * shape as `registerAuditLogWriter` (Phase 144 D-11).
 *
 */
export interface ConfigKeyValidator {
  (key: ConfigKey, licenseInfo: LicenseInfo): { allowed: boolean; reason?: string } | null;
}

/**
 * Plugin API version. Bumped only on breaking contract changes.
 * The loader checks the plugin's `apiVersion` at boot and fails loud
 * (process.exit(1)) on mismatch (D-03).
 *
 * Phase 186 (SAAS-05): per-loader acceptance (D-03). The constant is the
 * SAAS gate — `saasLoader` requires `[2]`; `enterpriseLoader` keeps its
 * HARDCODED `[1]` acceptance (EnterprisePlugin.apiVersion stays the
 * literal 1 — enterprise acceptance is loader-side, not const-side; a
 * loader comparing against this const post-bump would exit(1) every real
 * enterprise install, Pitfall 1).
 */
export const API_VERSION = 2 as const;

/**
 * Structural subset of `@prisma/client`'s `PrismaClient` that the plugin
 * contract needs. Avoids importing `@prisma/client` into the shared kernel
 * (zero-dep rule). The real prisma singleton (from
 * `packages/server/src/utils/prisma.ts`) is structurally assignable to this
 * interface — the index signature covers all generated model accessors.
 */
export interface MinimalPrismaClient {
  $connect(): Promise<void>;
  $disconnect(): Promise<void>;
  // `$executeRaw` / `$queryRaw` are typed loosely — plugins that need raw
  // SQL cast at their own boundary. The loose typing keeps shared free of
  // the Prisma generated client.
  $executeRaw: unknown;
  $queryRaw: unknown;
  /** Generated model accessors (e.g. `prisma.user.findMany`). */
  [model: string]: unknown;
}

/**
 * Structural subset of `express.Express` needed for `mountProtected` /
 * `mountPublic`. The enterprise package casts to the full `Express` type at
 * its boundary (`ctx.app as unknown as Express`).
 */
export interface MinimalExpressApp {
  use(path: string, router: unknown): void;
  use(router: unknown): void;
}

/**
 * Structural subset of the server's winston logger shape (info/warn/error/debug
 * with optional meta object). Mirrors `packages/server/src/utils/logger.ts`.
 */
export interface MinimalLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}

/**
 * A scheduler registered by the plugin. `start` is called immediately on
 * registration (at boot); `stop` is called during graceful shutdown (before
 * `prisma.$disconnect()`).
 */
export interface PluginScheduler {
  start(): void | Promise<void>;
  stop(): void | Promise<void>;
}

/**
 * Context handed to `EnterprisePlugin.register(ctx)` at boot. This is the
 * full EPA-01 surface (D-02). The plugin receives direct access to the
 * Express app, the Prisma singleton, the logger, env config, and the
 * resolved license info, plus mount/register callbacks.
 *
 * Stub fields (D-02):
 *  - `overrideFeatureLimit`: throws "not wired until Phase 147"
 *
 */
export interface PluginContext {
  /** Express app — mount routers via `mountProtected`/`mountPublic`. */
  app: MinimalExpressApp;
  /** Prisma singleton (never `new PrismaClient()`). */
  prisma: MinimalPrismaClient;
  /** Server winston logger. */
  logger: MinimalLogger;
  /** Parsed + validated env config (from `getEnv()`). */
  env: Record<string, unknown>;
  /** Resolved license info (Community or Enterprise). */
  licenseInfo: LicenseInfo;
  /**
   * CR-05 (quick 261120-x45): the LIVE feature-flag predicate.
   *
   * `licenseInfo` above is the licence snapshot captured when the ctx was
   * built, so it stays frozen for the life of the process. This predicate
   * asks the licence service on EVERY call, so runtime licence degradation
   * (expiry) and rotation (a re-issued or DB-overridden licence) are visible
   * without a restart — the same predicate the core's own feature gate uses.
   *
   * OPTIONAL because a pre-seam core omits it. Consumers MUST feature-detect
   * it (`typeof ctx.isFeatureEnabled === "function"`) and fall back to the
   * `licenseInfo` snapshot when it is absent, so a plugin keeps working
   * against an older core.
   *
   * The parameter is `string`, not the core's `FeatureFlag` union, so this
   * contract does not depend on the core's flag catalogue; the core casts
   * once at its single forwarding site.
   */
  isFeatureEnabled?: (flag: string) => boolean;
  /**
   * Mount a router at the protected enterprise path prefix. Default:
   * `/api/enterprise` (backward-compatible with the Phase 142 health route).
   * With a path arg: mounts at that exact prefix (e.g. `/api/sso` for admin
   * SSO config routes). Phase 142 D-07 amendment: the loader applies the
   * community `authMiddleware` (Bearer JWT verify + jti revocation) BEFORE
   * the plugin's router — the core owns auth, the plugin owns the route
   * handler. Hitting any enterprise route without a valid `Authorization`
   * header returns 401 (SC-4). The plugin does NOT need to apply its own
   * auth middleware.
   *
   * Phase 143 (Finding 1) amendment: the path-arg overload exists because
   * SSO routes must preserve their original paths (`/api/sso/*`, `/api/auth/*`,
   * `/scim/v2/*`). The Phase 142 hardcoded single prefix would mount SAML at
   * `/api/enterprise/saml/login` — WRONG, breaking every customer's IdP
   * callback URL config. The no-arg overload stays default `/api/enterprise`
   * (backward-compatible with the Phase 142 health route).
   */
  mountProtected(router: unknown): void;
  mountProtected(path: string, router: unknown): void;
  /**
   * Phase 247 (D-13): extension seam reserved for third-party plugins that
   * want to add a chat platform. It has NO in-tree consumer: the four
   * community adapters (Telegram, Discord, Slack, WhatsApp) are registered by
   * the explicit `initConnectors()` boot call in
   * `packages/server/src/services/connectors/`, not through this member.
   * A plugin registering here lands in the same Map-backed registry, which
   * stays fail-closed — every unregistered platform keeps the community
   * "Platform not implemented" arms.
   */
  registerChatConnectorAdapter(platform: string, adapter: unknown): void;
  /**
   * Phase 247 (D-13): inbound-event feed for third-party plugins whose
   * transport cannot be a webhook or a poll (a WS/push-only platform). It has
   * no in-tree consumer today — the community Discord gateway pushes through
   * the community messageRouter directly. A plugin delivering here gets the
   * SAME contract as the community `handleIncomingMessage`: session
   * resolution, dedup, rate limiting and chat orchestration stay on the AGPL
   * side (they import the agent orchestrator + filter chain).
   */
  handleChatConnectorInbound(connector: unknown, message: unknown): Promise<void>;
  /**
   * Mount a router at the public path prefix. Default: `/api/enterprise`
   * (standardized in Phase 143 — the Phase 142 `mountPublic` hardcoded
   * `/api/sso`, which was the Finding 1 bug). With a path arg: mounts at
   * that exact prefix (e.g. `/api/auth` for SAML/OIDC callback routes,
   * `/scim/v2` for SCIM routes with their own Bearer auth). Used for
   * unauthenticated SSO callback endpoints + SCIM (which applies its own
   * `scimAuth` Bearer token middleware internally).
   */
  mountPublic(router: unknown): void;
  mountPublic(path: string, router: unknown): void;
  /**
   * Issue a JWT for a user (core-owned auth capability delegated to the
   * plugin). Phase 143 amendment: the enterprise package can only import
   * `@simmetric-chat/shared` — it cannot import the community `authService`.
   * The SSO callback routes (SAML/OIDC) need to issue a JWT after a
   * successful IdP callback, so the core-owned `generateToken` is delegated
   * via `ctx`. Cites D-02 (published PluginContext contract) + the
   * cross-package import resolution (RESEARCH Open Question 3).
   */
  generateToken(userId: string): string;
  /**
   * Phase 213 (D-05): resolve the caller's visibility scope — core-owned
   * visibility resolver delegated to the plugin. The enterprise package
   * can only import `@simmetric-chat/shared`; it cannot import community
   * services, so the loader owns the seam (same generateToken/
   * registerAuditLogWriter IoC idiom). `visibleUserIds: null` = terminal
   * admin (consumer queries run unfiltered — whole org); otherwise the
   * array is self + sponsored sub-user IDs (depth-1) and feeds Prisma
   * `in:` directly. Resolved PER REQUEST (no caching — the revocation
   * contract: a sponsorship deleted mid-session applies next request).
   */
  getVisibilityScope(
    actorId: string,
    user: unknown,
  ): Promise<{ visibleUserIds: string[] | null }>;
  /**
   * Decrypt an AES-256-GCM ciphertext (core-owned crypto delegated to the
   * plugin). The enterprise SSO routes/services need to decrypt
   * `SsoConfig.clientSecretEncrypted` before sending it to the IdP. The
   * community `encryptionService` stays in the community repo (widely
   * used); the enterprise package accesses it via `ctx.decrypt`.
   */
  decrypt(ciphertext: string): string;
  /**
   * Encrypt a plaintext to AES-256-GCM ciphertext (core-owned crypto
   * delegated to the plugin). The enterprise `saveSsoConfig` encrypts the
   * client secret before storage via `ctx.encrypt` — same crypto as the
   * community (AES-256-GCM, T-113-01-01).
   */
  encrypt(plaintext: string): string;
  /**
   * Register a named scheduler. `start()` is called immediately; `stop()` is
   * called during graceful shutdown.
   */
  registerScheduler(name: string, scheduler: PluginScheduler): void;
  /**
   * Register a teardown callback invoked during graceful shutdown (before
   * `prisma.$disconnect()`).
   */
  onShutdown(fn: () => void | Promise<void>): void;
  /**
   * Phase 144 (EPA-04 — D-11): register the enterprise audit log writer into
   * the community `logEvent()` shim. The enterprise `register(ctx)` calls
   * `ctx.registerAuditLogWriter(writer)` at boot; the loader forwards the
   * call to `setAuditLogDelegate(fn)` in `eventLogService.ts`. The community
   * shim then delegates every `logEvent()` audit write to this function. This
   * is the inversion-of-control seam: the shim holds a module-level delegate
   * set by this hook — it never imports the enterprise package (same pattern
   * as `mountProtected`: core owns the shim/mount point, plugin provides the
   * writer/router).
   */
  registerAuditLogWriter(fn: (event: AuditLogEvent) => Promise<void>): void;
  /**
   * Phase 145 (EPA-05 — D-01): register a config-key validator into the
   * community `updateSettings()` loop. The enterprise `register(ctx)` calls
   * this at boot to inject the branding validator. The loader forwards the
   * call to the community `registerConfigKeyValidator(fn)` setter in
   * `systemConfigService.ts` (module-level `configKeyValidators[]` array).
   * Same IoC pattern as `registerAuditLogWriter` (Phase 144 D-11).
   */
  registerConfigKeyValidator(fn: ConfigKeyValidator): void;
  /**
   * quick 261026-l47 (TB-02) — OPTIONAL, ADDITIVE: register the billed-cost
   * stamper that decorates every usage ledger row (`billedCost`) and the run
   * result's `cost.billedCost`.
   *
   * Single-slot overwrite IoC — the same shape as `registerBillingProvider` /
   * `registerQuotaEnforcer` / `registerTenantProvisioner` (plain assignment,
   * no duplicate-registration throw). The core consumes the slot from the run
   * finalizers and from the quota-settle write sites.
   *
   * When nothing is registered the core stamps NOTHING: `billedCost` is absent
   * from the ledger row and from the run result. Billed-cost stamping is
   * plugin-provided as of TB-03 part 3, so a LICENSED deployment without the
   * plugin records no billed amount (Community is unaffected — its flag is
   * off). A plugin that never calls this member still type-checks and loads
   * (the seam is optional at introduction, so `API_VERSION` and every per-loader
   * `acceptedApiVersions` list stay put).
   */
  registerBilledCostStamper?(fn: BilledCostStamper): void;
  /**
   * Phase 10 (D-135.a) — OPTIONAL, ADDITIVE: `true` when the core knows how to
   * sign the per-call actor claim (`X-WS-Actor`) for MCP calls whose connection
   * carries `source === "plugin"`. Absent/undefined on an earlier core, which
   * is how the Web Studio plugin detects the missing capability and answers
   * `ws_agent_unavailable` instead of degrading to a weaker authorization.
   *
   * Value is derived by the loader from `Boolean(getEnv().WEBSTUDIO_AGENT_CLAIM_SECRET)`;
   * no `API_VERSION` bump, no `acceptedApiVersions` change, no migration.
   * Presence of the member is additive: a plugin that never reads it compiles
   * and loads exactly as before.
   */
  agentActorSeam?: boolean;
  /**
   * Phase 144 (EPA-04 — D-10): the typed audit log contract. Replaces the
   * Phase 140 throwing stub (`auditLog(event: unknown): Promise<void>`). The
   * enterprise `register(ctx)` sets this field with its `AuditLog`
   * implementation; the community loader initializes it as a placeholder
   * (`undefined as unknown as AuditLog`). Used by enterprise-internal routes
   * (the `eventLogs.ts` reader) — NOT by the community `logEvent()` shim,
   * which delegates via `registerAuditLogWriter` (D-11).
   */
  auditLog: AuditLog;
  /**
   * Phase 147 (EPA-07 — D-01): real resolver — replaces the Phase 140
   * throwing stub. Called by the enterprise plugin at `register(ctx)` boot
   * to raise a numeric limit (e.g. `max_workspaces` to `Infinity`).
   * Forwards to `licenseService.setLimitOverride` via an alias import in
   * `enterpriseLoader.ts` (Phase 145 Pitfall 1 pattern).
   *
   * Reactive revocation: `clearLimitOverrides()` runs at the START of
   * `initLicense()` (D-02 — Pitfall 3) and in `getLicenseInfo()`'s
   * runtime-expiry branch (SC-1), so a Community JWT loaded after an
   * Enterprise one cannot inherit `Infinity` overrides.
   *
   * Signature byte-identical to Phase 140 D-02 — no shared version bump
   * (D-11). Only the implementation changed (from a throwing stub to a
   * real resolver); the `PluginContext` type is unchanged.
   */
  overrideFeatureLimit(flag: string, value: number): void;
  /**
   * Phase 193 (LDAP-03 — RESEARCH Pitfall 4 option b): core-owned
   * auth-cache eviction delegated to the plugin. The enterprise package
   * can only import `@simmetric-chat/shared` — it cannot import the
   * community `authService` where `invalidateAuthCache` lives, yet the
   * LDAP role-sync revocations must not stay effective up to the 24h
   * Redis TTL (authMiddleware serves `auth:user:{userId}` with
   * TTL = SESSION_EXPIRY). The loader delegates to
   * `authService.invalidateAuthCache` (a lazy require in
   * `pluginLoaderCore.ts`, same class as `generateToken`). Fire-and-forget
   * semantics: non-blocking, failure logged but never thrown.
   */
  invalidateAuthCache(userId: string): Promise<void>;
  /**
   * Phase 193 (LDAP-03 — RESEARCH Open Question 1 option b): delegates to
   * the community `createPersonalWorkspace` (Phase 189 substrate). The
   * personal-workspace invariants (P2002 tombstone class
   * `PersonalWorkspaceConflictError`, hasOnboarded flip, cache
   * invalidation on both arms) must not drift by replication — the
   * enterprise JIT arm consumes them via this seam. The delegate
   * forwards the three args verbatim; a `PersonalWorkspaceConflictError`
   * propagates to the enterprise caller as a thrown Error (the JIT arm
   * catches and maps it to the uniform failure arm).
   */
  provisionPersonalWorkspace(
    userId: string,
    workspaceName: string,
    organizationId: string,
  ): Promise<unknown>;
  /**
   * quick 261026-27y (TB-05) — OPTIONAL, ADDITIVE: declare one UI unit for
   * this plugin. The entry is recorded in the OWNING loader's registry and the
   * returned disposer removes exactly that entry (same IoC shape as
   * `onShutdown` / `registerUpgradeHandler`). A plugin that never calls this
   * member still type-checks — the seam is optional at introduction, so no
   * `apiVersion` acceptance list moves.
   *
   * The manifest the browser receives is built and filtered SERVER-SIDE
   * (`permission` / `feature` are inputs to that decision, never a client
   * trust boundary). Duplicate `id` within one plugin replaces the previous
   * entry; across plugins the first registration wins with a warn.
   */
  registerFrontendModule?(entry: FrontendModuleEntry): () => void;
  /**
   * quick 261026-27y (TB-05) — OPTIONAL, ADDITIVE: serve a plugin's built
   * assets from the core. `pathPrefix` MUST match
   * `/api/plugin-assets/<plugin-namespace>` (the plugin's own namespace, no
   * traversal, no double slash); `dir` must be an existing directory. The
   * core installs an authenticated, same-origin route only when at least one
   * prefix is registered — a community build mounts nothing.
   */
  mountPluginAssets?(pathPrefix: string, dir: string): void;
}

/**
 * quick 261026-27y (TB-05) — the plugin UI delivery seam vocabulary.
 *
 * The names and semantics come from the approved design
 * (`.planning/quick/261026-1yv-…/TB-05-PLUGIN-UI-DELIVERY.md` §5). Everything
 * below is ADDITIVE: `apiVersion` acceptance lists and `API_VERSION` do not
 * move, so a plugin implementing none of this keeps compiling and loading.
 *
 * quick 261026-shg — `admin.nav` is additive in the same posture, and NAV-ONLY:
 * a manifest entry on it is a menu link the core mounts (label + icon +
 * `routePath`), never a chunk the client imports for navigation.
 */
export const FRONTEND_SLOTS = [
  "settings.section",
  "settings.subsection",
  "app.route",
  "chat.toolbar",
  // quick 261026-q86 — the two slots the SaaS panels need. Additive: both are
  // new members of an `as const` array, so no existing entry becomes invalid
  // and no loader's `acceptedApiVersions` moves.
  "widget.form.section",
  "chat.message.below",
  // quick 261026-shg (TB-11 follow-up) — a plugin-owned MENU voice. Additive:
  // appended last so the six pre-existing members keep their positions, and
  // `API_VERSION` / every loader's `acceptedApiVersions` stay untouched. The
  // core never learns WHY the entry exists (no SSO string, no SSO code): the
  // manifest entry is a same-origin link the nav model mounts, and the client
  // never imports its chunk for navigation.
  "admin.nav",
] as const;

export type FrontendSlot = (typeof FRONTEND_SLOTS)[number];

export const frontendSlotSchema = z.enum(FRONTEND_SLOTS);

/**
 * quick 261026-q86 — per-slot props surface handed to a plugin UI unit.
 *
 * This map IS the contract: `PluginFrontendEntry` renders `<Entry
 * {...props} />` with exactly the shape named here for the entry's slot. A
 * slot that carries data must name its shape; a slot that carries none maps
 * to `Record<string, never>`, which is what every pre-existing slot does — so
 * the four original entries keep compiling unchanged.
 *
 * The shapes are structural and live in THIS package on purpose: a plugin may
 * only import `@simmetric-chat/shared`, so it can never name a core type
 * (`ChatCostData`, the widget form state) directly. Keep them minimal — only
 * what a unit cannot fetch or derive on its own.
 */
export interface FrontendSlotProps {
  "settings.section": Record<string, never>;
  "settings.subsection": Record<string, never>;
  "app.route": Record<string, never>;
  "chat.toolbar": Record<string, never>;
  "widget.form.section": FrontendWidgetFormSectionProps;
  "chat.message.below": FrontendChatMessageProps;
  /**
   * quick 261026-shg — the nav slot carries NO props: `PluginFrontendEntry`
   * never mounts an `admin.nav` chunk (the entry is a link rendered by the
   * core nav model), so there is nothing to hand it.
   */
  "admin.nav": Record<string, never>;
}

/**
 * Props for a unit rendered inside the widget form.
 *
 * `widgetId` is `""` for a widget that has not been persisted yet — the same
 * arm the core panel guards with `enabled`, kept explicit so a unit cannot
 * fetch against an empty identity by accident.
 */
export interface FrontendWidgetFormSectionProps {
  widgetId: string;
  /** False while the widget is unsaved / the form is not editable. */
  enabled?: boolean;
}

/**
 * Props for a unit rendered once per assistant message.
 *
 * `cost` is the SERVER-stamped metadata (`ChatMessage.metadata.cost`), never a
 * client recomputation. `billedCost` is carried beside `totalCost` because
 * the display rule is "show the amount charged to the user": when the SaaS
 * markup froze a different amount, the billed value wins and omitting it from
 * this contract would silently display the list price instead.
 *
 * `null` — or a `totalCost`/`currency` that is null — means pricing is N/A and
 * the unit must render NOTHING (never a "free" label).
 */
export interface FrontendChatMessageProps {
  cost: FrontendChatCost | null;
}

/** Structural slice of the core `ChatCostData` a plugin may see. */
export interface FrontendChatCost {
  totalCost: number | null;
  /** Freeze-at-sale charged amount; absent when no markup was applied. */
  billedCost?: number | null;
  currency: string | null;
}

/**
 * One UI unit declared by a plugin.
 *
 * `moduleUrl` is same-origin by construction: the core rejects an entry whose
 * URL is not under a registered asset mount, so no external origin can reach
 * the browser through the manifest. `permission` / `feature` are SERVER-SIDE
 * filter inputs — the manifest is a render hint, never the gate.
 */
export const frontendModuleEntrySchema = z
  .object({
    /** Stable, plugin-scoped identity. */
    id: z.string().min(1),
    /** Owning package id (e.g. a sibling plugin's package name). */
    pluginId: z.string().min(1),
    slot: frontendSlotSchema,
    /** Existing core section id the entry should sit after, when any. */
    slotParent: z.string().min(1).optional(),
    /** Same-origin URL of the built ESM chunk. */
    moduleUrl: z.string().min(1),
    /** Core-known i18n key — wins over `labels` when it exists. */
    labelKey: z.string().min(1).optional(),
    /** Per-locale fallback map supplied by the plugin (never merged). */
    labels: z.record(z.string(), z.string()).optional(),
    /** Core-known icon id, never raw SVG. */
    icon: z.string().min(1).optional(),
    /** Required for the route-bearing slots ("app.route", "admin.nav") and must be root-relative. */
    routePath: z.string().optional(),
    /** Server-side filter input, not a gate. */
    permission: permissionNameSchema.optional(),
    /** Server-side filter input, not a gate. */
    feature: z.enum(FEATURE_FLAGS).optional(),
    /** Ascending within a slot; ties break on `id`. */
    order: z.number().optional(),
    /**
     * Breadcrumb parent render hint for a plugin page (D-06). Optional so
     * `seamVersion` stays 1: old consumers ignore it. The host links to it
     * only when the parent entry survives the server-filtered manifest.
     */
    breadcrumbParent: z
      .object({
        routePath: z.string().min(1).startsWith("/"),
        labelKey: z.string().min(1).optional(),
        labels: z.record(z.string(), z.string()).optional(),
      })
      .optional(),
  })
  .superRefine((entry, ctx) => {
    // quick 261026-shg — TWO slots carry a route: `app.route` mounts a page,
    // `admin.nav` is a nav-only link to one. Both need a root-relative path
    // (react-router consumes it as a path, never an origin), so the rule is
    // ONE shared condition and the message names the actual slot.
    const requiresRoutePath = entry.slot === "app.route" || entry.slot === "admin.nav";
    if (requiresRoutePath && !(entry.routePath && entry.routePath.startsWith("/"))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `slot "${entry.slot}" requires a root-relative routePath`,
        path: ["routePath"],
      });
    }
  });

export type FrontendModuleEntry = z.infer<typeof frontendModuleEntrySchema>;

/**
 * The optional `frontend` block attached to the existing modules response.
 * `seamVersion` is a literal: a future incompatible change bumps it and the
 * client ignores the whole block instead of guessing.
 */
export const pluginFrontendManifestSchema = z.object({
  seamVersion: z.literal(1),
  /** Same-origin prefix, never an origin. */
  assetsBase: z.string().min(1),
  modules: z.array(frontendModuleEntrySchema),
});

export type PluginFrontendManifest = z.infer<typeof pluginFrontendManifestSchema>;

/**
 * Lenient client-side read of the optional manifest block.
 *
 * Failure degrades to absence, never to a crash:
 *  - a non-object, or any `seamVersion` other than 1 → the WHOLE block is
 *    ignored (`undefined`);
 *  - an entry with an unknown slot / bad shape is dropped individually while
 *    its valid siblings survive;
 *  - an entry whose `moduleUrl` is not root-relative is dropped (the server
 *    already rejects it — this is the client-side belt and braces).
 *
 * An empty `modules` array is returned as-is; callers treat it as "no merge".
 */
export function parsePluginFrontendManifest(raw: unknown): PluginFrontendManifest | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const block = raw as Record<string, unknown>;
  if (block["seamVersion"] !== 1) return undefined;

  const assetsBase = typeof block["assetsBase"] === "string" ? block["assetsBase"] : "";
  const candidates = Array.isArray(block["modules"]) ? block["modules"] : [];
  const modules: FrontendModuleEntry[] = [];
  for (const candidate of candidates) {
    const parsed = frontendModuleEntrySchema.safeParse(candidate);
    if (!parsed.success) continue;
    if (!parsed.data.moduleUrl.startsWith("/")) continue;
    modules.push(parsed.data);
  }

  return { seamVersion: 1, assetsBase, modules };
}

/**
 * Phase 1 (web-studio risk spike) — CORE-01 draft seam.
 *
 * A WebSocket upgrade never enters Express: no middleware runs, so no
 * auth/tenant/rate-limit layer can sit in front of a plugin handler. The
 * handler is therefore the ONLY enforcement point for an upgrade.
 *
 * NOTE: this is a deliberately superset draft. The `signature-decision.md`
 * checkpoint chooses between the `match` form below and a prefix-only form;
 * the contract that lands in the Phase 2 patch is the decided one, not this
 * draft.
 */
export type UpgradeHandler = (
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => boolean | void;

/**
 * `UpgradeMatch` selects which upgrade requests a registered handler owns.
 *
 *  - A `string` is a boundary-aware **pathname prefix**: `/webstudio/preview/`
 *    matches `/webstudio/preview/` and `/webstudio/preview/abc/...`, but NOT
 *    `/webstudio/previewx`. Matching is done against the parsed pathname, never
 *    against the raw `req.url` (which still carries the query string, token
 *    included).
 *  - A function is a predicate over the whole `IncomingMessage`; it exists so
 *    the primary preview design (`preview-<id>.<host>`) can route by
 *    `req.headers.host`, which a path prefix cannot express.
 *
 * Routing semantics: the first registered route that matches wins; there is no
 * second pass. An explicit `false` return from a handler declines the request
 * so the dispatcher moves on to the next route.
 */
export type UpgradeMatch = string | ((req: IncomingMessage) => boolean);

/**
 * Phase 190 (SKIL-01..05) / Phase 18 (D-277) — the plugin builtin-skill seam.
 *
 * A plugin contributes a builtin agent skill through `ctx.registerSkill`
 * (spec §3.13.4). Shared cannot import the server's `AgentSkillDefinition`
 * (the zero-runtime-dep rule: structural types only), so these interfaces are
 * the structural surface the core adapter casts at its own boundary.
 *
 * `PluginSkillParams` is deliberately OPEN (index signature): the core has
 * grown optional params over time (`archiveId`, `locale`, `attachedArchiveIds`,
 * `runId`, `chatId`, `signal`) and a plugin must keep compiling against a
 * shared release that predates the next one.
 */
export interface PluginSkillParams {
  workspaceId: string;
  userId: string;
  query?: string;
  content?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The minimal result shape a plugin skill returns; mirrors `SkillResult`. */
export interface PluginSkillResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

/** A plugin-contributed builtin skill (D-277, spec §3.13.4). */
export interface PluginSkillDefinition {
  name: string;
  displayName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  type: "builtin";
  execute: (params: PluginSkillParams) => Promise<PluginSkillResult>;
}

/**
 * Phase 1 (web-studio risk spike) — CORE-01 draft context.
 *
 * Registers an upgrade handler for `match`; the return value is the disposer
 * that unregisters it (same IoC shape as `onShutdown`). The handler validates
 * the preview HMAC token and the `Origin` itself — the dispatcher never
 * authenticates, because Express middleware does not run on upgrades.
 */
export interface WebStudioPluginContext extends PluginContext {
  registerUpgradeHandler(match: UpgradeMatch, handler: UpgradeHandler): () => void;
  /**
   * D-277 (Phase 18) — the vehicle for a plugin's builtin agent skill. The
   * name MUST start with `webstudio-`: the prefix is reserved so a custom
   * skill can never shadow a plugin builtin, and the ctx guard rejects any
   * other name BEFORE it reaches the registry.
   */
  registerSkill(skill: PluginSkillDefinition): void;
}

/**
 * The contract an enterprise plugin package (`@simmetric-chat/enterprise`)
 * must export as its default export. `apiVersion` is a literal `1` — the
 * loader rejects any other value at boot (D-03).
 */
export interface EnterprisePlugin {
  /** Must equal `API_VERSION` (1). Literal type — not `number`. */
  apiVersion: 1;
  /** Optional human-readable plugin name (e.g. "@simmetric-chat/enterprise"). */
  name?: string;
  /** Optional plugin version string (e.g. "1.0.0"). */
  version?: string;
  /**
   * Register the plugin against the provided context. May be async (SSO
   * init / backup bootstrap in future phases). If this throws, the loader
   * calls `process.exit(1)` (D-07 fail-loud).
   */
  register(ctx: PluginContext): void | Promise<void>;
}

/**
 * Phase 186 (SAAS-05) — minimal Part I hook interfaces.
 *
 * Each follows the `ConfigKeyValidator` call-signature pattern (:60-72):
 * a minimal Part I shape, widened ADDITIVELY by the Parte II SaaS plugin
 * fork (CONTEXT.md Discretion). They are structural type contracts only —
 * no runtime behavior in shared.
 */

/**
/**
 * Phase 237 (CQ-01/CQ-02) — the billing-provider seam, widened ADDITIVELY.
 *
 * Part I shipped this as an empty marker; the private sibling widened it
 * locally (`BillingProviderV1`) and the core now reads the same single slot
 * on every enforcement call. Every enforcement member is OPTIONAL so an
 * already-distributed provider that predates this phase keeps loading: a
 * missing member degrades to the Community no-op for that member, with ONE
 * latched warning (never one per call). `API_VERSION` and
 * `acceptedApiVersions` are unchanged.
 *
 * Everything here is structural and Prisma-free (the shared zero-runtime-dep
 * rule): integer cents, `"cost" | "tokens"` literal discriminators and ISO
 * date strings — never `@prisma/client`, `Date`, or a core service type.
 */

/** Raw settings the core resolves and hands to the provider (D-14/A1). */
export interface CostResolutionInput {
  /** Raw QUOTA_COST_TIERS JSON string ("" = no catalog). */
  tiersRaw: string;
  /** Raw QUOTA_COST_EUR_DEFAULT decimal string ("" / "0" = unset). */
  presetRaw: string;
}

/**
 * Phase 237 plan 10 (WR-02) — the principal needed to resolve the per-user
 * override → tier → preset → unlimited chain. Strictly additive: it extends
 * the raw-settings input, so an implementation that accepts the narrower
 * `CostResolutionInput` stays assignable (method parameter bivariance) and no
 * runtime value, schema, `z.infer` or contract version bump is introduced.
 *
 * A provider written against the published contract must see `userId`: the
 * core reads `costQuotaUnlimited`, `costQuotaLimitCents` and `costQuotaTier`
 * from that user row, and the provider never receives a Prisma client from
 * this seam.
 */
export interface CostQuotaResolutionInput extends CostResolutionInput {
  /** The principal whose override/tier/preset chain is being resolved. */
  userId: string;
}

/** The resolved cost limit — `null` means unlimited. */
export interface CostLimitResolution {
  limitCents: number | null;
  source: "override" | "tier" | "preset" | "unlimited" | "unset";
}

/**
 * A breach crosses the seam as a structural verdict (D-13) — the provider
 * never throws a core error type, and the core facade maps `allowed: false`
 * onto its own `QuotaError`.
 */
export interface CostQuotaBreach {
  kind: "cost" | "tokens";
  limitCents?: number;
  usedCents?: number;
  limitTokens?: number;
  usedTokens?: number;
  message?: string;
}

/** Cost-wall reserve verdict (`holdId: ""` = unlimited, nothing held). */
export type CostReserveVerdict =
  | { allowed: true; holdId: string; estimateCents: number }
  | { allowed: false; breach: CostQuotaBreach };

/** Dual-wall reserve verdict — both holds are reserved in ONE transaction. */
export type UsageReserveVerdict =
  | { allowed: true; costHoldId: string; tokenHoldId: string; estimateCents: number }
  | { allowed: false; breach: CostQuotaBreach };

/**
 * Everything the provider needs to resolve BOTH walls without re-reading the
 * core: raw settings (A1) and the core-resolved token wall (D-04).
 */
export interface UsageReserveInput extends CostResolutionInput {
  estimateCents: number;
  estimateTokens: number;
  /** Core-resolved token limit; `null` = unlimited. */
  tokenLimit: number | null;
  /**
   * Phase 37 (MONEY-07): optional opaque dispatch identity minted by the core
   * at the dispatch gate. Persisted on every hold of this reserve. Absent →
   * legacy/non-document caller, the column stays null.
   */
  dispatchId?: string;
}

/** Settle inputs the core owns: the kind discriminator and SC-4 fallback. */
export interface SettleHoldOptions {
  /** Which hold is being settled; the persisted hold kind is authoritative. */
  holdKind: "cost" | "tokens";
  /** Token-kind fallback pricing inputs (core computes the cents below). */
  tokensFallback?: { promptTokens: number; completionTokens: number; model: string };
  /** Core-computed SC-4 fallback (integer cents) for a cost hold with no actual. */
  fallbackCents?: number;
}

/** Core-supplied ledger truth for the plugin-owned balance write (D-01/A6). */
export interface CostBalanceInput extends CostResolutionInput {
  userId: string;
  /** Core ledger read — the provider must never re-read it. */
  usedCents: number;
  /** Core ledger/hold read. */
  holdsCents: number;
}

export interface CostBalanceResult {
  limitCents: number | null;
  spentCents: number;
  holdsCents: number;
}

/** Core-supplied usage snapshot for a reset (D-01/A6). */
export interface CostResetInput extends CostResolutionInput {
  userId: string;
  usedCents: number;
  holdsCents: number;
  atIso: string;
  inserted: boolean;
}

export interface CostResetResult {
  inserted: boolean;
  /** ISO timestamp of the new reset anchor. */
  at: string;
}

export interface PendingDocumentHold {
  id: string;
  tokenHoldId: string;
  userId: string;
}

/**
 * Phase 237 (D-05/D-06/D-14) — the ten cost-enforcement operations the core
 * reads through `getBillingProvider()` on EVERY call (never hoisted at module
 * load, so a late registration or a `null` reset takes effect immediately).
 * All optional: an older provider still loads and degrades per member.
 */
export interface BillingProvider {
  /**
   * Tier catalog as `{ tierName: limitCents }` (integer cents). The raw
   * settings ride in as an OPTIONAL input (Phase 237 plan 06 reconciliation):
   * the provider must parse the core-resolved `QUOTA_COST_TIERS` string, never
   * query the settings store itself. A zero-argument implementation stays
   * assignable, so the additive widening is backwards-compatible.
   */
  getCostTierCatalog?(input?: CostResolutionInput): Promise<Record<string, number>>;
  resolveCostQuota?(input: CostQuotaResolutionInput): Promise<CostLimitResolution>;
  reserveUsageHold?(userId: string, input: UsageReserveInput): Promise<UsageReserveVerdict>;
  /**
   * Single-wall cost reserve. The OPTIONAL raw settings ride in (Phase 237
   * plan 06 reconciliation) for the same reason as `getCostTierCatalog`: the
   * provider resolves the tier/preset arms without reading the settings store
   * itself. A two-argument implementation/caller remains compatible.
   *
   * `ttlMs` is the additive, optional per-call
   * hold TTL. The image caller passes a TTL that outlives its queue sweep;
   * the provider honours it instead of its fixed default. Still an optional
   * third-argument field, so a two-argument implementation remains
   * compatible and `API_VERSION` does not move.
   *
   * `dispatchId` (Phase 37, MONEY-07) is likewise an additive optional field:
   * the core-minted opaque dispatch identity persisted on the created hold.
   * Absent → the column stays null (legacy path).
   */
  reserveCostQuota?(
    userId: string,
    estimateCents: number,
    input?: CostResolutionInput & { ttlMs?: number; dispatchId?: string },
  ): Promise<CostReserveVerdict>;
  settleCostHold?(holdId: string, actualCents: number | null, opts?: SettleHoldOptions): Promise<void>;
  resetCostQuota?(input: CostResetInput): Promise<CostResetResult>;
  voidExpiredHolds?(cutoffIso?: string): Promise<number>;
  buildCostBalance?(input: CostBalanceInput): Promise<CostBalanceResult>;
  attachHoldToDocument?(holdId: string, documentId: string, dispatchId?: string): Promise<void>;
  findPendingHoldByDocumentId?(documentId: string, dispatchId?: string): Promise<PendingDocumentHold | null>;
}

/**
 * quick 261026-l47 (TB-02) — the billing-stamp IoC call contract.
 *
 * A stamper decorates a run's frozen cost with the client-billed amount. The
 * signature is deliberately STRUCTURAL: `cost` is anything exposing
 * `toString()` (what `Prisma.Decimal` satisfies) and the answer carries the
 * stamped amount on the same structural shape. Shared must not import
 * `@prisma/client` (the zero-runtime-dep rule — zod only), so a private
 * implementation types its own stamper against its own Decimal and narrows
 * inside; the core's registry bridges the two surfaces at its call boundary
 * (same generated client at runtime).
 *
 * May be sync or async; the core awaits the answer. A throw is contained by
 * the core resolver, which degrades to no stamp (the answer is discarded and
 * `billedCost` stays absent) and warns once.
 */
export interface BilledCostStamper {
  (cost: { toString(): string } | null):
    | Promise<{ billedCost?: { toString(): string } | null }>
    | { billedCost?: { toString(): string } | null };
}

/**
 * Phase 11 (TEAM-06 — D-02/D-03) — the active-organization resolver seam.
 *
 * A CALLABLE contract (deliberately NOT the empty-marker shape used by
 * `TenantProvisioner` / `PlanResolver`): the core calls it from
 * `resolveOrgFor`. The input carries ONLY the server-side `userId` — never
 * the request, headers, body or query. A non-null answer is the user's chosen
 * organization; `null` means "no opinion" and the core falls through to its
 * first-live-membership arm. May be sync or async; the core awaits the answer.
 *
 * The plugin-side implementation MUST never throw (D-03). The core also
 * wraps the call defensively — one warn, then fall through — so even a
 * throwing resolver cannot 404 an authenticated request.
 */
export interface TenantResolver {
  (input: { userId: string }): Promise<string | null> | string | null;
}

/**
 * Phase 13 GDPR (D-12/D-28) — the tenant-data purge step vocabulary.
 *
 * The CORE owns every step: its own FK-ordered rows, the storage provider,
 * the collector vectors, the auth cache and the identity rows. The plugin
 * never implements them (it cannot import community services).
 */
export type PurgeStepId =
  | "core.rows"
  | "core.storage"
  | "core.vectors"
  | "core.authCache"
  | "core.identity";

/**
 * Phase 13 GDPR (D-12) — one step's honest outcome.
 *
 * `counts` carries NUMBERS only, never ids, keys or PII: `core.rows` keys its
 * counts by PHYSICAL table name (the plugin folds them through its data map
 * for the per-class report). `errorCode` is a fixed code, never an upstream
 * message.
 */
export interface PurgeStepResult {
  step: PurgeStepId;
  status: "ok" | "failed" | "skipped";
  counts?: Record<string, number>;
  errorCode?: string;
}

/**
 * Phase 13 GDPR (D-09) — the durable pre-delete capture the plugin persists
 * on its erase request row.
 *
 * The core deletes its rows before the external steps run, so a retry after a
 * crash would otherwise re-read deleted rows and report `ok` having purged
 * nothing. When a manifest is supplied the core MUST use it instead of
 * re-reading rows (the plugin's durable copy is the source); when it is absent
 * the core captures its own inputs at call start.
 */
export interface TenantPurgeManifest {
  /**
   * The organization this manifest was captured for. The purger REFUSES a
   * manifest whose organization differs from the requested erase: replay is
   * destructive and must never cross a tenant boundary (security review,
   * 2026-11-19).
   */
  organizationId: string;
  capturedAt: string;
  users: string[];
  documents: Array<{
    id: string;
    workspaceId: string;
    workspaceName: string | null;
    storageKey: string | null;
    filePath: string | null;
  }>;
  uploadDrafts: Array<{
    id: string;
    storageKey: string | null;
    filePath: string | null;
  }>;
  archivePages: string[];
  avatars: Array<{ userId: string; path: string }>;
  expected: {
    documents: number;
    uploadDrafts: number;
    archivePages: number;
    avatars: number;
    storageKeys: number;
  };
}

/**
 * Phase 13 GDPR (D-12/D-28) — the core-owned destructive callable handed to
 * the plugin through `registerTenantDataPurger`.
 *
 * `only` is the RETRY SUBSET (D-28): run ONLY these steps; omitted = every
 * core step. `manifest` is additive and optional (D-09): the plugin's durable
 * pre-delete capture, replayed on a retry after the rows are already gone.
 * A step outside `only` is not run and returns no result; the returned array
 * carries exactly one result per executed step.
 */
export interface TenantDataPurger {
  purgeOrganizationData(input: {
    organizationId: string;
    only?: PurgeStepId[];
    manifest?: TenantPurgeManifest;
  }): Promise<PurgeStepResult[]>;
}

/**
 * Phase 12 (AUTH-04/AUTH-06 — D-01/D-02/D-03) — the login-guard verdict.
 *
 * `allow` lets the login proceed unchanged. `challenge` tells the core that a
 * second factor is owed: no token is minted, and the route answers the typed
 * challenge envelope carrying the plugin-owned `uiUrl`. `deny` means the
 * account is suspended or locked out: the route answers the typed
 * `mfa_locked` envelope and no challenge row is created (D-03).
 *
 * `uiUrl` is supplied by the plugin so the core stays namespace-agnostic
 * (D-10: never a challenge id in a URL — the id travels in the body only).
 */
export type LoginGuardVerdict =
  | { verdict: "allow" }
  | { verdict: "challenge"; challengeId: string; expiresAt: string; uiUrl: string }
  | { verdict: "deny"; code: "mfa_locked"; retryAfterSeconds: number; uiUrl: string };

/**
 * Phase 12 (AUTH-04 — D-01) — the additive, OPTIONAL login-guard seam.
 *
 * The core consults it at exactly ONE point: inside
 * `authService.login`, AFTER the password check and the `disabledAt` guard
 * and BEFORE `generateToken`. That covers `POST /api/auth/login` and the
 * LDAP composite (both call the same service); the SSO/enterprise path is a
 * different package/contract and stays out of scope.
 *
 * May be sync or async; the core awaits the answer. UNLIKE the tenant
 * resolver (Phase 11 D-03), the core does NOT swallow a throw: any throw is
 * converted to a typed `mfa_unavailable` refusal with no token (D-04,
 * fail-closed). Absent registration keeps the login response byte-identical.
 */
export interface LoginGuard {
  (input: { userId: string }): Promise<LoginGuardVerdict> | LoginGuardVerdict;
}

/**
 * Phase 12 (R1) — the signed, path-scoped asset credential the
 * unauthenticated login page needs to load a plugin chunk. Shared here so the
 * core mint sites and the plugin's verification redirect cannot drift into
 * two spellings. Additive exports; `API_VERSION` and every loader's
 * `acceptedApiVersions` stay untouched.
 */
export const PLUGIN_ASSET_COOKIE_NAME = "plugin_assets";
export const PLUGIN_ASSET_COOKIE_PATH = "/api/plugin-assets";

/**
 * D-06 (186): quota enforcer consulted by `requireFeatureLimit` (Phase 185
 * org-scoped counters) when core passes. The verdict may be sync or async
 * (A4); `current`/`limit` are optional overrides the enforcer supplies for
 * the 402 body (185 D-06 frozen shape). Precedence is core-deny-wins
 * (enforced in middleware/license.ts — a plugin cannot widen a core deny).
 */
export interface QuotaEnforcer {
  (input: { organizationId: string; flag: string; current: number }):
    | Promise<{ allowed: boolean; current?: number; limit?: number }>
    | { allowed: boolean; current?: number; limit?: number };
}

/**
 * D-07 (186): plan resolver hook — minimal empty marker in Part I. Parte II
 * (plan definitions) widens it additively.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- minimal Part I marker; Parte II widens additively
export interface PlanResolver {}

/**
 * D-07 (186): tenant provisioner hook — minimal empty marker in Part I.
 * Parte II (org provisioning at checkout) widens it additively.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- minimal Part I marker; Parte II widens additively
export interface TenantProvisioner {}

/**
 * Phase 186 (SAAS-05 — D-01): the v2 plugin context. ADDITIVE interface
 * extending PluginContext — the SaaS plugin receives the FULL shared
 * surface (both loaders call the SAME `buildPluginContext` factory, D-02)
 * plus these five v2 members and four OPTIONAL additive seams
 * (`registerTenantResolver?`, Phase 11 TEAM-06; `registerLoginGuard` and
 * `getSessionUser`, Phase 12 AUTH-04; `registerTenantDataPurger?`, Phase 13
 * GDPR D-12).
 *
 * Stub semantics (D-02/D-07): `registerPlanResolver` throws "not wired until
 * Parte II" and `issueTenantLicense` rejects — both stubs live in the ctx
 * BUILD, not here (the interface is the contract). `registerBillingProvider`,
 * `registerQuotaEnforcer`, `registerTenantProvisioner` and the optional
 * `registerTenantResolver?` are real forwards; `registerQuotaEnforcer` is
 * consumed by `requireFeatureLimit` (D-06).
 */
export interface SaaSPluginContext extends PluginContext {
  /**
   * Phase 11 (TEAM-06 — D-02/D-03): the UNEXTENDED Prisma singleton, forwarded
   * additively by the SaaS ctx build. `prisma` is wrapped by the tenant-scope
   * extension, which AND-merges the ACTIVE organizationId into reads of
   * `OrganizationMember` (and other tenant-read models); a plugin that must
   * read across organizations — the active-org resolver, the membership list,
   * the switch target re-read — has to use this client instead. Optional so a
   * core older than the Phase 11 seam still type-checks; the plugin MUST
   * disable switching rather than fall back to the scoped client. Deliberately
   * SaaS-only: the enterprise/web-studio contexts keep the scoped client.
   */
  prismaUnscoped?: MinimalPrismaClient;
  /**
   * D-07 (186): registry-style stub — throws "not wired until Parte II".
   * No core consumption this phase; runtime consumption arrives with
   * Parte II (billing).
   */
  registerBillingProvider(provider: BillingProvider): void;
  /**
   * D-06 (186): the one REAL forward. Registers the quota enforcer into
   * the middleware/license.ts single-slot registry (`setQuotaEnforcer`,
   * alias-imported — Pitfall 3); `requireFeatureLimit` consults it when
   * the core count passes (core deny always wins).
   */
  registerQuotaEnforcer(enforcer: QuotaEnforcer): void;
  /**
   * D-07 (186): registry-style stub — throws "not wired until Parte II".
   */
  registerPlanResolver(resolver: PlanResolver): void;
  /**
   * D-07 (186): registry-style stub — throws "not wired until Parte II".
   */
  registerTenantProvisioner(provisioner: TenantProvisioner): void;
  /**
   * D-04 (186): tenant-license issuance stub — throws "not wired until
   * Parte II". The REAL implementation (RS256 signing with the
   * operator-only LICENSE_PRIVATE_KEY, kid rotation per the
   * simmetric-license-tool registry, revocation) is Parte II plugin
   * infra; the core NEVER signs (only verifies with the embedded public
   * key, D-05).
   */
  issueTenantLicense(organizationId: string, plan: string, expiresAt: Date): Promise<string>;
  /**
   * Phase 11 (TEAM-06 — D-02/D-03): OPTIONAL, ADDITIVE — register the
   * active-organization resolver. The core consults it in `resolveOrgFor`
   * AFTER the API-key arm and BEFORE the first-live-membership arm: a
   * non-null answer wins, a `null` return falls through. An absent
   * registration keeps the core behaviour byte-identical (the seam is
   * optional at introduction, so `API_VERSION` stays 2 and no
   * `acceptedApiVersions` list moves). The core wraps the call in a
   * try/catch — one warn, then fall through — so a throwing resolver can
   * never 404 every authenticated request.
   */
  registerTenantResolver?(resolver: TenantResolver): void;
  /**
   * Phase 12 (AUTH-04 — D-01): OPTIONAL, ADDITIVE — register the login guard.
   *
   * Consumed at exactly ONE point: inside `authService.login`, between the
   * `disabledAt` check and the token mint, so it covers both
   * `POST /api/auth/login` and the LDAP composite. An absent registration
   * keeps the login response byte-identical (the seam is optional at
   * introduction, so `API_VERSION` stays 2 and no `acceptedApiVersions`
   * list moves). A guard that throws is NOT converted to `allow`: the core
   * fails closed with the typed `mfa_unavailable` refusal and mints no token
   * (D-04).
   */
  registerLoginGuard?(guard: LoginGuard): void;
  /**
   * Phase 12 (Q-01 / AUTH-06): OPTIONAL, ADDITIVE — return the EXACT `user`
   * payload `POST /api/auth/login` returns (roles + permissions +
   * mustChangePassword and the other public scalars), composed once by the
   * core. Exists so the plugin's challenge-verify route can complete a
   * challenged login without duplicating `getUserWithRoles`. Returns `null`
   * when the user does not exist.
   *
   * `unknown | null` is deliberate: the shared package does not own the user
   * shape and the plugin only forwards the value. Additive: `API_VERSION`
   * and every `acceptedApiVersions` list stay untouched.
   */
  getSessionUser?(userId: string): Promise<unknown | null>;
  /**
   * Phase 13 GDPR (D-12/D-28) — OPTIONAL, ADDITIVE: obtain the CORE-owned
   * tenant-data purger.
   *
   * Direction matters: the core provides the callable and the plugin consumes
   * it (not the research sketch's plugin-registers-a-purger, which is
   * unbuildable — the plugin cannot import the core's FK order, the storage
   * provider, the collector URL/secret or `invalidateAuthCache`). The loader
   * hands the core-built purger to `consume` SYNCHRONOUSLY at boot; a null
   * slot (build-order defect) logs one error and calls no consumer.
   *
   * `purgeOrganizationData({ organizationId, only?, manifest? })` keeps the
   * locked name and the D-28 `only` retry subset. `manifest` is additive and
   * optional: because D-09 deletes rows before the storage/vector steps, a
   * retried external step after a crash would have no ids — when supplied the
   * core MUST use it instead of re-reading rows; when absent the core captures
   * its own inputs at call start.
   *
   * An absent member means the core predates the seam: erase is UNAVAILABLE
   * (never partial, never silently degraded). `API_VERSION` stays 2 and no
   * `acceptedApiVersions` list moves. Step `counts` never carry ids, keys or
   * PII; `errorCode` is a fixed code, never an upstream message.
   */
  registerTenantDataPurger?(consume: (purger: TenantDataPurger) => void): void;
}

/**
 * Phase 186 (SAAS-05 — D-03): the contract a SaaS plugin package
 * (`@simmetric-chat/saas`) must export as its default export. `apiVersion`
 * is a literal `2` — the SAAS contract exists only in v2; the saasLoader
 * rejects any other value at boot (per-loader acceptance, downgrade guard
 * cuts both ways).
 */
export interface SaaSPlugin {
  /** Must equal `API_VERSION` (2) — the SAAS gate. Literal type — not `number`. */
  apiVersion: 2;
  /** Optional human-readable plugin name (e.g. "@simmetric-chat/saas"). */
  name?: string;
  /** Optional plugin version string (e.g. "1.0.0"). */
  version?: string;
  /**
   * Register the plugin against the provided context. May be async. If
   * this throws, the loader calls `process.exit(1)` (D-09 fail-loud,
   * verbatim enterprise semantics).
   */
  register(ctx: SaaSPluginContext): void | Promise<void>;
}

/**
 * Phase 2 (CORE-02) — the contract a Web Studio plugin package
 * (`@simmetric-chat/web-studio`) must export as its default export.
 *
 * `apiVersion` is a literal `3` — the v3 contract. This `3` is LOCAL to the
 * v3 contract and deliberately NOT the shared `API_VERSION` const: that
 * constant stays `2` (the SaaS gate, pinned by `pluginSchema.test.ts`).
 * The `webstudio` facade hardcodes
 * `acceptedApiVersions: [3]`, so a v3 package handed to any other loader (and
 * a v1/v2 package handed to this one) is a fail-loud exit at boot.
 *
 * @enterpriseConsumed — imported (type) by the private web-studio sibling
 * repo (`code-edit/src/index.ts` annotates its default export with it). knip
 * cannot see that sibling, so the declaration itself carries the tag too:
 * tagging only the barrel re-export leaves the origin export reported.
 */
export interface WebStudioPlugin {
  /** Must be the literal `3` — the v3 gate. Literal type — not `number`. */
  apiVersion: 3;
  /** Optional human-readable plugin name (e.g. "@simmetric-chat/web-studio"). */
  name?: string;
  /** Optional plugin version string (e.g. "1.0.0"). */
  version?: string;
  /**
   * Register the plugin against the provided context. May be async. If
   * this throws, the loader calls `process.exit(1)` (fail-loud, verbatim
   * enterprise/SaaS semantics).
   */
  register(ctx: WebStudioPluginContext): void | Promise<void>;
}
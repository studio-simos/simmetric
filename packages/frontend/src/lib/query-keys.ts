// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Query key registry — the subset needed by Layer 0. Grows with each ported
 * feature, mirroring `simmetric-chat/packages/frontend/src/queries/keys.ts`.
 */
export const queryKeys = {
  auth: {
    me: ["auth", "me"] as const,
    menuSections: ["auth", "menuSections"] as const,
  },
  /** Public first-run / self-service auth lifecycle reads (no token). */
  authLifecycle: {
    /** Where reset mail and self-registration policy come from (`/auth/auth-config`). */
    authConfig: ["authLifecycle", "authConfig"] as const,
    /** Whether the setup wizard is still `active` (`/system/is-initialized`). */
    systemInitialized: ["authLifecycle", "systemInitialized"] as const,
  },
  workspaces: {
    all: ["workspaces"] as const,
    /** Soft-deleted workspaces, admin only (`/workspaces?deleted=true`). */
    deleted: ["workspaces", "deleted"] as const,
    /** Access grants of one workspace (`/workspaces/:id/access`). */
    access: (workspaceId: string) => ["workspaces", "access", workspaceId] as const,
  },
  /** The skill catalog the workspace form offers (`/agent/skills`). */
  agentSkills: {
    all: ["agentSkills", "all"] as const,
  },
  /** The custom skills management list (`/skills`). */
  skills: {
    list: ["skills", "list"] as const,
  },
  users: {
    /** The grantable users (`/users`), visibility-scoped by the server. */
    all: ["users", "all"] as const,
    /**
     * The administration list (`/auth/users`). A different endpoint — and
     * `users.all` is typed for the picker's thin shape, so the two must not
     * share a cache entry.
     */
    admin: ["users", "admin"] as const,
  },
  roles: {
    /** Every role with its permissions and menu sections (`/roles`). */
    all: ["roles", "all"] as const,
    /** One role, re-read from the server before editing it. */
    detail: (roleId: string) => ["roles", "detail", roleId] as const,
    /** The resolved section visibility of one role (`/roles/:id/visibility`). */
    visibility: (roleId: string) => ["roles", "visibility", roleId] as const,
  },
  providers: {
    /** Every configured provider with its models (`/providers`). */
    all: ["providers", "all"] as const,
    /** The chat-selectable models only (`/providers/models/available`). */
    available: ["providers", "available"] as const,
    /**
     * The pre-save dry-run (`POST /providers/probe`). A key only so the settled
     * entry can be collected at once: its variables carry the raw API key.
     */
    probe: ["providers", "probe"] as const,
  },
  /** The one-click preset catalog (`GET /provider-presets`). */
  providerPresets: {
    all: ["providerPresets", "all"] as const,
  },
  projects: {
    all: ["projects"] as const,
  },
  mcp: {
    /** Every MCP server connection with its live status (`/mcp-connections/statuses`). */
    all: ["mcp", "all"] as const,
    /** Phase 270 (D-08): provider readiness + non-secret scope options (`/mcp-connections/oauth/providers`). */
    oauthProviders: ["mcp", "oauthProviders"] as const,
  },
  filters: {
    /** The registered filter plugins (`/filters`), gated by `filters:manage`. */
    all: ["filters"] as const,
  },
  templates: {
    /** The workspace-template catalog (`/templates`). */
    all: ["templates"] as const,
  },
  saasPricing: {
    /** The plugin-owned SaaS pricing surface (`/system/saas-pricing`), admin only. */
    probe: ["saasPricing", "probe"] as const,
  },
  connectors: {
    /** The organisation's chat connectors (`/connectors`), admin + license gated. */
    list: ["connectors", "list"] as const,
    /** One connector's active platform sessions (`/connectors/:id/sessions`). */
    sessions: (id: string) => ["connectors", "sessions", id] as const,
    /** One connector's billed spend (`/connectors/:id/cost?days=`). */
    cost: (id: string, days: number) => ["connectors", "cost", id, days] as const,
    /** Which OAuth providers the server has a client for (`/connectors/oauth/providers`). */
    oauthProviders: ["connectors", "oauthProviders"] as const,
  },
  /** The admin privacy ledger (`/privacy-ledger`), one entry per offset. */
  privacyLedger: {
    /** Prefix of every privacy-ledger read, across scopes and surfaces. */
    all: ["privacyLedger"] as const,
    panel: (offset: number) => ["privacyLedger", "panel", offset] as const,
    /** One document's own request log (`/documents/:id/privacy-ledger`). */
    request: (documentId: string) => ["privacyLedger", "request", documentId] as const,
    /**
     * The Console's chat-scoped read (`/chats/:chatId/privacy-ledger`), keyed
     * by the derived turn window: two different messages select two reads.
     */
    chat: (workspaceId: string, chatId: string, from: string | null, to: string | null) =>
      ["privacyLedger", "chat", workspaceId, chatId, from, to] as const,
  },
  /** System-wide token analytics (`/system/analytics/*`), one key per period. */
  analytics: {
    tokens: (days: number) => ["analytics", "tokens", days] as const,
    models: (days: number) => ["analytics", "models", days] as const,
    topUsers: (days: number, limit: number) => ["analytics", "topUsers", days, limit] as const,
    spend: (days: number) => ["analytics", "spend", days] as const,
  },
  /** The widgets `GET /widgets` returns to the caller (every non-GET is licensed). */
  widgets: {
    list: ["widgets", "list"] as const,
    /** The widget picker of the analytics tab (`/widgets/analytics/widgets`). */
    analyticsWidgets: ["widgets", "analyticsWidgets"] as const,
    /**
     * Prefix of every per-widget analytics read (`/widgets/analytics/*`); the
     * hooks append the metric and the period. `"all"` means every widget.
     */
    analytics: (widgetId: string | undefined) =>
      ["widgets", "analytics", widgetId ?? "all"] as const,
    /** The attribution picker's user search (`/widgets/owner-user-search?q=`). */
    users: (query: string) => ["widgets", "users", query] as const,
    /** One widget, re-read before editing it. */
    detail: (widgetId: string) => ["widgets", "detail", widgetId] as const,
    /** The workspace whitelist of one widget (`/widgets/:id/workspaces`). */
    workspaces: (widgetId: string) => ["widgets", "workspaces", widgetId] as const,
  },
  /** The DLP evaluation gate and pattern CRUD, admin only. */
  dlp: {
    evalResult: ["dlp", "evalResult"] as const,
    patterns: ["dlp", "patterns"] as const,
    /** Phase 280 (DLP-01): server-resolved DLP analysis model state (`GET/PUT /system/settings/dlp-model`). */
    model: ["dlp", "model"] as const,
  },
  me: {
    providerKeys: {
      /** The caller's own provider keys (`/me/provider-keys`), masked by the server. */
      list: ["me", "providerKeys", "list"] as const,
      /** Key of the save mutation, so its cache entry — which holds the key — can be dropped. */
      save: ["me", "providerKeys", "save"] as const,
    },
  },
  push: {
    /** The VAPID public key (`/system/push/vapid-key`) — the private half stays on the server. */
    vapidKey: ["push", "vapidKey"] as const,
  },
  htmlSnippets: {
    /** The organisation's snippet library (`/html-snippets`), admin only. */
    list: ["htmlSnippets", "list"] as const,
  },
  apiKeys: {
    /** The caller's own keys (`/api-keys`). */
    list: ["apiKeys", "list"] as const,
    /** Key of the create mutation, so its cache entry can be dropped wholesale. */
    create: ["apiKeys", "create"] as const,
  },
  systemSettings: {
    /** Every installation setting the caller may read (`/system/settings`). */
    all: ["systemSettings"] as const,
  },
  /** Phase 282 (CFG-02): deployment/env shell and restart (`/system/env`). */
  systemEnv: {
    all: ["systemEnv"] as const,
  },
  /** Phase 279 (SEC-03): core TOTP state of the signed-in caller. */
  mfa: {
    status: ["mfa", "status"] as const,
  },
  quota: {
    /** The caller's own spend and storage (`/quota/me`). */
    me: ["quota", "me"] as const,
    /** Prefix of every quota read, so one invalidation covers `me` and every per-user read. */
    all: ["quota"] as const,
    /** One user's resolved quota (`/quota/:userId`), agency:users:manage gated. */
    user: (userId: string) => ["quota", "user", userId] as const,
  },
  license: {
    /** Where the active instance license comes from (`/license/instance`). */
    instance: ["license", "instance"] as const,
    /** Key of the save mutation, so its cache entry can be dropped wholesale. */
    save: ["license", "save"] as const,
    /** One resolved feature flag (`/license/info` → `features[flag]`). */
    feature: (flag: string) => ["license", "feature", flag] as const,
    /** The resolved installation tier (`/license/info` → `tier`). */
    info: ["license", "info"] as const,
  },
  agency: {
    /** The sponsor's own sub-users with their granted overrides (`/agency/users`). */
    users: ["agency", "users"] as const,
    /** The sponsor's allowance (`/agency/ceiling`). */
    ceiling: ["agency", "ceiling"] as const,
    /** What this sponsor may delegate (`/agency/delegatable-permissions`). */
    delegatable: ["agency", "delegatable"] as const,
  },
  chats: {
    list: (workspaceId: string) => ["chats", "list", workspaceId] as const,
    folders: (workspaceId: string) => ["chats", "folders", workspaceId] as const,
    messages: (workspaceId: string, chatId: string) =>
      ["chats", "messages", workspaceId, chatId] as const,
    /** Single-chat summary for deep-link resolution beyond the paged list. */
    detail: (workspaceId: string, chatId: string) =>
      ["chats", "detail", workspaceId, chatId] as const,
    /** Phase 276 (D-07): full-text search keyed on workspace and query. */
    search: (workspaceId: string, query: string) =>
      ["chats", "search", workspaceId, query] as const,
  },
  /**
   * The chat Console's token reads (`/workspaces/:id/tokens/today` and
   * `/workspaces/:id/chats/:chatId/tokens`). `workspace(…)` is the prefix of
   * every token read of one workspace, so a single invalidation at the end of
   * a run covers today **and** every chat.
   */
  chatTokens: {
    workspace: (workspaceId: string) => ["chatTokens", "workspace", workspaceId] as const,
    today: (workspaceId: string) => ["chatTokens", "workspace", workspaceId, "today"] as const,
    chat: (workspaceId: string, chatId: string) =>
      ["chatTokens", "workspace", workspaceId, "chat", chatId] as const,
  },
  uploads: {
    /** The workspace's pending upload drafts (`/uploads/pending?workspaceId=`). */
    pending: (workspaceId: string) => ["uploads", "pending", workspaceId] as const,
  },
  documents: {
    /** Prefix of every document list, including the admin `"all"` one. */
    lists: ["documents", "list"] as const,
    list: (workspaceId: string) => ["documents", "list", workspaceId] as const,
    text: (documentId: string, unmask: boolean) =>
      ["documents", "text", documentId, unmask] as const,
    /** Phase 278 (D-13): one document's effective ACL (`GET/PUT /documents/:id/acl`). */
    acl: (documentId: string) => ["documents", "acl", documentId] as const,
  },
  synthesis: {
    /** Prefix of every run list; invalidate it to cover all archive filters. */
    lists: ["synthesis", "list"] as const,
    list: (archiveId?: string) => ["synthesis", "list", archiveId ?? "all"] as const,
    detail: (runId: string) => ["synthesis", "detail", runId] as const,
    pendingCount: ["synthesis", "pendingCount"] as const,
  },
  archives: {
    all: ["archives"] as const,
    detail: (archiveId: string) => ["archives", "detail", archiveId] as const,
    pages: (archiveId: string) => ["archives", "pages", archiveId] as const,
    page: (archiveId: string, slug: string) => ["archives", "page", archiveId, slug] as const,
    /** The archive link graph (`/archives/:id/graph`). */
    graph: (archiveId: string) => ["archives", "graph", archiveId] as const,
    /** The editable per-archive guidance (`/archives/:id/config`). */
    config: (archiveId: string) => ["archives", "config", archiveId] as const,
  },
  ocr: {
    /** The OCR model catalog with its supported modes (`GET /ocr/models`). */
    catalog: ["ocr", "catalog"] as const,
    list: (archiveId: string) => ["ocr", "list", archiveId] as const,
    job: (archiveId: string, jobId: string) => ["ocr", "job", archiveId, jobId] as const,
  },
  /**
   * Phase 264 (IMG-04) — the composer's image surfaces. `list` is the
   * chat-scoped hydration read, `status` the 263 polling route and `models`
   * the dedicated image-model catalog.
   */
  images: {
    all: ["images"] as const,
    list: (workspaceId: string, chatId: string | null) =>
      ["images", "list", workspaceId, chatId ?? "none"] as const,
    status: (workspaceId: string, requestId: string) =>
      ["images", "status", workspaceId, requestId] as const,
    models: ["images", "models"] as const,
    /** The workspace gallery's infinite read; deleting invalidates this key. */
    gallery: (workspaceId: string) => ["images", "gallery", workspaceId] as const,
  },
  /** The enterprise audit log (`/event-logs`), licence + `eventlog:read` gated. */
  eventLog: {
    list: (query: string) => ["eventLog", "list", query] as const,
    /** The "generato da" feed (`/event-logs/visible-users`), server-scoped. */
    visibleUsers: ["eventLog", "visibleUsers"] as const,
  },
  /** The singleton SSO configuration (`/sso/*`), admin + `sso_enabled` gated. */
  sso: {
    config: ["sso", "config"] as const,
    ldapMap: ["sso", "ldapMap"] as const,
  },
  /** The MCP marketplace catalog (`/mcp-marketplace`); `isInstalled` is per workspace. */
  marketplace: {
    catalog: (workspaceId: string) => ["marketplace", "catalog", workspaceId] as const,
  },
  /** The plugin manager (`/plugins`), `plugins:manage` gated. */
  plugins: {
    list: ["plugins", "list"] as const,
  },
} as const;

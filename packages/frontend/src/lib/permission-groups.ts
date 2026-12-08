// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Forty-nine checkboxes in one flat list are unreadable, and granting a whole
 * area at once is the common operation. `key` doubles as the i18n suffix.
 *
 * This is presentation grouping only: the canonical permission list lives in
 * `@simmetric-chat/shared/constants/permissions`, and shared has no equivalent
 * of this layout.
 */
export const PERMISSION_GROUPS: ReadonlyArray<{ key: string; permissions: readonly string[] }> = [
  {
    key: "workspace",
    permissions: ["workspace:read", "workspace:write", "workspace:delete", "workspace:create"],
  },
  {
    key: "project",
    permissions: ["project:read", "project:write", "project:delete", "project:create"],
  },
  { key: "chat", permissions: ["chat:read", "chat:write", "chat:delete"] },
  { key: "document", permissions: ["document:read", "document:write", "document:delete"] },
  { key: "archive", permissions: ["archive:read", "archive:write", "archive:delete"] },
  { key: "provider", permissions: ["provider:read", "provider:write", "image:generate"] },
  { key: "admin", permissions: ["admin:users", "admin:settings", "admin:roles"] },
  {
    key: "backup",
    permissions: [
      "backup:destination:read",
      "backup:destination:write",
      "backup:job:read",
      "backup:job:write",
      "backup:log:read",
      "backup:restore:write",
    ],
  },
  { key: "memory", permissions: ["memory:read", "memory:write"] },
  {
    key: "skill",
    permissions: ["skill:create", "skill:read", "skill:write", "skill:delete"],
  },
  { key: "filters", permissions: ["filters:manage"] },
  { key: "dlp", permissions: ["dlp:unmask"] },
  { key: "mcp", permissions: ["mcp:oauth:manage"] },
  { key: "connector", permissions: ["connector:manage", "connector:view"] },
  { key: "plugins", permissions: ["plugins:manage"] },
  { key: "agency", permissions: ["agency:users:manage"] },
  { key: "costs", permissions: ["user:costs:manage"] },
  { key: "eventlog", permissions: ["eventlog:read"] },
  { key: "analytics", permissions: ["analytics:read"] },
  { key: "widget", permissions: ["widget:manage"] },
  { key: "privacy", permissions: ["privacy:ledger:read"] },
  { key: "webstudio", permissions: ["webstudio:read", "webstudio:write"] },
];

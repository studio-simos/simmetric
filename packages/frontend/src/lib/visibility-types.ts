// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** The six settings tabs the server resolves visibility for. */
export const SETTINGS_TAB_KEYS = [
  "profile",
  "llm",
  "appearance",
  "security",
  "advanced",
  "team",
] as const;

/**
 * The 39 settings sub-sections, each riding under its parent tab. Copied from
 * the server's `SETTINGS_SUBSECTION_PARENT`; the server rejects a key it does
 * not know, so an invented entry here would fail the save with a 400.
 */
export const SETTINGS_SUBSECTIONS: ReadonlyArray<{ key: string; parent: string }> = [
  { key: "personalInfo", parent: "profile" },
  { key: "customInstructions", parent: "profile" },
  { key: "languages", parent: "profile" },
  { key: "providerKeys", parent: "llm" },
  { key: "providers", parent: "llm" },
  { key: "llmEmbedding", parent: "llm" },
  { key: "vectorDB", parent: "llm" },
  { key: "ocrEngine", parent: "llm" },
  { key: "roles", parent: "security" },
  { key: "users", parent: "security" },
  { key: "workspaceAccess", parent: "security" },
  { key: "license", parent: "security" },
  { key: "nonAdminUpload", parent: "security" },
  { key: "notifications", parent: "security" },
  { key: "mailRegistration", parent: "security" },
  { key: "apiKeys", parent: "advanced" },
  { key: "quotaUsage", parent: "advanced" },
  { key: "mcpConnections", parent: "advanced" },
  { key: "connectors", parent: "advanced" },
  { key: "htmlSnippets", parent: "advanced" },
  { key: "maintenance", parent: "advanced" },
  { key: "backups", parent: "advanced" },
  { key: "dlp", parent: "advanced" },
  { key: "quotaPresets", parent: "advanced" },
  { key: "webSearch", parent: "advanced" },
  { key: "agentWatchdog", parent: "advanced" },
  { key: "reranker", parent: "advanced" },
  { key: "vapid", parent: "advanced" },
  { key: "filters", parent: "advanced" },
  { key: "dlpAudit", parent: "advanced" },
  { key: "privacyLedger", parent: "advanced" },
  { key: "dlpPatterns", parent: "advanced" },
  { key: "widgetCostAttribution", parent: "advanced" },
  { key: "embed", parent: "advanced" },
  { key: "saasPricing", parent: "advanced" },
  { key: "templates", parent: "advanced" },
  { key: "chatData", parent: "advanced" },
  { key: "resetDb", parent: "advanced" },
  { key: "agencyUsers", parent: "team" },
];

/**
 * One resolved section. `source: "override"` means an explicit row exists in
 * the database; `"default"` means the value is derived from the role's
 * permissions and will move if those permissions change.
 */
export interface RoleVisibilityEntry {
  sectionKey: string;
  visible: boolean;
  source: "override" | "default";
  canModify: boolean;
  /** Set only on sub-section entries: the tab they are grouped under. */
  parentTab: string | null;
}

/**
 * The save payload for one row. `canModify` is optional on purpose: the server
 * leaves the column untouched when it is absent, and sending it for a row the
 * administrator never touched would overwrite a decision taken elsewhere.
 */
export interface SectionPatch {
  sectionKey: string;
  visible: boolean;
  canModify?: boolean;
}

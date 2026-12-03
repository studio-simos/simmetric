// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The plugin manager (`/plugins`).
 *
 * Two kinds of row share the list:
 *  - `native` — a package the server found on disk at boot. It is detected,
 *    not installed through this page: it can be looked at, never toggled,
 *    uninstalled or licensed from here.
 *  - `managed` — a row the manager owns. Enable/disable is restart-deferred:
 *    the toggle writes the row, the loader applies it at the next boot.
 *
 * `licenseMode: "platform"` rows need a verified licence before they can be
 * enabled — the server answers 402 otherwise.
 */

const PLUGIN_STATUSES = ["installed", "loaded", "failed", "disabled"] as const;
type PluginStatus = (typeof PLUGIN_STATUSES)[number];

const PLUGIN_LICENSE_MODES = ["none", "platform", "self"] as const;
type PluginLicenseMode = (typeof PLUGIN_LICENSE_MODES)[number];

export interface PluginRow {
  id: string;
  slug: string;
  packageName: string;
  displayName: string | null;
  version: string | null;
  apiVersion: number;
  enabled: boolean;
  status: string;
  lastError: string | null;
  licenseMode: string;
  licenseStatus: string | null;
  licenseCheckedAt: string | null;
  source: "native" | "managed";
  createdAt: string;
  updatedAt: string;
}

export interface PluginList {
  restartMode: "supervisor" | "manual";
  plugins: PluginRow[];
}

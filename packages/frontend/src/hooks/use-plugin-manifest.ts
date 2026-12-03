// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useSyncExternalStore } from "react";

import {
  getManifestSnapshot,
  getServerManifestSnapshot,
  partitionManifest,
  subscribeManifest,
  type ManifestSnapshot,
  type PluginManifestView,
} from "@/lib/plugin-manifest";

/**
 * The declared plugin UI units, partitioned by slot.
 *
 * `useSyncExternalStore` observes snapshot IDENTITY: every transition replaces
 * the snapshot object, and `useMemo` over that object is what recomputes the
 * partition (including after a chunk failure folds a new id into `failedIds`).
 */
export function usePluginManifest(): PluginManifestView {
  const snapshot: ManifestSnapshot = useSyncExternalStore(
    subscribeManifest,
    getManifestSnapshot,
    getServerManifestSnapshot,
  );
  return useMemo(() => partitionManifest(snapshot), [snapshot]);
}

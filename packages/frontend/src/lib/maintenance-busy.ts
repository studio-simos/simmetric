// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { MaintenanceEndpoint } from "./maintenance-result";

/**
 * Which document pass is running, shared across mounts. The job itself keeps
 * running after the panel unmounts, so a remount must not offer to start a
 * second concurrent pass over the same documents. It is a page-session marker,
 * not server truth: a reload loses it, and the server has no status route.
 */
let inFlight: MaintenanceEndpoint | null = null;
const listeners = new Set<() => void>();

export function getMaintenanceInFlight(): MaintenanceEndpoint | null {
  return inFlight;
}

export function subscribeMaintenanceInFlight(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setMaintenanceInFlight(endpoint: MaintenanceEndpoint | null): void {
  if (inFlight === endpoint) return;
  inFlight = endpoint;
  for (const listener of listeners) listener();
}

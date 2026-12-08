// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-04, D-03) — the last image model picked in a workspace.
 *
 * A browser preference, not a server setting: it survives a reload so the
 * composer reopens on the model the user chose, as long as it is still in the
 * catalog. It is read ONLY from an event handler after mount (never at import)
 * so a server render and the first client render agree (SSR).
 */

const STORAGE_KEY = "simmetric.lastImageModel";

function keyFor(workspaceId: string): string {
  return `${STORAGE_KEY}:${workspaceId}`;
}

export function readLastImageModel(workspaceId: string): string | null {
  try {
    const raw = window.localStorage.getItem(keyFor(workspaceId));
    if (raw === null) return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function writeLastImageModel(workspaceId: string, modelId: string): void {
  try {
    window.localStorage.setItem(keyFor(workspaceId), modelId);
  } catch {
    // A browser that refuses storage keeps working: the picker simply falls
    // back to the first available model on the next open.
  }
}

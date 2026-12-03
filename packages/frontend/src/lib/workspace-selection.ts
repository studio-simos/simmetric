// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { WorkspaceSummary } from "./chat-types";

/** Shared with the legacy UI so both frontends open the same workspace. */
const WORKSPACE_STORAGE_KEY = "lastWorkspaceId";

type Listener = () => void;

const listeners = new Set<Listener>();

function notifyWorkspace(): void {
  for (const listener of listeners) listener();
}

export function subscribeWorkspace(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorkspaceSnapshot(): string | null {
  return readStoredWorkspaceId();
}

function readStoredWorkspaceId(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
}

export function writeStoredWorkspaceId(id: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, id);
  notifyWorkspace();
}

/**
 * The selection only needs an id, so it accepts any row that has one — a
 * workspace summary, a minimal test fixture, or a future shape.
 */
export type WorkspaceIdentity = Pick<WorkspaceSummary, "id">;

/** Keeps the stored workspace when it still exists, otherwise the first one. */
export function resolveWorkspaceId(
  workspaces: readonly WorkspaceIdentity[],
  storedId: string | null,
): string | null {
  if (storedId && workspaces.some((workspace) => workspace.id === storedId)) return storedId;
  return workspaces[0]?.id ?? null;
}

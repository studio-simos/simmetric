// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useSyncExternalStore } from "react";

import {
  getWorkspaceSnapshot,
  resolveWorkspaceId,
  subscribeWorkspace,
  writeStoredWorkspaceId,
  type WorkspaceIdentity,
} from "@/lib/workspace-selection";

/**
 * Shared workspace selection: every mounted consumer reads the same stored id
 * through `useSyncExternalStore`, so switching in the sidebar updates the chat
 * view without a remount.
 */
export function useCurrentWorkspace(workspaces: readonly WorkspaceIdentity[] | undefined) {
  const stored = useSyncExternalStore(subscribeWorkspace, getWorkspaceSnapshot, () => null);
  const workspaceId = resolveWorkspaceId(workspaces ?? [], stored);

  useEffect(() => {
    if (workspaceId !== null && workspaceId !== stored) writeStoredWorkspaceId(workspaceId);
  }, [workspaceId, stored]);

  const setWorkspaceId = useCallback((id: string) => {
    writeStoredWorkspaceId(id);
  }, []);

  return { workspaceId, setWorkspaceId };
}

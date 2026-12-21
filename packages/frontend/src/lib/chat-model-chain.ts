// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  isSelectableModel,
  type AvailableModel,
  type ModelSelection,
} from "./available-models";

/**
 * The workspace default as the workspace list reports it
 * (`WorkspaceAgentConfig.providerId` / `.model`). `""` and the literal
 * `"default"` are the D-05 "no pin — follow the chain" sentinels.
 */
export interface WorkspaceModelSelection {
  providerId: string | null;
  model: string | null;
}

export interface ResolveChatModelInput {
  models: readonly AvailableModel[];
  /** The user's explicit pick in this chat, reset on chat/workspace switch. */
  localSelection: ModelSelection | null;
  /** The model persisted on the chat record (`chat.providerId` / `chat.model`). */
  chatSelection: ModelSelection | null;
  /** The browser preference (`simmetric.activeModel`), read after mount. */
  userPreference: ModelSelection | null;
  /** The active workspace's default provider/model. */
  workspaceSelection: WorkspaceModelSelection | null;
}

/** Trim a selection value; `""` and `"default"` mean "no pin". */
function usableValue(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "default") return null;
  return trimmed;
}

/** Exact provider + model match within the selectable catalog. */
function matchSelection(
  usable: readonly AvailableModel[],
  selection: ModelSelection | null,
): AvailableModel | null {
  if (!selection) return null;
  const providerId = usableValue(selection.providerId);
  const model = usableValue(selection.model);
  if (providerId === null || model === null) return null;
  return (
    usable.find(
      (candidate) => candidate.providerId === providerId && candidate.name === model,
    ) ?? null
  );
}

/**
 * Workspace defaults resolve by provider + model when both are pinned, or by
 * model name across providers when only the model is pinned (D-05).
 */
function matchWorkspace(
  usable: readonly AvailableModel[],
  selection: WorkspaceModelSelection | null,
): AvailableModel | null {
  if (!selection) return null;
  const model = usableValue(selection.model);
  if (model === null) return null;
  const providerId = usableValue(selection.providerId);
  if (providerId !== null) {
    return (
      usable.find(
        (candidate) => candidate.providerId === providerId && candidate.name === model,
      ) ?? null
    );
  }
  return usable.find((candidate) => candidate.name === model) ?? null;
}

/**
 * D-05 global tier: prefer the default provider's default model, then any
 * default model, then any model on the default provider, then the first
 * selectable model in catalog order.
 */
function selectGlobalDefault(usable: readonly AvailableModel[]): AvailableModel | null {
  return (
    usable.find((model) => model.providerIsDefault && model.isDefault) ??
    usable.find((model) => model.isDefault) ??
    usable.find((model) => model.providerIsDefault) ??
    usable[0] ??
    null
  );
}

/**
 * Resolve the model a chat should show and send (D-04/D-05).
 *
 * Order: explicit local pick in this chat → persisted chat pin → browser user
 * preference → workspace default → global default → first selectable model.
 * Every candidate must exist in the selectable catalog; malformed values,
 * sentinels and vanished models fall through to the next tier, never throwing.
 */
export function resolveChatModel({
  models,
  localSelection,
  chatSelection,
  userPreference,
  workspaceSelection,
}: ResolveChatModelInput): AvailableModel | null {
  const usable = models.filter(isSelectableModel);
  if (usable.length === 0) return null;

  return (
    matchSelection(usable, localSelection) ??
    matchSelection(usable, chatSelection) ??
    matchSelection(usable, userPreference) ??
    matchWorkspace(usable, workspaceSelection) ??
    selectGlobalDefault(usable)
  );
}

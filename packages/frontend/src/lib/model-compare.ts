// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  isSelectableModel,
  resolveEffectiveModel,
  type AvailableModel,
  type ModelSelection,
} from "./available-models";
import type { StreamState } from "./chat-stream";

export type ComparePaneId = "A" | "B";

/** Declaration order is the reading order: A on the left, B on the right. */
export const COMPARE_PANES: readonly ComparePaneId[] = ["A", "B"];

/** One finished exchange: the prompt and the answer it produced. */
export interface CompareTurn {
  prompt: string;
  answer: string;
  /** The model the server reported, or the one the pane asked for. */
  model: string | null;
  error: string | null;
}

/**
 * Who receives the next message. Sending to both is the point of the page, but
 * a follow-up that only makes sense for one model has to be possible — the
 * reference calls it "invia solo a questo riquadro".
 */
export function compareTargets(
  sendToOne: boolean,
  active: ComparePaneId,
): readonly ComparePaneId[] {
  return sendToOne ? [active] : COMPARE_PANES;
}

/**
 * What a pane starts on. Both panes start on the same model — the one the user
 * last picked, or the default — because a comparison whose two sides were
 * chosen by the page would be comparing models nobody asked about. Changing
 * one side is a click away.
 */
export function initialPaneSelection(
  models: readonly AvailableModel[],
  preferred: ModelSelection | null,
): ModelSelection | null {
  const chosen = resolveEffectiveModel(models, preferred);
  return chosen ? { providerId: chosen.providerId, model: chosen.name } : null;
}

export function sameSelection(a: ModelSelection | null, b: ModelSelection | null): boolean {
  if (a === null || b === null) return a === b;
  return a.providerId === b.providerId && a.model === b.model;
}

/**
 * The turn a finished stream produced. `null` means there is nothing worth
 * showing — a stream that was stopped before the first token, or one that
 * errored with no text — and storing it would leave an empty bubble behind.
 *
 * A stopped answer is kept: the tokens that did arrive are the answer the user
 * saw, and discarding them because the run was interrupted would erase work.
 */
export function turnFromStream(
  state: StreamState,
  prompt: string,
  fallbackModel: string | null,
): CompareTurn | null {
  const answer = state.done?.content ?? state.content;
  const error = state.error;
  if (answer.trim().length === 0 && error === null) return null;
  return {
    prompt,
    answer,
    model: state.done?.model ?? fallbackModel,
    error,
  };
}

/** At least one pane must know its model, or the request would go out bare. */
function canCompare(selection: ModelSelection | null): boolean {
  return selection !== null && selection.providerId !== "" && selection.model !== "";
}

/** A model that exists but cannot be chatted with is not a choice. */
export function selectableModels(models: readonly AvailableModel[]): AvailableModel[] {
  return models.filter(isSelectableModel);
}

/**
 * The chord that opens the comparison from the chat. Ctrl+Shift+M on every
 * platform except the Mac, where the command key is the one people reach for —
 * the same split the rest of the product uses.
 */
export function isCompareShortcut(
  event: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
): boolean {
  // `code` is the physical key, so the chord works on a layout where M is
  // elsewhere; `key` covers the synthetic events that carry no code.
  const isM = event.code === "KeyM" || event.key.toLowerCase() === "m";
  return isM && event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey;
}

/** Mac keyboards are the ones without a Ctrl to reach for. */
export function isMacPlatform(userAgent: string): boolean {
  return /Mac|iPhone|iPad/i.test(userAgent);
}

/** How the shortcut is written where it is advertised. */
export function shortcutLabel(isMac: boolean): string {
  return isMac ? "⌘⇧M" : "Ctrl+Shift+M";
}

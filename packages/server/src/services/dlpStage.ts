// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 (DLP-01, D-03): closed stage vocabulary for the chat DLP turn
 * path. Every inline DLP site in routes/chat.ts tags a throw with one of the
 * values below so the outer chat catch can log metadata-only `stage` + the
 * requestId/boundary posture and identify the faulty step.
 *
 * Leaf purity: no imports, no I/O, no clock, no logger. The tag lives in a
 * module-level WeakMap keyed by the thrown object/function; it is never
 * serialized to clients and never mutates the error itself.
 *
 * `withDlpStage` / `runDlpStage` tag the thrown value and rethrow it
 * unchanged. Primitive (non-object) throws cannot be tagged: `getDlpStage`
 * returns undefined and `stageOfError` falls back to "agent".
 */

export const CHAT_DLP_STAGES = [
  "dlp.inlet",
  "dlp.scanner",
  "dlp.vault",
  "dlp.recompose",
  "agent",
] as const;

export type ChatDlpStage = (typeof CHAT_DLP_STAGES)[number];

const stageTags = new WeakMap<object, ChatDlpStage>();

function isTagworthy(value: unknown): value is object {
  return (
    (typeof value === "object" && value !== null) || typeof value === "function"
  );
}

/** Tag an object/function thrown value with its stage and return it as-is. */
export function tagDlpStage<T>(stage: ChatDlpStage, err: T): T {
  if (isTagworthy(err)) {
    stageTags.set(err, stage);
  }
  return err;
}

/** The stage tagged on `err`, or undefined when untagged / non-object. */
export function getDlpStage(err: unknown): ChatDlpStage | undefined {
  if (!isTagworthy(err)) return undefined;
  return stageTags.get(err);
}

/** The stage for a catch log: the tagged stage or the "agent" default. */
export function stageOfError(err: unknown): ChatDlpStage {
  return getDlpStage(err) ?? "agent";
}

/** Await `fn`; on rejection tag the thrown error and rethrow it unchanged. */
export async function withDlpStage<T>(
  stage: ChatDlpStage,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    throw tagDlpStage(stage, err);
  }
}

/** Run `fn`; on throw tag the thrown error and rethrow it unchanged. */
export function runDlpStage<T>(stage: ChatDlpStage, fn: () => T): T {
  try {
    return fn();
  } catch (err: unknown) {
    throw tagDlpStage(stage, err);
  }
}

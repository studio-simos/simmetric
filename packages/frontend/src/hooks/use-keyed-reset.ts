// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";

/**
 * Runs `reset` while rendering the transition to a new `key`, which is React's
 * own answer to "this state belongs to a different entity": the reset happens
 * before the render that shows the new key, instead of one render later from an
 * effect, and nothing stale is ever painted.
 *
 * `runOnMount` also applies it on the first render — for state that has to be
 * read from storage or from props before anything can be shown.
 *
 * `reset` must only set state of the component calling this hook.
 */
export function useKeyedReset(
  key: string,
  reset: () => void,
  options: { runOnMount?: boolean } = {},
): void {
  const [previous, setPrevious] = useState<string | null>(options.runOnMount ? null : key);
  if (previous !== key) {
    setPrevious(key);
    reset();
  }
}

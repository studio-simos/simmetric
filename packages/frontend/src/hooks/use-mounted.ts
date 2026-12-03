// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useSyncExternalStore } from "react";

/** No external system to subscribe to: the value never changes after mount. */
const subscribe = () => () => {};

/**
 * `false` on the server and on hydration; `true` once the client owns the
 * render. Expressed as an external store so nothing is set from an effect —
 * subscribing to "the browser exists" is exactly what this hook asks.
 */
export function useMounted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}

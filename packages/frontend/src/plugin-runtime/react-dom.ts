// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Plugin runtime facade — react-dom (Phase 241 PLG-02).
//
// Only the two react-dom members a plugin UI unit needs are published: portals
// and synchronous flushing. Both resolve through the host's shared React chunk,
// so plugin and app share the same reconciler.
//
// `@public` (knip): consumed by plugin chunks at runtime, never in-repo.
/** @public */
export { createPortal, flushSync } from "react-dom";

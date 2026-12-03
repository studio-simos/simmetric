// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Plugin runtime facade — react-dom/client (Phase 241 PLG-02).
//
// Root creation for a plugin that needs its own mounting point. The facade is
// a chunk of the host build, so the root it creates is reconciled by the same
// React instance the application uses.
//
// `@public` (knip): consumed by plugin chunks at runtime, never in-repo.
/** @public */
export { createRoot, hydrateRoot } from "react-dom/client";

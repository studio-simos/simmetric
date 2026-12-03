// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Plugin runtime facade — react/jsx-runtime (Phase 241 PLG-02).
//
// The automatic JSX runtime every host component already compiles to. The
// facade is a chunk of the same build, so it re-exports the single shared
// React chunk rather than a second copy.
//
// `Fragment` is re-exported from `react` rather than from `react/jsx-runtime`
// on purpose: in React 19 the JSX runtime is a STANDALONE CJS core that does
// not require `react`, so a facade sourcing all three names from it would have
// no path to the shared React chunk and the "one React instance" closure proof
// could not cover this facade. `Fragment` is the same symbol in both modules
// (`Symbol.for("react.fragment")`), so the surface is unchanged.
//
// `@public` (knip): consumed by plugin chunks at runtime, never in-repo.
/** @public */
export { Fragment } from "react";

/** @public */
export { jsx, jsxs } from "react/jsx-runtime";

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The widget admin surface used to live at `/widget`, which the dev/preview
 * proxy sends to the widget service (see `src/lib/dev-proxy.ts`). The pages now
 * live at `/widgets`, on the app origin; this route only keeps old links and
 * bookmarks working.
 */
export const Route = createFileRoute("/widget")({
  beforeLoad: () => {
    throw redirect({ to: "/widgets" });
  },
});

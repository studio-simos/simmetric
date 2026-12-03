// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { WidgetsPage } from "@/components/widgets/widgets-page";

export const Route = createFileRoute("/widgets")({
  head: () => pageMeta("routeMeta.widget.title", "routeMeta.widget.description"),
  component: WidgetsRoute,
});

function WidgetsRoute() {
  return <WidgetsPage />;
}

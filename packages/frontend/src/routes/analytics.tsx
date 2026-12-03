// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";

import { AnalyticsGate } from "@/components/analytics/analytics-gate";
import { AnalyticsPage } from "@/components/analytics/analytics-page";
import { pageMeta } from "@/lib/page-meta";

export const Route = createFileRoute("/analytics")({
  head: () => pageMeta("routeMeta.analytics.title", "routeMeta.analytics.description"),
  component: AnalyticsRoute,
});

function AnalyticsRoute() {
  return (
    <AnalyticsGate>
      <AnalyticsPage />
    </AnalyticsGate>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { WidgetFormPage } from "@/components/widgets/widget-form-page";

export const Route = createFileRoute("/widgets_/$widgetId/edit")({
  head: () => pageMeta("routeMeta.widgetEdit.title", "routeMeta.widgetEdit.description"),
  component: WidgetEditRoute,
});

function WidgetEditRoute() {
  const { widgetId } = Route.useParams();
  return <WidgetFormPage widgetId={widgetId} />;
}

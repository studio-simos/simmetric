// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { SynthesisRunDetail } from "@/components/knowledge/synthesis-run-detail";

export const Route = createFileRoute("/synthesis/$runId")({
  head: () => pageMeta("routeMeta.synthesisRun.title", "routeMeta.synthesisRun.description"),
  component: SynthesisRunRoute,
});

function SynthesisRunRoute() {
  const { runId } = Route.useParams();
  return <SynthesisRunDetail runId={runId} />;
}

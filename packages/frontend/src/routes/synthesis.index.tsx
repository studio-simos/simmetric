// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { SynthesisPage } from "@/components/knowledge/synthesis-page";

export const Route = createFileRoute("/synthesis/")({
  head: () => pageMeta("routeMeta.synthesis.title", "routeMeta.synthesis.description"),
  component: SynthesisIndexRoute,
});

function SynthesisIndexRoute() {
  return <SynthesisPage />;
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";

import { MarketplaceCreatePage } from "@/components/marketplace/marketplace-create-page";
import { pageMeta } from "@/lib/page-meta";

export const Route = createFileRoute("/mcp-marketplace_/new")({
  head: () => pageMeta("routeMeta.marketplaceNew.title", "routeMeta.marketplaceNew.description"),
  component: MarketplaceCreatePage,
});

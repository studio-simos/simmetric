// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { ChatsOverviewPage } from "@/components/chat/chats-overview-page";

export const Route = createFileRoute("/chats")({
  head: () => pageMeta("routeMeta.chats.title", "routeMeta.chats.description"),
  component: ChatsRoute,
});

function ChatsRoute() {
  return <ChatsOverviewPage />;
}

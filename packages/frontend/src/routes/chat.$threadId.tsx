// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";

import { ChatView } from "@/components/chat/chat-view";
import { appName } from "@/lib/app-name";
import { requestT } from "@/lib/request-i18n";

export const Route = createFileRoute("/chat/$threadId")({
  head: () => {
    const app = appName();
    const title = requestT("chat.meta.threadTitle", { app });
    const description = requestT("chat.meta.threadDescription", { app });
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: ChatRoute,
});

function ChatRoute() {
  const { threadId } = Route.useParams();
  return <ChatView key={threadId} threadId={threadId} />;
}

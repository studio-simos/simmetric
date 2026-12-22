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
  // D-08 (SEARCH-03): optional deep-link target `?message=<messageId>`. An
  // empty or non-string value collapses to `undefined` so existing
  // `/chat/$threadId` links open the chat exactly as before.
  validateSearch: (search: Record<string, unknown>): { message?: string | undefined } => {
    const message = search["message"];
    return {
      message: typeof message === "string" && message.length > 0 ? message : undefined,
    };
  },
  component: ChatRoute,
});

function ChatRoute() {
  const { threadId } = Route.useParams();
  const { message } = Route.useSearch();
  return (
    <ChatView
      key={threadId}
      threadId={threadId}
      {...(message !== undefined ? { messageId: message } : {})}
    />
  );
}

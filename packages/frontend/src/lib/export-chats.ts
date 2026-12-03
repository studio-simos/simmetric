// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { appName } from "./app-name";
import type { LocalChatThread as ChatThread } from "./chat-types";
import { i18n } from "@/i18n";

const pad = (n: number): string => String(n).padStart(2, "0");

/** Formats a timestamp as DD/MM/YYYY HH:mm. */
export const formatDateTime = (ts: number): string => {
  const d = new Date(ts);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Builds a readable Markdown export of all conversations. */
const chatsToMarkdown = (threads: ChatThread[]): string =>
  threads
    .map((t) => {
      const body = t.messages
        .map(
          (m) =>
            `**${m.role === "user" ? i18n.t("chats.export.you") : appName()}** · ${formatDateTime(m.createdAt)}\n\n${m.content}`,
        )
        .join("\n\n---\n\n");
      return `# ${t.title}\n\n_${formatDateTime(t.createdAt)}_\n\n${body}`;
    })
    .join("\n\n\n");

export const exportFileName = (ts: number, ext: "md" | "json"): string => {
  const d = new Date(ts);
  return `simmetric-chat-${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}.${ext}`;
};

const downloadText = (content: string, filename: string, type: string): void => {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};

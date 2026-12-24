// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import type { Components } from "react-markdown";

import { ChatSecretChip, useChatSecretContext } from "./chat-secret-chip";
import { CodeBlock } from "./code-block";

/**
 * Inline code resolves a revealable placeholder token into the transient
 * secret chip when rendered inside a message provider; outside a provider
 * (wiki pages, document previews) the rendering stays byte-identical.
 */
function MarkdownCode({
  className,
  children,
}: {
  className?: string | undefined;
  children?: ReactNode | undefined;
}) {
  const context = useChatSecretContext();
  const match = /language-(\w+)/.exec(className ?? "");
  const text = String(children ?? "");
  if (!className && context && !text.includes("\n")) {
    const token = text.trim();
    if (context.revealable.has(token)) {
      const patternType = context.revealable.get(token);
      return (
        <ChatSecretChip
          workspaceId={context.workspaceId}
          chatId={context.chatId}
          messageId={context.messageId}
          placeholder={token}
          {...(patternType !== undefined ? { patternType } : {})}
          {...(context.resetKey !== undefined ? { resetKey: context.resetKey } : {})}
        />
      );
    }
  }
  if (match || text.includes("\n")) {
    return <CodeBlock code={text.replace(/\n$/, "")} language={match?.[1] ?? ""} />;
  }
  return <code>{children}</code>;
}

/**
 * Rendering rules shared by the chat transcript and the wiki pages. Kept in
 * its own module so `markdown.tsx` exports components only (fast refresh).
 */
export const markdownComponents: Components = {
  pre: ({ children }) => <>{children}</>,
  code: MarkdownCode,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-lg border">
      <table>{children}</table>
    </div>
  ),
};

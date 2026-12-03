// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Components } from "react-markdown";

import { CodeBlock } from "./code-block";

/**
 * Rendering rules shared by the chat transcript and the wiki pages. Kept in
 * its own module so `markdown.tsx` exports components only (fast refresh).
 */
export const markdownComponents: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const match = /language-(\w+)/.exec(className ?? "");
    const text = String(children ?? "");
    if (match || text.includes("\n")) {
      return <CodeBlock code={text.replace(/\n$/, "")} language={match?.[1] ?? ""} />;
    }
    return <code>{children}</code>;
  },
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

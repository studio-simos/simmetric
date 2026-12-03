// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo } from "preact/hooks";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import type { SourceCitation } from "../hooks/useWidgetChat";
import { t } from "../i18n";

interface MessageBubbleProps {
  role: "user" | "assistant" | "system";
  content: string;
  citations?: SourceCitation[];
  isStreaming?: boolean;
  avatarUrl: string | null;
  // 261020-gn7: suppression flag for CANNED replies — a fallback/"contact us"
  // string reuses the assistant bubble shape but is NOT AI-generated, so its
  // AI caption must never mount (the caption asserts about THIS content).
  suppressAiNote?: boolean;
}

// Lightweight markdown-it instance for the widget
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
});

export default function MessageBubble({ role, content, citations, isStreaming, avatarUrl, suppressAiNote }: MessageBubbleProps) {
  const renderedHtml = useMemo(() => {
    if (role === "user") return "";
    const rawHtml = md.render(content || "");
    return DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [
        "p", "br", "strong", "em", "a", "code", "pre",
        "ul", "ol", "li", "blockquote", "h1", "h2", "h3",
        "h4", "h5", "h6", "hr", "table", "thead", "tbody",
        "tr", "th", "td",
      ],
      ALLOWED_ATTR: ["href", "target", "rel", "class"],
    });
  }, [content, role]);

  if (role === "user") {
    return (
      <div
        className="max-w-[85%] px-3 py-2 rounded-xl text-sm text-white whitespace-pre-wrap break-words"
        style={{ backgroundColor: "var(--widget-primary)" }}
      >
        {content}
      </div>
    );
  }

  // Assistant/system messages: the bubble's text inset mirrors the user
  // bubble's right inset at the mirrored edge (131 UAT re-test). 20261014
  // widget-fix: the left gutter is 28px (MessageArea pl-7) so the hanging
  // avatar sits 12px from the panel edge instead of flush against it; the
  // avatar still hangs 16px over the bubble's top-left corner and the text
  // still starts exactly where the avatar ends.
  return (
    <div className="relative max-w-[85%] min-w-0">
      {avatarUrl && (
        <img
          src={avatarUrl}
          alt={t("messageBubble.assistantAlt")}
          className="w-7 h-7 rounded-full object-contain absolute -left-[16px] top-1 bg-card border border-[var(--widget-border)]"
        />
      )}
      <div className="px-3 py-2 rounded-xl text-sm bg-muted text-foreground break-words min-w-0">
        <div
          className="prose prose-sm max-w-none"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
        {isStreaming && <span className="streaming-cursor" />}
        {citations && citations.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {citations.map((citation, i) => (
              <a
                key={citation.documentId || i}
                href="#"
                onClick={(e) => e.preventDefault()}
                className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-semibold text-white leading-none cursor-default"
                style={{ backgroundColor: "var(--widget-primary)" }}
                title={citation.documentName}
              >
                {i + 1}
              </a>
            ))}
          </div>
        )}
        {/* 261020-gn7: AI-generation caption under every assistant response —
            the note is the response's OWN claim, so it mounts only on
            assistant bubbles, after the stream ends (never mid-stream, else
            it looks like content), and NOT on canned fallback replies
            (suppressAiNote — a "contact us" notice is not AI-generated).
            Credits-grade typography: text-[10px] muted, outside the prose
            div so markdown styles can't restyle the caption. */}
        {role === "assistant" && !isStreaming && !suppressAiNote && (
          <p className="m-0 mt-1.5 text-[10px] leading-tight text-muted-foreground/80">{t("message.aiNote")}</p>
        )}
      </div>
    </div>
  );
}
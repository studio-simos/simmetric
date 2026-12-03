// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { SourceCitation } from "@/lib/chat-types";
import { cn } from "@/lib/utils";

/**
 * Inline, expandable list of the sources behind an answer. Rows are
 * informational for now; opening the full citation panel arrives with the
 * right panel.
 */
export function ChatCitations({ sources }: { sources: SourceCitation[] }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const regionId = useId();

  if (sources.length === 0) return null;

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls={regionId}
        className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn("h-3.5 w-3.5 transition-transform duration-200", expanded && "rotate-90")}
        />
        <span>{t("chat.citations.toggle", { count: sources.length })}</span>
      </button>

      {expanded ? (
        <ul id={regionId} aria-label={t("chat.citations.label")} className="mt-1.5 space-y-1.5">
          {sources.map((source, index) => (
            <li
              key={`${source.documentId}-${index}`}
              className="flex items-start gap-2 rounded-lg border border-border bg-surface px-2 py-1.5"
            >
              <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary text-[12px] font-bold text-primary-foreground">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-foreground">
                  {source.documentName || t("chat.citations.untitled")}
                </span>
                <span className="mt-0.5 flex items-center gap-2">
                  {source.pageNumber ? (
                    <span className="text-[12px] text-muted-foreground">
                      {t("chat.citations.page", { n: source.pageNumber })}
                    </span>
                  ) : null}
                  {typeof source.score === "number" ? (
                    <span className="text-[12px] text-muted-foreground">
                      {(source.score * 100).toFixed(1)}%
                    </span>
                  ) : null}
                </span>
                {source.chunkText ? (
                  <span className="mt-0.5 line-clamp-2 block text-[12px] text-muted-foreground">
                    {source.chunkText}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

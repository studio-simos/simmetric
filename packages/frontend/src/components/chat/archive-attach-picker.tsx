// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 245 (D-05, D-10) — the archive-knowledge attachment surface.
 *
 * Presentational by contract: the composer owns `selectedIds`, the toggle and
 * the `/archives` query (`useArchives`); this module only renders the chips
 * row above the field and the single-level panel inside the knowledge popover.
 * It never fetches and never duplicates the selection state.
 *
 * `mode` selects the surface:
 * - "chips": the removable chips row. One wrapper per composer, rendered only
 *   while something is selected; chips follow `selectedIds` order, so an id
 *   whose archive row has not hydrated falls back to the truncated id.
 * - "panel": the popover body. Toggle rows with `aria-pressed`, three distinct
 *   loading / error / empty facts, and the max-reached notice.
 *
 * `selectedIds` is capped at `MAX_ATTACHED_ARCHIVES` (mirrors
 * `chatRequestSchema.attachedArchiveIds.max(5)`), so a selection that looks
 * valid can never fail on send.
 */

import { useRef } from "react";
import { Check, Inbox, Library, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import type { Archive } from "@/lib/archive-types";
import { MAX_ATTACHED_ARCHIVES } from "@/lib/chat-archive-storage";
import { cn } from "@/lib/utils";

export interface ArchiveAttachPickerProps {
  /** The only selection source; owned by the composer. */
  selectedIds: string[];
  onToggle: (id: string) => void;
  /** Rows from `useArchives`; the picker never fetches them itself. */
  archives: readonly Archive[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  /** Defaults to MAX_ATTACHED_ARCHIVES (5), the wire cap. */
  max?: number;
  mode: "chips" | "panel";
  /** Chip removal focus target of last resort (the composer textarea). */
  onFocusFallback?: () => void;
}

interface ArchiveChipProps {
  name: string;
  onRemove: () => void;
  /** Exposes the remove button so a deletion can move focus to a neighbour. */
  buttonRef?: (node: HTMLButtonElement | null) => void;
}

/** Mirrors `AttachmentChip`'s layout with a `Library` identity mark. */
function ArchiveChip({ name, onRemove, buttonRef }: ArchiveChipProps) {
  const { t } = useTranslation();

  return (
    <div className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-xl border bg-surface px-2 py-1 text-xs">
      <Library className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-foreground" title={name}>
        {name}
      </span>
      <button
        ref={buttonRef}
        type="button"
        aria-label={t("chat.knowledge.remove")}
        onClick={onRemove}
        className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ArchiveAttachPicker({
  selectedIds,
  onToggle,
  archives,
  loading = false,
  error = false,
  onRetry,
  max = MAX_ATTACHED_ARCHIVES,
  mode,
  onFocusFallback,
}: ArchiveAttachPickerProps) {
  const { t } = useTranslation();
  const maxReached = selectedIds.length >= max;
  /** Remove buttons, so a deletion can move focus to a surviving neighbour. */
  const removeButtonRefs = useRef(new Map<string, HTMLButtonElement>());

  const nameOf = (id: string): string => archives.find((archive) => archive.id === id)?.name ?? id;

  if (mode === "chips") {
    if (selectedIds.length === 0) return null;

    return (
      <div data-testid="archive-attach-picker" className="flex min-w-0 flex-wrap items-center gap-2">
        {selectedIds.map((id) => (
          <ArchiveChip
            key={id}
            name={nameOf(id)}
            buttonRef={(node) => {
              if (node) removeButtonRefs.current.set(id, node);
              else removeButtonRefs.current.delete(id);
            }}
            onRemove={() => {
              // Move focus BEFORE the clicked button unmounts: the next (or
              // previous) remove button survives the re-render, and when this
              // was the last chip the composer textarea is the fallback.
              const index = selectedIds.indexOf(id);
              const neighbour = selectedIds[index + 1] ?? selectedIds[index - 1] ?? null;
              if (neighbour) {
                removeButtonRefs.current.get(neighbour)?.focus();
              } else {
                onFocusFallback?.();
              }
              onToggle(id);
            }}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      data-testid="archive-attach-picker-panel"
      role="group"
      aria-label={t("chat.knowledge.title")}
      className="max-h-64 overflow-y-auto p-1"
    >
      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
        {t("chat.knowledge.title")}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          <span>{t("chat.knowledge.loading")}</span>
        </div>
      ) : error ? (
        <div role="alert" className="flex items-center gap-2 px-2 py-3">
          <span className="text-sm text-muted-foreground">{t("chat.knowledge.loadError")}</span>
          {onRetry ? (
            <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          ) : null}
        </div>
      ) : archives.length === 0 ? (
        <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
          <Inbox className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("chat.knowledge.empty")}</span>
        </div>
      ) : (
        <div className="flex flex-col">
          {archives.map((archive) => {
            const isSelected = selectedIds.includes(archive.id);
            const disabled = !isSelected && maxReached;
            return (
              <button
                key={archive.id}
                type="button"
                aria-pressed={isSelected}
                disabled={disabled}
                onClick={() => {
                  if (!disabled) onToggle(archive.id);
                }}
                className={cn(
                  "flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors",
                  disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-accent",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-transparent",
                  )}
                >
                  {isSelected ? <Check className="h-3 w-3" /> : null}
                </span>
                <Library className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate" title={archive.name}>
                    {archive.name}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t("chat.knowledge.pageCount", { count: archive.pageCount })}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      {maxReached ? (
        <div role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
          {t("chat.knowledge.maxReached", { max })}
        </div>
      ) : null}
    </div>
  );
}

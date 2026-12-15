// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 245 (D-07, D-08) — the `/` skills palette.
 *
 * Presentational by contract: the composer owns `open`, the typed `query` and
 * the highlighted row, keeps DOM focus on its textarea and handles the
 * keyboard. This component only filters, renders and reports. Selecting a row
 * calls `onSelect(slug)` so the parent inserts `/<slug> ` into the field — it
 * never sends.
 *
 * `builtin` skills are not rendered at all (D-08): their slugs cannot resolve
 * over the `skillCall` transport, so the legacy disabled "model tools" group is
 * deliberately not ported.
 */
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** One palette row of the invocable set (custom ∪ accessible, enabled). */
export interface SkillsPaletteItem {
  slug: string;
  name: string;
  description: string;
}

/** D-07: at most ten rendered rows; the list scrolls if that is ever exceeded. */
export const SKILLS_PALETTE_MAX_ROWS = 10;

/** Stable default so an omitted prop does not allocate a new array per render. */
const EMPTY_PROVIDER_LIST: readonly string[] = [];

export interface SkillsPaletteProps {
  /** Owned by the composer's derived open rule — this component never sets it. */
  open: boolean;
  /** The composer textarea's current value; drives the filter. */
  query: string;
  items: readonly SkillsPaletteItem[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  /** Index of the highlighted row, owned by the composer. */
  highlightIndex: number;
  onHighlightChange: (index: number) => void;
  /** Insert `/<slug> ` into the composer — never sends. */
  onSelect: (slug: string) => void;
  onClose: () => void;
  /** Phase 270 (D-11/D-13): OAuth providers whose connector skills are hidden. */
  hiddenConnectorProviders?: readonly string[];
  listId: string;
  optionIdPrefix: string;
}

export function SkillsPalette({
  open,
  query,
  items,
  loading = false,
  error = false,
  onRetry,
  highlightIndex,
  onHighlightChange,
  onSelect,
  onClose,
  hiddenConnectorProviders = EMPTY_PROVIDER_LIST,
  listId,
  optionIdPrefix,
}: SkillsPaletteProps) {
  const { t } = useTranslation();

  // The palette query is the typed text minus the leading "/" (the slug being
  // typed). Case-insensitive substring match across slug, name and description.
  const paletteQuery = query.startsWith("/") ? query.slice(1) : query;
  const filtered = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (s) =>
        s.slug.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [items, paletteQuery]);

  const capped = filtered.slice(0, SKILLS_PALETTE_MAX_ROWS);

  // Escape closes the palette and keeps the field contents. The listener is on
  // the document because focus stays in the composer's textarea (the palette
  // never steals it), so key events never bubble through this subtree.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [open, onClose]);

  // Space-disambiguation (ported from the legacy composer): a space typed after
  // a complete slug means the user is writing arguments, so the palette closes.
  // The composer enforces the same rule on its derived open state; mirrors are
  // idempotent, and this one keeps the contract pinned on the palette itself.
  useEffect(() => {
    if (!open) return;
    if (/^\/[a-z0-9-]+\s/.test(query)) onClose();
  }, [open, query, onClose]);

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      {/* Positioning-only anchor: a zero-size element the composer places
          against the field. Radix tracks it and returns focus to it on close.
          `bottom-11` (44px) is the action bar's top edge — panel `p-2` (8px)
          plus the 36px bar — so `side="top"` rests the palette above the bar
          instead of across the send button (UI-SPEC §Layout). */}
      <PopoverAnchor className="absolute inset-x-3 bottom-11 h-0" />
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="w-[420px] max-w-[90vw] p-0"
      >
        {loading ? (
          <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
            {t("chat.skillsPalette.loading")}
          </p>
        ) : error ? (
          <div role="status" className="flex items-center gap-2 px-4 py-3">
            <span className="text-sm text-muted-foreground">
              {t("chat.skillsPalette.loadError")}
            </span>
            {onRetry ? (
              <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
                {t("common.retry")}
              </Button>
            ) : null}
          </div>
        ) : (
          <div
            role="listbox"
            id={listId}
            aria-label={t("chat.skillsPalette.listLabel")}
            className="max-h-[400px] overflow-y-auto"
          >
            {capped.length === 0 ? (
              <div data-testid="skills-palette-empty" className="px-4 py-6 text-center text-sm">
                <span className="block text-muted-foreground">
                  {t("chat.skillsPalette.empty")}
                </span>
                <Link
                  to="/skills"
                  className="mt-1 inline-block text-sm text-primary underline"
                  onClick={() => onClose()}
                >
                  {t("chat.skillsPalette.manageLink")}
                </Link>
              </div>
            ) : (
              capped.map((skill, index) => (
                <div
                  key={skill.slug}
                  id={`${optionIdPrefix}${skill.slug}`}
                  role="option"
                  aria-selected={index === highlightIndex}
                  data-testid={`skills-palette-item-${skill.slug}`}
                  onMouseEnter={() => onHighlightChange(index)}
                  onClick={() => {
                    onSelect(skill.slug);
                    onClose();
                  }}
                  className={cn(
                    "flex min-h-10 cursor-pointer items-center gap-2 overflow-hidden px-2 py-2 text-sm whitespace-nowrap hover:bg-accent",
                    index === highlightIndex && "bg-accent",
                  )}
                >
                  <span className="shrink-0 font-mono text-primary">/{skill.slug}</span>
                  <span className="truncate">{skill.name}</span>
                  {skill.description.trim() !== "" ? (
                    <span className="ml-auto max-w-[40%] truncate text-xs text-muted-foreground">
                      {skill.description}
                    </span>
                  ) : null}
                </div>
              ))
            )}
          </div>
        )}
        {hiddenConnectorProviders.length > 0 ? (
          <div
            role="status"
            className="border-t px-4 py-2 text-xs text-muted-foreground"
          >
            <span>{t("chat.skillsPalette.connectorHidden")}</span>{" "}
            <Link
              to="/mcp-connections"
              className="font-medium text-primary underline underline-offset-2"
              onClick={() => onClose()}
            >
              {t("chat.skillsPalette.connectorHiddenCta")}
            </Link>
          </div>
        ) : null}
        <div className="flex items-center justify-between border-t px-4 py-2">
          <span className="text-xs text-muted-foreground">{t("chat.skillsPalette.hint")}</span>
          <Link
            to="/skills"
            className="text-xs text-muted-foreground underline hover:text-foreground"
            onClick={() => onClose()}
          >
            {t("chat.skillsPalette.manageLink")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

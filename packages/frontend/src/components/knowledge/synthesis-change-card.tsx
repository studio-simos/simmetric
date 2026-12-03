// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Markdown } from "@/components/chat/markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SynthesisChange } from "@/lib/synthesis-types";

export function SynthesisChangeCard({
  change,
  selected,
  onToggle,
  disabled,
  selectable = true,
}: {
  change: SynthesisChange;
  selected: boolean;
  onToggle: (selected: boolean) => void;
  disabled: boolean;
  selectable?: boolean;
}) {
  const { t } = useTranslation();
  // Collapsed by default: a run's preview can be large, and rendering every
  // proposed body at once costs more than it informs.
  const [expanded, setExpanded] = useState(false);
  const [showProposed, setShowProposed] = useState(true);

  return (
    <Card data-testid={`change-${change.pageSlug}`}>
      <CardHeader className="flex flex-row items-start gap-3">
        {selectable ? (
          <input
            type="checkbox"
            className="mt-1 h-4 w-4"
            aria-label={t("knowledge.synthesis.detail.select", { title: change.title })}
            checked={selected}
            disabled={disabled}
            onChange={(event) => onToggle(event.target.checked)}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <CardTitle className="text-base">{change.title}</CardTitle>
          <p className="text-xs text-muted-foreground">{change.pageSlug}</p>
        </div>
        <Badge variant="secondary">{t(`knowledge.synthesis.detail.action.${change.action}`)}</Badge>
        <Badge variant="outline">
          {t(`knowledge.synthesis.detail.confidence.${change.confidence}`)}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded
            ? t("knowledge.synthesis.detail.hideContent")
            : t("knowledge.synthesis.detail.showContent")}
        </Button>

        {expanded ? (
          <>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={showProposed ? "ghost" : "secondary"}
                onClick={() => setShowProposed(false)}
              >
                {t("knowledge.synthesis.detail.current")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={showProposed ? "secondary" : "ghost"}
                onClick={() => setShowProposed(true)}
              >
                {t("knowledge.synthesis.detail.proposed")}
              </Button>
            </div>

            {showProposed ? (
              <Markdown content={change.proposedContent} />
            ) : change.currentContent ? (
              <Markdown content={change.currentContent} />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("knowledge.synthesis.detail.noCurrent")}
              </p>
            )}
          </>
        ) : null}

        {change.sources.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("knowledge.synthesis.detail.sources")}:{" "}
            {change.sources.map((source) => source.fileName).join(", ")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

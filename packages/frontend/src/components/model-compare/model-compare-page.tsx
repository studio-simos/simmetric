// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { useComparePane } from "@/hooks/use-compare-pane";
import { useMounted } from "@/hooks/use-mounted";
import type { ModelSelection } from "@/lib/available-models";
import { readActiveModel } from "@/lib/model-preference";
import {
  COMPARE_PANES,
  compareTargets,
  initialPaneSelection,
  selectableModels,
  type ComparePaneId,
} from "@/lib/model-compare";
import { cn } from "@/lib/utils";
import { useAvailableModels } from "@/queries/use-available-models";
import { useWorkspaces } from "@/queries/use-workspaces";
import { CompareInput } from "./compare-input";
import { ComparePaneView } from "./compare-pane";

/**
 * The same question, two models, side by side.
 *
 * Each pane is a real conversation on the server — the model of a chat is
 * fixed at creation, so the only honest way to compare models is two chats —
 * and the workspace is the one already selected in the sidebar, so the
 * comparison answers with the same knowledge base the chat would.
 */
export function ModelComparePage() {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaces();
  const { workspaceId } = useCurrentWorkspace(workspacesQuery.data);
  const modelsQuery = useAvailableModels();
  const { refetch: refetchModels } = modelsQuery;
  // D-04: background refetch on mount without clearing cached data; the shared
  // hook defaults stay unchanged (`refetch` identity is stable).
  useEffect(() => {
    void refetchModels();
  }, [refetchModels]);
  const models = useMemo(() => selectableModels(modelsQuery.data ?? []), [modelsQuery.data]);
  const modelsLoadError = modelsQuery.isError && modelsQuery.data === undefined;

  // Both sides start on the model the user last chose: the page must not
  // invent a comparison between two models nobody asked about. D-03/D-04: the
  // browser preference is read only after mount; until then the panes use the
  // deterministic catalog default so SSR and hydration agree.
  const mounted = useMounted();
  const [userPreference, setUserPreference] = useState<ModelSelection | null>(null);
  useEffect(() => {
    if (!mounted) return;
    setUserPreference(readActiveModel());
  }, [mounted]);
  const initialSelection = useMemo(
    () => initialPaneSelection(models, userPreference),
    [models, userPreference],
  );

  const paneA = useComparePane(workspaceId, initialSelection);
  const paneB = useComparePane(workspaceId, initialSelection);
  const panes: Record<ComparePaneId, typeof paneA> = { A: paneA, B: paneB };

  const [activePane, setActivePane] = useState<ComparePaneId>("A");
  const [sendToOne, setSendToOne] = useState(false);
  const [draft, setDraft] = useState("");

  const streaming = paneA.streaming || paneB.streaming;

  const workspaceName =
    workspacesQuery.data?.find((workspace) => workspace.id === workspaceId)?.name ?? null;

  const blockedReason =
    workspaceId === null
      ? t("modelCompare.noWorkspace")
      : modelsLoadError
        ? t("modelCompare.modelsError")
        : !modelsQuery.isLoading && models.length === 0
          ? t("modelCompare.noModels")
          : paneA.model === null || paneB.model === null
            ? t("modelCompare.modelRequired")
            : null;

  const send = () => {
    const text = draft.trim();
    if (text.length === 0) return;
    for (const id of compareTargets(sendToOne, activePane)) panes[id].send(text);
    setDraft("");
  };

  const stopBoth = () => {
    paneA.stop();
    paneB.stop();
  };

  return (
    <div className="flex h-dvh min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("modelCompare.title") }]} />
        <PageActions />
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-3 px-3 pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <p className="text-sm text-muted-foreground">{t("modelCompare.subtitle")}</p>
          {workspaceName !== null ? (
            <p className="text-xs text-muted-foreground">
              {t("modelCompare.workspace", { name: workspaceName })}
            </p>
          ) : null}
        </div>

        {/* Below md only one column fits: the tabs pick which one is visible. */}
        <div className="flex gap-1 rounded-lg bg-muted p-1 md:hidden" role="tablist">
          {COMPARE_PANES.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activePane === id}
              onClick={() => setActivePane(id)}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                activePane === id
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground",
              )}
            >
              {t(`modelCompare.pane.${id.toLowerCase()}`)}
            </button>
          ))}
        </div>

        <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-2">
          {COMPARE_PANES.map((id) => (
            <div
              key={id}
              className={cn("flex min-h-0 flex-col", activePane !== id && "hidden md:flex")}
            >
              <ComparePaneView
                id={id}
                pane={panes[id]}
                models={models}
                modelsLoading={modelsQuery.isLoading}
                modelsError={modelsLoadError}
                onRetryModels={() => void modelsQuery.refetch()}
              />
            </div>
          ))}
        </div>

        <CompareInput
          draft={draft}
          onDraftChange={setDraft}
          onSend={send}
          onStop={stopBoth}
          streaming={streaming}
          sendToOne={sendToOne}
          onToggleSendToOne={() => setSendToOne((previous) => !previous)}
          activePane={activePane}
          blockedReason={blockedReason}
        />

        <p className="text-center text-xs text-muted-foreground">{t("chat.aiDisclaimer")}</p>
      </div>
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiDelete, apiGet, apiPost, apiPut, type ApiError } from "@/lib/api";
import { normalizeWidgetSummaries, type WidgetListRead } from "@/lib/widgets-normalize";
import {
  buildWidgetCreateBody,
  buildWidgetUpdateBody,
  normalizeWidgetDetail,
  normalizeWidgetWorkspaceIds,
  type WidgetDetail,
  type WidgetFormState,
} from "@/lib/widgets-detail";
import { queryKeys } from "@/lib/query-keys";

/**
 * Thrown inside the query functions when the reply parsed but its shape did
 * not survive normalization. Exported so the pages can tell "the payload was
 * unreadable" apart from "the request failed" without matching prose.
 */
export const WIDGET_UNREADABLE_ERROR = "unreadable_widget";

/**
 * `GET /widgets` is the one widget route that is not license-gated: every
 * non-GET answers 402 without `widget_enabled`. The list is permission-aware
 * (a non-admin sees only their own or granted widgets), which is why the panel
 * gates on `admin:settings` and passes `enabled` down.
 */
export function useWidgets(enabled = true) {
  return useQuery<WidgetListRead | null, ApiError>({
    queryKey: queryKeys.widgets.list,
    queryFn: async () => normalizeWidgetSummaries(await apiGet<unknown>("/widgets")),
    enabled,
    staleTime: 30_000,
  });
}

/** One widget, re-read when the edit dialog opens: the list slice is thinner. */
export function useWidgetDetail(widgetId: string | null, enabled = true) {
  // `Error`, not `ApiError`: a successful request whose payload did not
  // normalize throws a plain Error, and the page must tell that apart from an
  // HTTP failure. `ApiError` extends Error, so both stay representable.
  return useQuery<WidgetDetail, Error>({
    queryKey: queryKeys.widgets.detail(widgetId ?? ""),
    queryFn: async () => {
      const detail = normalizeWidgetDetail(await apiGet<unknown>(`/widgets/${widgetId ?? ""}`));
      if (!detail) throw new Error(WIDGET_UNREADABLE_ERROR);
      return detail;
    },
    enabled: enabled && widgetId !== null,
    staleTime: 0,
  });
}

function useWidgetMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation<unknown, ApiError, TInput>({
    mutationFn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["widgets"] });
    },
  });
}

export function useCreateWidget() {
  return useWidgetMutation<{ form: WidgetFormState; includeCredits: boolean }>(
    ({ form, includeCredits }) =>
      apiPost<unknown>("/widgets", buildWidgetCreateBody(form, includeCredits)),
  );
}

export function useUpdateWidget() {
  return useWidgetMutation<{
    widgetId: string;
    form: WidgetFormState;
    isActive: boolean;
    includeCredits: boolean;
  }>(({ widgetId, form, isActive, includeCredits }) =>
    apiPut<unknown>(`/widgets/${widgetId}`, buildWidgetUpdateBody(form, isActive, includeCredits)),
  );
}

export function useDeleteWidget() {
  return useWidgetMutation<{ widgetId: string }>(({ widgetId }) =>
    apiDelete<unknown>(`/widgets/${widgetId}`),
  );
}

/** The workspace whitelist of one widget; the dialog edits it as a set. */
export function useWidgetWorkspaces(widgetId: string | null, enabled = true) {
  return useQuery<string[], ApiError>({
    queryKey: queryKeys.widgets.workspaces(widgetId ?? ""),
    queryFn: async () => {
      const ids = normalizeWidgetWorkspaceIds(
        await apiGet<unknown>(`/widgets/${widgetId ?? ""}/workspaces`),
      );
      if (!ids) throw new Error(WIDGET_UNREADABLE_ERROR);
      return ids;
    },
    enabled: enabled && widgetId !== null,
    staleTime: 0,
  });
}

export function useSetWidgetWorkspaces() {
  return useWidgetMutation<{ widgetId: string; workspaceIds: string[] }>(
    ({ widgetId, workspaceIds }) =>
      apiPut<unknown>(`/widgets/${widgetId}/workspaces`, { workspaceIds }),
  );
}

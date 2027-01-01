// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { ApiError } from "@/lib/api";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import {
  EMPTY_WIDGET_FORM,
  formFromWidgetDetail,
  formProblem,
  type FormProblem,
  type WidgetFormState,
} from "@/lib/widgets-detail";
import { useMe } from "@/queries/use-auth";
import { useLicenseGate } from "@/hooks/use-license-gate";
import { LicenseOffNotice } from "@/components/settings/license-off-notice";
import {
  useCreateWidget,
  useUpdateWidget,
  useWidgetDetail,
  WIDGET_UNREADABLE_ERROR,
} from "@/queries/use-widgets";
import { WidgetContactsTab } from "./widget-tab-contacts";
import { WidgetCreditsTab } from "./widget-tab-credits";
import { WidgetEmbedTab } from "./widget-tab-embed";
import { WidgetGeneralTab } from "./widget-tab-general";
import { WidgetLimitsTab } from "./widget-tab-limits";
import { WidgetLocalizationTab } from "./widget-tab-localization";
import { WidgetOpeningTab } from "./widget-tab-opening";
import { WidgetQuestionsTab } from "./widget-tab-questions";

const MANAGE_PERMISSION = "widget:manage";

const TABS = [
  "generale",
  "apertura",
  "limiti",
  "contatti",
  "lingue",
  "domande",
  "crediti",
  "embed",
] as const;

type FormTab = (typeof TABS)[number];

/** Which tab owns a blocking field, so the error can say where to fix it. */
const PROBLEM_TAB: Record<Exclude<FormProblem, null>, FormTab> = {
  name: "generale",
  color: "generale",
  logoUrl: "generale",
  avatarUrl: "generale",
  delay: "apertura",
  cooldown: "apertura",
  sessionLimit: "limiti",
  rateLimit: "limiti",
  chatMemory: "limiti",
  leadTimeout: "contatti",
  privacyUrl: "contatti",
  contactFormUrl: "contatti",
  contactBookingUrl: "contatti",
  contactCustomUrl: "contatti",
  contactEmail: "contatti",
};

function failureKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 402) return "widgets.form.licenseOff";
    if (error.status === 403) return "widgets.form.forbidden";
    if (error.status === 409) return "widgets.form.limit";
    if (error.status === 400) return "widgets.form.rejected";
  }
  return "widgets.form.failed";
}

/**
 * Create and edit a widget. This used to be a dialog owned by the list page;
 * the eight tabs, the blocking-field map, validation and the submit bodies are
 * unchanged, only the frame is a page.
 *
 * Edit reads the widget from `GET /widgets/:id` and keeps four states apart:
 * loading, an HTTP error, an unreadable/absent payload and "not found" (404).
 * Both routes require `widget:manage`; without it the page shows the same hint
 * the list uses. The credits tab stays admin-only (`admin:settings`).
 */
export function WidgetFormPage({ widgetId }: { widgetId?: string }): ReactNode {
  const { t } = useTranslation();
  const reach = useBreadcrumbReachability();
  const navigate = useNavigate();
  const me = useMe();
  const isEdit = widgetId !== undefined;

  const permissions = me.data?.permissions ?? [];
  const canManage = permissions.includes(MANAGE_PERMISSION);
  // Credits are an admin-only field on the server (a widget:manage holder
  // would be rejected), so the tab only exists for an administrator.
  const isAdmin = permissions.includes("admin:settings");
  const license = useLicenseGate("widget_enabled", me.isSuccess);

  const detail = useWidgetDetail(widgetId ?? null, canManage);
  const create = useCreateWidget();
  const update = useUpdateWidget();
  const widget = isEdit ? (detail.data ?? null) : null;

  const [form, setForm] = useState<WidgetFormState>(EMPTY_WIDGET_FORM);
  const [isActive, setIsActive] = useState(true);
  const [tab, setTab] = useState<FormTab>("generale");
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<FormProblem>(null);

  useKeyedReset(
    widget?.id ?? "new",
    () => {
      setForm(widget ? formFromWidgetDetail(widget) : EMPTY_WIDGET_FORM);
      setIsActive(widget?.isActive ?? true);
      setTab("generale");
      setError(null);
      setProblem(null);
    },
    { runOnMount: true },
  );

  const patch = (partial: Partial<WidgetFormState>) =>
    setForm((current) => ({ ...current, ...partial }));

  const pending = create.isPending || update.isPending;

  const submit = async () => {
    const blocking = formProblem(form);
    setProblem(blocking);
    setError(null);
    if (blocking !== null) {
      setTab(PROBLEM_TAB[blocking]);
      return;
    }
    try {
      if (widget) {
        await update.mutateAsync({
          widgetId: widget.id,
          form,
          isActive,
          includeCredits: isAdmin,
        });
        toast.success(t("widgets.toast.updated", { name: form.name.trim() }));
      } else {
        await create.mutateAsync({ form, includeCredits: isAdmin });
        toast.success(t("widgets.toast.created", { name: form.name.trim() }));
      }
      void navigate({ to: "/widgets" });
    } catch (failure) {
      setError(t(failureKey(failure)));
    }
  };

  const problemText =
    problem === null
      ? null
      : problem === "contactEmail"
        ? t("widgets.form.emailInvalid")
        : problem === "name"
          ? t("widgets.form.nameRequired")
          : problem === "color"
            ? t("widgets.form.colorInvalid")
            : problem === "delay"
              ? t("widgets.form.delayInvalid")
              : problem === "cooldown"
                ? t("widgets.form.cooldownInvalid")
                : problem === "leadTimeout"
                  ? t("widgets.form.leadTimeoutInvalid")
                  : problem === "sessionLimit" || problem === "rateLimit"
                    ? t("widgets.form.limitInvalid")
                    : problem === "chatMemory"
                      ? t("widgets.form.chatMemoryInvalid")
                      : t("widgets.form.urlInvalid");

  const loading = me.isLoading || (isEdit && detail.isLoading);

  let content: ReactNode;
  let footer: ReactNode = null;

  if (loading) {
    content = (
      <div role="status" aria-label={t("common.loading")} className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  } else if (me.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("common.error")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!canManage) {
    content = <p className="text-sm text-muted-foreground">{t("widgets.manageHint")}</p>;
  } else if (license.off) {
    content = <LicenseOffNotice messageKey="widgets.form.licenseOff" />;
    footer = (
      <Button type="button" variant="outline" onClick={() => void navigate({ to: "/widgets" })}>
        {t("common.cancel")}
      </Button>
    );
  } else if (isEdit && detail.isError) {
    content =
      detail.error instanceof ApiError && detail.error.status === 404 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center">
          <p className="text-sm text-muted-foreground">{t("widgets.detailMissing")}</p>
          <Link to="/widgets" className="text-sm font-medium text-primary hover:underline">
            {t("widgets.backToList")}
          </Link>
        </div>
      ) : detail.error instanceof ApiError ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("widgets.detailLoadError")}</p>
          <Button type="button" size="sm" onClick={() => void detail.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : detail.error instanceof Error && detail.error.message === WIDGET_UNREADABLE_ERROR ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("widgets.detailUnreadable")}</p>
          <Button type="button" size="sm" onClick={() => void detail.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : (
        // The request itself failed (network, or a body that was not JSON):
        // that is not the same fact as a payload we could not read.
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t("widgets.detailLoadError")}</p>
          <Button type="button" size="sm" onClick={() => void detail.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
  } else {
    content = (
      <>
        <Tabs value={tab} onValueChange={(value) => setTab(value as FormTab)}>
          <TabsList className="mb-3 flex h-auto flex-wrap justify-start">
            {TABS.filter((entry) => entry !== "crediti" || isAdmin).map((entry) => (
              <TabsTrigger key={entry} value={entry}>
                {t(`widgets.form.tab.${entry}`)}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="generale">
            <WidgetGeneralTab
              form={form}
              patch={patch}
              isActive={isActive}
              setIsActive={setIsActive}
              showActive={isEdit}
            />
          </TabsContent>
          <TabsContent value="apertura">
            <WidgetOpeningTab form={form} patch={patch} />
          </TabsContent>
          <TabsContent value="limiti">
            <WidgetLimitsTab form={form} patch={patch} />
          </TabsContent>
          <TabsContent value="contatti">
            <WidgetContactsTab form={form} patch={patch} />
          </TabsContent>
          <TabsContent value="lingue">
            <WidgetLocalizationTab form={form} patch={patch} />
          </TabsContent>
          <TabsContent value="domande">
            <WidgetQuestionsTab form={form} patch={patch} />
          </TabsContent>
          {isAdmin ? (
            <TabsContent value="crediti">
              <WidgetCreditsTab form={form} patch={patch} />
            </TabsContent>
          ) : null}
          <TabsContent value="embed">
            <WidgetEmbedTab form={form} widgetId={widget?.id ?? null} />
          </TabsContent>
        </Tabs>

        {problemText ? <p className="mt-2 text-sm text-destructive">{problemText}</p> : null}
        {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
      </>
    );

    footer = (
      <>
        <Button type="button" variant="outline" onClick={() => void navigate({ to: "/widgets" })}>
          {t("common.cancel")}
        </Button>
        <Button type="button" disabled={pending} onClick={() => void submit()}>
          {pending ? t("common.loading") : t("common.save")}
        </Button>
      </>
    );
  }

  return (
    <FormPage
      items={[
        breadcrumbLink(breadcrumbTargets.widgets, t, reach),
        {
          label: isEdit
            ? (widget?.name ?? t("widgets.form.editTitle"))
            : t("widgets.form.createTitle"),
        },
      ]}
      title={t(isEdit ? "widgets.form.editTitle" : "widgets.form.createTitle")}
      description={t("widgets.form.description")}
      footer={footer}
    >
      {content}
    </FormPage>
  );
}

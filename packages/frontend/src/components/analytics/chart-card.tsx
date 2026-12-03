// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export type ChartCardState = "loading" | "empty" | "error" | "ready";

interface ChartCardBaseProps {
  title: string;
  description?: string;
  onRetry?: () => void;
  children?: ReactNode;
}

interface ChartCardErrorProps extends ChartCardBaseProps {
  state: "error";
  /**
   * The caller picks this message: an HTTP failure and an unreadable 200 body
   * are different facts and must read differently.
   */
  errorMessage: string;
}

interface ChartCardOtherProps extends ChartCardBaseProps {
  state: Exclude<ChartCardState, "error">;
  errorMessage?: never;
}

export type ChartCardProps = ChartCardErrorProps | ChartCardOtherProps;

/**
 * The frame shared by every analytics chart. It owns the four visual states and
 * the retry affordance; the caller supplies the data, the error wording and the
 * chart (or table) itself.
 */
export function ChartCard(props: ChartCardProps) {
  const { t } = useTranslation();

  return (
    <Card className="overflow-hidden" aria-busy={props.state === "loading"}>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-semibold">{props.title}</CardTitle>
        {props.description ? (
          <CardDescription className="text-xs">{props.description}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="pt-0">
        {props.state === "loading" ? (
          <Skeleton className="h-60 w-full" aria-hidden="true" />
        ) : props.state === "empty" ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t("analytics.empty")}</p>
        ) : props.state === "error" ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p role="alert" className="text-sm text-muted-foreground">
              {props.errorMessage}
            </p>
            {props.onRetry ? (
              <Button type="button" onClick={props.onRetry}>
                {t("common.retry")}
              </Button>
            ) : null}
          </div>
        ) : (
          props.children
        )}
      </CardContent>
    </Card>
  );
}

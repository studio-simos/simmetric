// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatSpendAmount } from "@simmetric-chat/shared/utils/formatSpend";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatTokens } from "@/lib/analytics-format";
import { AnalyticsResponseError } from "@/lib/analytics-normalize";
import type {
  SpendCurrencyBlock,
  SpendPrincipalRow,
  SpendPrincipalType,
  SpendReport,
} from "@/lib/analytics-types";
import { useAnalyticsSpend, type PeriodDays } from "@/queries/use-analytics";

/** Attribution precedence (D-06): widget → connector → user → unattributed. */
const TYPE_RANK: Record<SpendPrincipalType, number> = {
  widget: 0,
  connector: 1,
  user: 2,
  unattributed: 3,
};

function toPeriodDays(value: string): PeriodDays {
  if (value === "30") return 30;
  if (value === "90") return 90;
  return 7;
}

function sortPrincipals(rows: readonly SpendPrincipalRow[]): SpendPrincipalRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const byRank = TYPE_RANK[left.row.type] - TYPE_RANK[right.row.type];
      return byRank !== 0 ? byRank : left.index - right.index;
    })
    .map(({ row }) => row);
}

function displayLabel(row: SpendPrincipalRow): string {
  const name = row.name?.trim();
  return name !== undefined && name.length > 0 ? name : row.id;
}

function isReportEmpty(report: SpendReport): boolean {
  if (report.currencies.length > 0) return false;
  const { unpriced, nullCurrency, orphans } = report.buckets;
  if (unpriced !== 0 || nullCurrency !== 0) return false;
  if (
    orphans.chatless !== 0 ||
    orphans.danglingChat !== 0 ||
    orphans.softDeletedChat !== 0 ||
    (orphans.softDeletedMessage ?? 0) !== 0
  ) {
    return false;
  }
  return report.defaultOrg === null || report.defaultOrg.rows === 0;
}

const LINK_CLASSES =
  "inline-flex max-w-full items-center gap-1 rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

function PrincipalLabel({ row }: { row: SpendPrincipalRow }) {
  const { t } = useTranslation();
  const label = displayLabel(row);

  if (row.id.length === 0 || row.type === "unattributed") {
    return (
      <span className="block truncate" title={label}>
        {label}
      </span>
    );
  }

  const arrow = <ArrowUpRight className="size-3 shrink-0" aria-hidden="true" />;

  if (row.type === "widget") {
    return (
      <Link
        to="/widgets/$widgetId/edit"
        params={{ widgetId: row.id }}
        aria-label={t("analytics.spend.openWidget", { name: label })}
        className={LINK_CLASSES}
      >
        <span className="truncate" title={label}>
          {label}
        </span>
        {arrow}
      </Link>
    );
  }

  if (row.type === "connector") {
    return (
      <Link
        to="/settings/$section"
        params={{ section: "connettori" }}
        aria-label={t("analytics.spend.openConnector", { name: label })}
        className={LINK_CLASSES}
      >
        <span className="truncate" title={label}>
          {label}
        </span>
        {arrow}
      </Link>
    );
  }

  return (
    <Link
      to="/settings/$section"
      params={{ section: "utenti" }}
      aria-label={t("analytics.spend.openUser", { name: label })}
      className={LINK_CLASSES}
    >
      <span className="truncate" title={label}>
        {label}
      </span>
      {arrow}
    </Link>
  );
}

function PrincipalTable({
  block,
  titleId,
  language,
}: {
  block: SpendCurrencyBlock;
  titleId: string;
  language: string;
}) {
  const { t } = useTranslation();
  const rows = sortPrincipals(block.principals);

  return (
    <Table aria-labelledby={titleId}>
      <TableHeader>
        <TableRow>
          <TableHead>{t("analytics.spend.principal")}</TableHead>
          <TableHead className="text-right">{t("analytics.spend.runs")}</TableHead>
          <TableHead className="text-right">{t("analytics.spend.tokens")}</TableHead>
          <TableHead className="text-right">{t("analytics.spend.original")}</TableHead>
          <TableHead className="text-right">{t("analytics.spend.billed")}</TableHead>
          <TableHead>{t("analytics.spend.currency")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => {
          const hasName = row.name !== null && row.name.trim().length > 0;
          return (
            <TableRow key={`${row.type}:${row.id}:${index}`}>
              <TableCell className="max-w-[16rem]">
                <div className="flex min-w-0 items-center gap-1">
                  <Badge variant="secondary" className="shrink-0">
                    {t(`analytics.spend.principalType.${row.type}`)}
                  </Badge>
                  <div className="min-w-0 flex-1 space-y-2">
                    <PrincipalLabel row={row} />
                    {hasName && row.id.length > 0 ? (
                      <div className="truncate text-xs text-muted-foreground" title={row.id}>
                        {row.id}
                      </div>
                    ) : null}
                  </div>
                </div>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatTokens(row.runs, language)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatTokens(row.tokens, language)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatSpendAmount(row.original, block.currency, { locale: language }) ??
                  t("common.notAvailable")}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {formatSpendAmount(row.billed, block.currency, { locale: language }) ??
                  t("common.notAvailable")}
              </TableCell>
              <TableCell>{block.currency}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function CurrencyBlockCard({ block, language }: { block: SpendCurrencyBlock; language: string }) {
  const { t } = useTranslation();
  const titleId = `spend-currency-${block.currency}`;
  const originalTotal =
    formatSpendAmount(block.original, block.currency, { locale: language }) ??
    t("common.notAvailable");
  const billedTotal =
    formatSpendAmount(block.billed, block.currency, { locale: language }) ??
    t("common.notAvailable");

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <CardTitle id={titleId} className="text-sm font-semibold">
          {t("analytics.spend.currencyBlockTitle", { currency: block.currency })}
        </CardTitle>
        <div className="flex flex-wrap gap-6">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">
              {t("analytics.spend.originalTotal")}
            </p>
            <p className="text-2xl font-semibold tabular-nums">{originalTotal}</p>
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">
              {t("analytics.spend.billedTotal")}
            </p>
            <p className="text-2xl font-semibold tabular-nums">{billedTotal}</p>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <PrincipalTable block={block} titleId={titleId} language={language} />
      </CardContent>
    </Card>
  );
}

function BucketCard({ report, language }: { report: SpendReport; language: string }) {
  const { t } = useTranslation();
  const { unpriced, nullCurrency, orphans } = report.buckets;
  const rows: { key: string; label: string; count: number }[] = [
    { key: "unpriced", label: t("analytics.spend.buckets.unpriced"), count: unpriced },
    { key: "nullCurrency", label: t("analytics.spend.buckets.nullCurrency"), count: nullCurrency },
    { key: "chatless", label: t("analytics.spend.buckets.chatless"), count: orphans.chatless },
    {
      key: "danglingChat",
      label: t("analytics.spend.buckets.danglingChat"),
      count: orphans.danglingChat,
    },
    {
      key: "softDeletedChat",
      label: t("analytics.spend.buckets.softDeletedChat"),
      count: orphans.softDeletedChat,
    },
  ];

  if (orphans.softDeletedMessage !== undefined) {
    rows.push({
      key: "softDeletedMessage",
      label: t("analytics.spend.buckets.softDeletedMessage"),
      count: orphans.softDeletedMessage,
    });
  }

  const defaultOrgRows =
    report.defaultOrg !== null && typeof report.defaultOrg.rows === "number"
      ? report.defaultOrg.rows
      : null;
  if (defaultOrgRows !== null) {
    rows.push({
      key: "defaultOrg",
      label: t("analytics.spend.buckets.defaultOrg"),
      count: defaultOrgRows,
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle id="spend-buckets-title" className="text-sm font-semibold">
          {t("analytics.spend.buckets.title")}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("analytics.spend.buckets.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Table aria-labelledby="spend-buckets-title">
          <TableHeader>
            <TableRow>
              <TableHead>{t("analytics.spend.buckets.bucket")}</TableHead>
              <TableHead className="text-right">{t("analytics.spend.buckets.rows")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key}>
                <TableCell>{row.label}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatTokens(row.count, language)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {report.defaultOrg !== null && defaultOrgRows === null ? (
          <p className="text-xs text-muted-foreground">{t("analytics.spend.defaultOrgNote")}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function LoadingSkeletons() {
  const { t } = useTranslation();

  const bars = (
    <CardContent className="space-y-2 p-4">
      <Skeleton className="h-5 w-24" aria-hidden="true" />
      <Skeleton className="h-8 w-32" aria-hidden="true" />
      <Skeleton className="h-8 w-full" aria-hidden="true" />
      <Skeleton className="h-8 w-full" aria-hidden="true" />
      <Skeleton className="h-8 w-full" aria-hidden="true" />
    </CardContent>
  );

  return (
    <div className="space-y-3" aria-busy="true" aria-label={t("common.loading")}>
      <Card>{bars}</Card>
      <Card>{bars}</Card>
    </div>
  );
}

function SpendErrorCard({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
        <p role="alert" className="text-sm text-muted-foreground">
          {message}
        </p>
        <Button type="button" onClick={onRetry}>
          {t("analytics.spend.retry")}
        </Button>
      </CardContent>
    </Card>
  );
}

export function SpendTab() {
  const { t, i18n } = useTranslation();
  // `resolvedLanguage` is the post-fallback locale, matching the sibling tabs.
  const language = i18n.resolvedLanguage ?? i18n.language;

  const [days, setDays] = useState<PeriodDays>(30);
  const query = useAnalyticsSpend(days);

  const controls = (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-end">
      <ToggleGroup
        type="single"
        variant="outline"
        value={String(days)}
        aria-label={t("analytics.widgets.period")}
        onValueChange={(value) => {
          // Clicking the active item emits "": keep the current period.
          if (value) setDays(toPeriodDays(value));
        }}
      >
        <ToggleGroupItem value="7">{t("analytics.widgets.last7Days")}</ToggleGroupItem>
        <ToggleGroupItem value="30">{t("analytics.widgets.last30Days")}</ToggleGroupItem>
        <ToggleGroupItem value="90">{t("analytics.widgets.last90Days")}</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );

  if (query.isError) {
    const message =
      query.error instanceof AnalyticsResponseError
        ? t("analytics.spend.unreadable")
        : t("analytics.spend.loadError");
    return (
      <div className="space-y-3">
        {controls}
        <SpendErrorCard message={message} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  if (query.isLoading || query.data === undefined) {
    return (
      <div className="space-y-3">
        {controls}
        <LoadingSkeletons />
      </div>
    );
  }

  const report = query.data;

  if (isReportEmpty(report)) {
    return (
      <div className="space-y-3">
        {controls}
        <div className="rounded-xl border border-dashed p-8 text-center">
          <h2 className="text-sm font-semibold">{t("analytics.spend.emptyTitle")}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("analytics.spend.emptyBody")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {controls}
      {report.currencies.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("analytics.spend.noCurrencyBlocks")}</p>
      ) : (
        <div className="space-y-3">
          {report.currencies.map((block) => (
            <CurrencyBlockCard key={block.currency} block={block} language={language} />
          ))}
        </div>
      )}
      <BucketCard report={report} language={language} />
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { formatSpendAmount } from "@simmetric-chat/shared/utils/formatSpend";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import type { QuotaCost, QuotaStorage } from "@/lib/quota-types";
import { useMyQuota } from "@/queries/use-quota";

/** The server divides bytes by 1e9, so the panel must not print binary units
 * next to a limit expressed in decimal GB. */
const BYTES_PER_GB = 1_000_000_000;

function eur(cents: number, locale: string): string {
  // The amount and currency are always present here, so the null union is
  // unreachable; the empty fallback keeps the helper's string contract.
  return formatSpendAmount(cents / 100, "EUR", { locale }) ?? "";
}

function gb(bytes: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bytes / BYTES_PER_GB);
}

/**
 * A percentage for the bar; `null` only when there is no ceiling at all.
 *
 * A ceiling of zero is a ceiling — the server accepts it and enforces it, so
 * any spending at all fills the bar. Treating `0` like `null` would tell a
 * person they have no budget while every request is refused.
 */
function percentage(used: number, limit: number | null): number | null {
  if (limit === null) return null;
  if (limit <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

/**
 * The caller's own consumption. `GET /quota/me` is self-service — no
 * permission beyond a session — so this is the only settings panel with no
 * gate.
 *
 * The token block the payload also carries is not shown: the server marks it
 * inert, and a progress bar over a limit that is not enforced would claim a
 * constraint that does not exist.
 */
export function QuotaPanel() {
  const { t } = useTranslation();
  const query = useMyQuota();

  if (query.isLoading) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.quota.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const usage = query.data ?? null;
  if (!usage) {
    return <p className="text-sm text-muted-foreground">{t("settings.quota.unavailable")}</p>;
  }

  return (
    <div className="space-y-6">
      <CostBlock cost={usage.cost} />
      {usage.storage ? <StorageBlock storage={usage.storage} /> : null}
    </div>
  );
}

function CostBlock({ cost }: { cost: QuotaCost }) {
  const { t, i18n } = useTranslation();
  const percent = percentage(cost.usedCents, cost.limitCents);

  return (
    <section data-testid="quota-cost" className="space-y-2">
      <p className="text-sm font-medium">{t("settings.quota.costTitle")}</p>
      {cost.limitCents !== null && percent !== null ? (
        <div className="space-y-1">
          <Progress value={percent} aria-label={t("settings.quota.progressAria")} />
          <p className="text-sm">
            {t("settings.quota.costLine", {
              used: eur(cost.usedCents, i18n.language),
              limit: eur(cost.limitCents, i18n.language),
            })}
          </p>
        </div>
      ) : (
        <div className="space-y-1">
          <p className="text-sm">{t("settings.quota.unlimited")}</p>
          <p className="text-sm">{t("settings.quota.used", { amount: eur(cost.usedCents, i18n.language) })}</p>
        </div>
      )}
      {cost.nextResetAt ? (
        <p className="text-xs text-muted-foreground">
          {t("settings.quota.nextReset", {
            date: new Intl.DateTimeFormat(i18n.language, {
              day: "2-digit",
              month: "short",
              year: "numeric",
            }).format(new Date(cost.nextResetAt)),
          })}
        </p>
      ) : null}
    </section>
  );
}

function StorageBlock({ storage }: { storage: QuotaStorage }) {
  const { t, i18n } = useTranslation();
  const percent = percentage(
    storage.usedBytes,
    storage.limitGb === null ? null : storage.limitGb * BYTES_PER_GB,
  );

  return (
    <section data-testid="quota-storage" className="space-y-2">
      <p className="text-sm font-medium">{t("settings.quota.storageTitle")}</p>
      {storage.limitGb !== null && percent !== null ? (
        <div className="space-y-1">
          <Progress value={percent} aria-label={t("settings.quota.progressAria")} />
          <p className="text-sm">
            {t("settings.quota.storageLine", {
              used: gb(storage.usedBytes, i18n.language),
              limit: new Intl.NumberFormat(i18n.language, {
                maximumFractionDigits: 2,
              }).format(storage.limitGb),
            })}
          </p>
        </div>
      ) : (
        <div className="space-y-1">
          <p className="text-sm">{t("settings.quota.unlimited")}</p>
          <p className="text-sm">
            {t("settings.quota.storageUsed", { used: gb(storage.usedBytes, i18n.language) })}
          </p>
        </div>
      )}
    </section>
  );
}

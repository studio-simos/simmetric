// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { formatSpendAmount } from "@simmetric-chat/shared/utils/formatSpend";

import { ApiError } from "@/lib/api";
import type { QuotaSource } from "@/lib/quota-types";
import type { AdminUser } from "@/lib/user-types";
import {
  useResetUserQuota,
  useUpdateUserQuota,
  useUserQuota,
  type UpdateUserQuotaBody,
} from "@/queries/use-quota";

/** The server divides bytes by 1e9, so this form speaks decimal GB too. */
const BYTES_PER_GB = 1_000_000_000;

function money(amountEur: number, locale: string): string {
  // The amount and currency are always present here, so the null union is
  // unreachable; the empty fallback keeps the helper's string contract.
  return formatSpendAmount(amountEur, "EUR", { locale }) ?? "";
}

function formatGb(bytes: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bytes / BYTES_PER_GB);
}

function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** The server's instant, reduced to the `YYYY-MM-DD` a date input understands. */
function isoToDateInput(iso: string | null): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed).toISOString().slice(0, 10);
}

/**
 * A blank field means "inherit" (`null`), and only blank means that: `0` is a
 * deliberate ceiling. `undefined` is the invalid signal the caller turns into
 * a field error instead of sending.
 */
function parseAmount(raw: string, integer: boolean): number | null | undefined {
  if (raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return undefined;
  if (integer && !Number.isInteger(value)) return undefined;
  return value;
}

function SourceBadge({ source }: { source: QuotaSource }) {
  const { t } = useTranslation();
  if (source === "override") {
    return <Badge variant="outline" className="text-xs">{t("settings.users.quota.sourceOverride")}</Badge>;
  }
  if (source === "preset") {
    return <Badge variant="outline" className="text-xs">{t("settings.users.quota.sourcePreset")}</Badge>;
  }
  if (source === "tier") {
    return <Badge variant="outline" className="text-xs">{t("settings.users.quota.sourceTier")}</Badge>;
  }
  if (source === "unlimited") {
    return <Badge variant="outline" className="text-xs">{t("settings.users.quota.sourceUnlimited")}</Badge>;
  }
  return <Badge variant="outline" className="text-xs">{t("settings.users.quota.sourceUnset")}</Badge>;
}

function UsageRow({
  label,
  value,
  source,
  tier,
}: {
  label: string;
  value: string;
  source: QuotaSource;
  tier?: string | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex flex-wrap items-center gap-2">
        <span>{value}</span>
        <SourceBadge source={source} />
        {tier !== null && tier !== undefined ? (
          <Badge variant="outline" className="text-xs">
            {t("settings.users.quota.tierBadge", { tier })}
          </Badge>
        ) : null}
      </span>
    </div>
  );
}

/**
 * One person's quota. The numeric editors start blank and show the server's
 * resolved value as a placeholder: prefilling would turn an inherited preset
 * or plan into an override nobody chose. The reset anchor is the exception —
 * prefilling it is safe (it is a concrete stored date, not an inherited
 * value) and leaving it blank would wipe it on an unrelated save.
 */
export function UserQuotaDialog({
  user,
  canEditLimits,
  onClose,
}: {
  user: AdminUser;
  canEditLimits: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const quotaQuery = useUserQuota(user.id);
  const update = useUpdateUserQuota();
  const reset = useResetUserQuota();

  const [tokenLimit, setTokenLimit] = useState("");
  const [tokenUnlimited, setTokenUnlimited] = useState(false);
  const [storageGb, setStorageGb] = useState("");
  const [storageUnlimited, setStorageUnlimited] = useState(false);
  /** `null` = untouched: the server anchor is the visible default. */
  const [anchorDate, setAnchorDate] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  const quota = quotaQuery.data ?? null;
  const locale = i18n.language;
  const anchorValue = anchorDate ?? isoToDateInput(quota?.resetAnchorDate ?? null);

  const submit = async () => {
    setFieldError(null);

    const body: UpdateUserQuotaBody = {};

    if (canEditLimits) {
      if (!tokenUnlimited) {
        const parsed = parseAmount(tokenLimit, true);
        if (parsed === undefined) {
          setFieldError(t("settings.users.quota.invalidTokenLimit"));
          return;
        }
        body.tokenQuotaLimit = parsed;
      }
      // Always present: turning the switch off is a real change, not an omission.
      body.tokenQuotaUnlimited = tokenUnlimited;
    }

    if (!storageUnlimited) {
      const parsed = parseAmount(storageGb, false);
      if (parsed === undefined) {
        setFieldError(t("settings.users.quota.invalidStorageGb"));
        return;
      }
      body.storageQuotaGb = parsed;
    }
    body.storageQuotaUnlimited = storageUnlimited;

    if (canEditLimits) {
      // The anchor is the one field whose blank is a legitimate "clear"; the
      // server rejects every other admin-only key from a sponsor, so it is
      // never sent on that arm.
      const parsedAnchor = anchorValue ? Date.parse(anchorValue) : Number.NaN;
      body.resetAnchorDate = Number.isNaN(parsedAnchor) ? null : new Date(parsedAnchor).toISOString();
    }

    try {
      await update.mutateAsync({ userId: user.id, body });
      // Only after the normalized answer resolved: a 200 is not a saved quota.
      toast.success(t("settings.users.quota.saveSuccess"));
      onClose();
    } catch (err) {
      setFieldError(
        err instanceof ApiError && err.status === 403
          ? t("settings.users.quota.forbidden")
          : t("settings.users.quota.saveFailed"),
      );
    }
  };

  const confirmReset = async () => {
    try {
      await reset.mutateAsync(user.id);
      toast.success(t("settings.users.quota.resetSuccess"));
    } catch {
      toast.error(t("settings.users.quota.resetFailed"));
    } finally {
      // The quota dialog stays open: the invalidation refreshes its numbers.
      setResetOpen(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t("settings.users.quota.dialogTitle", { username: user.username })}
          </DialogTitle>
          <DialogDescription>{t("settings.users.quota.dialogDescription")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {quotaQuery.isLoading ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("common.loading")}
            </p>
          ) : quotaQuery.isError ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-destructive">{t("settings.users.quota.loadError")}</p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void quotaQuery.refetch()}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : quota === null ? (
            <p className="text-sm text-muted-foreground">{t("settings.quota.unavailable")}</p>
          ) : (
            <>
              <section className="space-y-2">
                <p className="text-sm font-medium">{t("settings.users.quota.currentUsage")}</p>
                <div className="space-y-1">
                  {quota.tokens ? (
                    <UsageRow
                      label={t("settings.users.quota.tokensTitle")}
                      value={
                        quota.tokens.limit !== null
                          ? t("settings.users.quota.tokensUsage", {
                              used: formatNumber(quota.tokens.used, locale),
                              limit: formatNumber(quota.tokens.limit, locale),
                            })
                          : t("settings.users.quota.tokensUsed", {
                              used: formatNumber(quota.tokens.used, locale),
                            })
                      }
                      source={quota.tokens.source}
                    />
                  ) : null}
                  <UsageRow
                    label={t("settings.quota.costTitle")}
                    value={
                      quota.cost.limitEur !== null
                        ? t("settings.quota.costLine", {
                            used: money(quota.cost.usedCents / 100, locale),
                            limit: money(quota.cost.limitEur, locale),
                          })
                        : t("settings.quota.used", {
                            amount: money(quota.cost.usedCents / 100, locale),
                          })
                    }
                    source={quota.cost.source}
                    tier={quota.cost.tier}
                  />
                  {quota.storage ? (
                    <UsageRow
                      label={t("settings.quota.storageTitle")}
                      value={
                        quota.storage.limitGb !== null
                          ? t("settings.quota.storageLine", {
                              used: formatGb(quota.storage.usedBytes, locale),
                              limit: formatNumber(quota.storage.limitGb, locale),
                            })
                          : t("settings.quota.storageUsed", {
                              used: formatGb(quota.storage.usedBytes, locale),
                            })
                      }
                      source={quota.storage.source}
                    />
                  ) : null}
                </div>
              </section>

              <div className="space-y-4">
                {canEditLimits ? (
                  <div className="space-y-2">
                    <Label htmlFor="user-quota-token-limit">
                      {t("settings.users.quota.tokenLimitLabel")}
                    </Label>
                    <Input
                      id="user-quota-token-limit"
                      type="number"
                      min={0}
                      step={1}
                      placeholder={
                        quota.tokens?.limit != null
                          ? String(quota.tokens.limit)
                          : t("settings.users.quota.noPresetPlaceholder")
                      }
                      value={tokenLimit}
                      onChange={(event) => setTokenLimit(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("settings.users.quota.blankInherits")}
                    </p>
                    <div className="flex items-center gap-2">
                      <Switch
                        id="user-quota-token-unlimited"
                        checked={tokenUnlimited}
                        onCheckedChange={(checked) => {
                          setTokenUnlimited(checked);
                          if (checked) setTokenLimit("");
                        }}
                      />
                      <Label htmlFor="user-quota-token-unlimited">
                        {t("settings.users.quota.tokenUnlimitedLabel")}
                      </Label>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <Label htmlFor="user-quota-storage-gb">
                    {t("settings.users.quota.storageLabel")}
                  </Label>
                  <Input
                    id="user-quota-storage-gb"
                    type="number"
                    min={0}
                    step={0.01}
                    placeholder={
                      quota.storage?.limitGb != null
                        ? String(quota.storage.limitGb)
                        : t("settings.users.quota.noPresetPlaceholder")
                    }
                    value={storageGb}
                    onChange={(event) => setStorageGb(event.target.value)}
                  />
                  <div className="flex items-center gap-2">
                    <Switch
                      id="user-quota-storage-unlimited"
                      checked={storageUnlimited}
                      onCheckedChange={(checked) => {
                        setStorageUnlimited(checked);
                        if (checked) setStorageGb("");
                      }}
                    />
                    <Label htmlFor="user-quota-storage-unlimited">
                      {t("settings.users.quota.storageUnlimitedLabel")}
                    </Label>
                  </div>
                </div>

                {canEditLimits ? (
                  <div className="space-y-2">
                    <Label htmlFor="user-quota-anchor">
                      {t("settings.users.quota.anchorLabel")}
                    </Label>
                    <Input
                      id="user-quota-anchor"
                      type="date"
                      value={anchorValue}
                      onChange={(event) => setAnchorDate(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("settings.users.quota.anchorHint")}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t("settings.users.quota.adminOnly")}
                  </p>
                )}

                {fieldError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {fieldError}
                  </p>
                ) : null}
              </div>
            </>
          )}
        </div>

        <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
          {quota !== null && quota.tokens !== null && quota.tokens.limit !== null ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => setResetOpen(true)}
              disabled={update.isPending || reset.isPending}
            >
              {t("settings.users.quota.resetCta")}
            </Button>
          ) : null}
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={update.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void submit()}
              disabled={update.isPending || quotaQuery.isLoading}
            >
              {update.isPending
                ? t("settings.users.dialog.saving")
                : t("settings.users.quota.save")}
            </Button>
          </div>
        </DialogFooter>

        <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("settings.users.quota.resetTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("settings.users.quota.resetBody", {
                  username: user.username,
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => void confirmReset()} disabled={reset.isPending}>
                {t("settings.users.quota.resetConfirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

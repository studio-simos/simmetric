// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/queries/use-auth";
import { useLicenseFeature } from "@/queries/use-license-feature";

export interface LicenseFeatureNoticeProps {
  /** The licence flag the surface is gated by. */
  flag: string;
  /** Translation namespace: `hint`, `licenseOff`, `licenseOn`, `licenseUnknown`, `licenseError`, `sessionError`. */
  namespace: string;
  /** Which permissions may see the section at all. */
  allows: (permissions: string[]) => boolean;
  /** Message for a profile without those permissions. */
  deniedKey: string;
}

/**
 * A section whose surface belongs to the enterprise plugin. Nothing here is
 * configurable from this build: the panel answers which of the four states the
 * installation is in. An unreadable licence body is reported as unknown, not
 * as "off" — the two need different fixes.
 */
export function LicenseFeatureNotice({
  flag,
  namespace,
  allows,
  deniedKey,
}: LicenseFeatureNoticeProps) {
  const { t } = useTranslation();
  const me = useMe();
  const permitted = allows(me.data?.permissions ?? []);
  const license = useLicenseFeature(flag, me.isSuccess && permitted);

  if (me.isLoading || (permitted && license.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t(`${namespace}.sessionError`)}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!permitted) {
    return <p className="text-sm text-muted-foreground">{t(deniedKey)}</p>;
  }

  if (license.isError) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{t(`${namespace}.hint`)}</p>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{t(`${namespace}.licenseError`)}</p>
          <Button type="button" size="sm" onClick={() => void license.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      </div>
    );
  }

  const state =
    license.data === true ? "licenseOn" : license.data === false ? "licenseOff" : "licenseUnknown";

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t(`${namespace}.hint`)}</p>
      <p className="text-sm text-muted-foreground">{t(`${namespace}.${state}`)}</p>
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useAppName } from "@/hooks/use-app-name";
import { useBranding } from "@/hooks/use-branding";
import { cn } from "@/lib/utils";

import { SimmetricLogo } from "./simmetric-logo";

/**
 * The sidebar wordmark: the logo, the application name, and the white-label
 * subtitle directly under it when the plugin configured one. A missing or
 * blank subtitle renders no second line at all.
 */
export function BrandWordmark({ className }: { className?: string }) {
  const name = useAppName();
  const { subtitle } = useBranding();

  return (
    <div className={cn("flex min-w-0 items-center gap-2 px-1", className)}>
      <SimmetricLogo className="h-7 w-7" />
      <div className="min-w-0">
        <span className="block truncate text-base font-semibold tracking-tight">{name}</span>
        {subtitle !== null ? (
          <span
            data-slot="brand-subtitle"
            className="block truncate text-xs text-muted-foreground"
          >
            {subtitle}
          </span>
        ) : null}
      </div>
    </div>
  );
}

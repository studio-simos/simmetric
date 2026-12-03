// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";

import { useBranding } from "@/hooks/use-branding";
import { cn } from "@/lib/utils";

/** The packaged mark: the tab, the installable app and the fallback logo. */
const FALLBACK_ICON = "/favicon-96x96.png";

/**
 * The brand mark. It renders the white-label icon the plugin configured as
 * `BRANDING_APP_ICON_URL`; when that setting is absent or the image fails, the
 * packaged favicon is used instead. A changed URL is a different value, so the
 * fallback clears without an effect.
 */
export function SimmetricLogo({
  className,
  iconClassName,
}: {
  className?: string;
  /** Kept for the call sites that scaled the old glyph; the image scales itself. */
  iconClassName?: string;
}) {
  const { iconUrl } = useBranding();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const src = iconUrl !== null && failedUrl !== iconUrl ? iconUrl : FALLBACK_ICON;

  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      data-slot="simmetric-logo"
      onError={() => setFailedUrl(iconUrl)}
      className={cn("shrink-0 rounded-lg object-contain", iconClassName, className)}
    />
  );
}

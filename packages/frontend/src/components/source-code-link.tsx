// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { APP_VERSION } from "@/lib/app-version";

/**
 * AGPL-3.0 §13 source offer.
 *
 * The default target is the public community repository. An operator running a
 * modified build MUST set `VITE_SOURCE_CODE_URL` at build time to the URL of
 * their Corresponding Source (see docs/DEPLOYMENT.md § AGPL §13). The
 * build-time constant is injected by `vite.config.ts` (`__SOURCE_CODE_URL__`).
 */
const SOURCE_CODE_URL: string = __SOURCE_CODE_URL__;

type SourceCodeLinkProps = {
  className?: string;
  children?: ReactNode;
  ariaLabel?: string;
};

export function SourceCodeLink({ className, children, ariaLabel }: SourceCodeLinkProps) {
  const { t } = useTranslation();
  const label = ariaLabel ?? t("common.sourceCode", { version: APP_VERSION });

  return (
    <a
      href={SOURCE_CODE_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      aria-label={ariaLabel}
      title={ariaLabel}
    >
      {children ?? label}
    </a>
  );
}

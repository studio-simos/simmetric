// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { useBranding } from "@/hooks/use-branding";

/**
 * The name the chrome shows. Aspetto → Branding saves it as
 * `BRANDING_APP_NAME`; when the setting is empty, or the request has not
 * answered yet, the interface-language default applies so the wordmark never
 * renders blank.
 */
export function useAppName(): string {
  const { t } = useTranslation();
  return useBranding().name ?? t("app.name");
}

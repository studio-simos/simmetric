// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { i18n } from "@/i18n";

/**
 * The product name for surfaces outside the React tree — route `head` in
 * particular. Aspetto → Branding stores the real name in the server setting
 * `BRANDING_APP_NAME`, which only a query can read; the head runs before that
 * query resolves, so it renders the interface-language default instead of
 * holding the tab title back. Visible chrome should use `useAppName`, which
 * does read the setting.
 */
export function appName(): string {
  return i18n.t("app.name");
}

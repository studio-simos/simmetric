// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

/**
 * The one notice a licensed surface shows when its feature is off. The section
 * stays visible and its writes are disabled; the copy is the namespace's own
 * `licenseOff` sentence, so every surface explains the same fact the same way.
 */
export function LicenseOffNotice({ messageKey }: { messageKey: string }) {
  const { t } = useTranslation();
  return (
    <p
      role="status"
      className="rounded-xl border border-dashed px-4 py-3 text-sm text-muted-foreground"
    >
      {t(messageKey)}
    </p>
  );
}

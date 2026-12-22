// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";

/** Phase 278 (D-13): visible marker for a document in `roles` ACL mode. */
export function DocumentRestrictedBadge() {
  const { t } = useTranslation();

  return (
    <Badge variant="outline" className="gap-1 whitespace-nowrap text-xs">
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {t("knowledge.document.acl.restricted")}
    </Badge>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import type { SynthesisStatus } from "@/lib/synthesis-types";

export function SynthesisStatusBadge({ status }: { status: SynthesisStatus }) {
  const { t } = useTranslation();
  const variant =
    status === "FAILED" || status === "REJECTED"
      ? "destructive"
      : status === "COMPLETED" || status === "APPROVED"
        ? "default"
        : "secondary";

  return (
    <Badge variant={variant} {...(status === "PROCESSING" ? { className: "animate-pulse" } : {})}>
      {t(`knowledge.synthesis.status.${status}`)}
    </Badge>
  );
}

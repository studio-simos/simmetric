// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { badgeVariants } from "@/components/ui/badge";
import type { AvailableModel } from "@/lib/available-models";
import { modelLocalityI18nKey, ollamaLocality } from "@/lib/model-locality";
import { cn } from "@/lib/utils";

/**
 * The shared Local/Cloud badge for Ollama models (D-01/D-02/D-08). It renders
 * a `<span>` (never the `Badge` `<div>`, which is invalid inside buttons) with
 * the neutral outline variant and visible localized text.
 */
export function ModelLocalityBadge({
  model,
}: {
  model: Pick<AvailableModel, "providerType" | "isLocal">;
}) {
  const { t } = useTranslation();
  const locality = ollamaLocality(model);
  if (locality === null) return null;
  return (
    <span className={cn(badgeVariants({ variant: "outline" }), "shrink-0")}>
      {t(modelLocalityI18nKey(locality))}
    </span>
  );
}

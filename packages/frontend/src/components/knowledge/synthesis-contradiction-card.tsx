// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SynthesisClaim, SynthesisContradiction } from "@/lib/synthesis-types";

function Claim({ label, claim }: { label: string; claim: SynthesisClaim }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm">{claim.text}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {claim.source}
        {claim.date ? ` · ${claim.date}` : ""}
      </p>
    </div>
  );
}

export function SynthesisContradictionCard({
  contradiction,
}: {
  contradiction: SynthesisContradiction;
}) {
  const { t } = useTranslation();

  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-3">
        <CardTitle className="min-w-0 flex-1 text-sm font-medium">
          {contradiction.pageSlug}
        </CardTitle>
        <Badge variant="secondary">
          {t(`knowledge.synthesis.detail.confidence.${contradiction.confidence}`)}
        </Badge>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        <Claim label={t("knowledge.synthesis.detail.claims.claimA")} claim={contradiction.claimA} />
        <Claim label={t("knowledge.synthesis.detail.claims.claimB")} claim={contradiction.claimB} />
      </CardContent>
    </Card>
  );
}

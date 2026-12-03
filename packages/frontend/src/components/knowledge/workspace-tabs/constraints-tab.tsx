// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { SwitchRow } from "@/components/ui/form-field";
import type { WorkspaceFormState } from "@/lib/workspace-form";

/** The four answer constraints and the OCR requirement for uploads. */
export function WorkspaceConstraintsTab({
  form,
  patch,
}: {
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <SwitchRow
        id="workspace-constraint-local"
        label={t("knowledge.workspaces.config.constraintLocalLLM")}
        hint={t("knowledge.workspaces.form.constraintLocalHint")}
        checked={form.constraints.localLLMOnly}
        onCheckedChange={(checked) =>
          patch({ constraints: { ...form.constraints, localLLMOnly: checked } })
        }
      />
      <SwitchRow
        id="workspace-constraint-hybrid"
        label={t("knowledge.workspaces.config.constraintHybridSearch")}
        hint={t("knowledge.workspaces.form.constraintHybridHint")}
        checked={form.constraints.hybridSearchForced}
        onCheckedChange={(checked) =>
          patch({ constraints: { ...form.constraints, hybridSearchForced: checked } })
        }
      />
      <SwitchRow
        id="workspace-constraint-citations"
        label={t("knowledge.workspaces.config.constraintCitations")}
        hint={t("knowledge.workspaces.form.constraintCitationsHint")}
        checked={form.constraints.citationRequired}
        onCheckedChange={(checked) =>
          patch({ constraints: { ...form.constraints, citationRequired: checked } })
        }
      />
      <SwitchRow
        id="workspace-constraint-general-knowledge"
        label={t("knowledge.workspaces.config.constraintGeneralKnowledge")}
        hint={t("knowledge.workspaces.form.constraintGeneralKnowledgeHint")}
        checked={form.constraints.allowGeneralKnowledge}
        onCheckedChange={(checked) =>
          patch({ constraints: { ...form.constraints, allowGeneralKnowledge: checked } })
        }
      />
      <SwitchRow
        id="workspace-parsing-ocr"
        label={t("knowledge.workspaces.config.constraintOcr")}
        hint={t("knowledge.workspaces.form.constraintOcrHint")}
        checked={form.parsingConfig.ocrRequired}
        onCheckedChange={(checked) => patch({ parsingConfig: { ocrRequired: checked } })}
      />
    </div>
  );
}

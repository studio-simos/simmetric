// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { SwitchRow } from "@/components/ui/form-field";
import type { WorkspaceFormState } from "@/lib/workspace-form";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

/**
 * Who may bring documents in, and whether they are scanned. The DLP column is
 * update-only on the server and enabling it requires a passing evaluation:
 * the toggle stays disabled until one has passed, and says why.
 */
export function WorkspaceSharingTab({
  mode,
  form,
  patch,
  dlpPassed,
  dlpBlocked,
}: {
  mode: "create" | "edit";
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
  /** `true` only when the persisted DLP evaluation passed. */
  dlpPassed: boolean;
  /** The reason the scan cannot be enabled, when it cannot. */
  dlpBlocked: string | null;
}) {
  const { t } = useTranslation();
  // Turning the scan off is always allowed (the server accepts false
  // unconditionally); turning it on needs the passing evaluation.
  const [scanBlocked, setScanBlocked] = useState(false);

  useKeyedReset(String(dlpPassed), () => setScanBlocked(false));

  return (
    <div className="space-y-3">
      <SwitchRow
        id="workspace-member-uploads"
        label={t("knowledge.workspaces.form.allowMemberUploads")}
        hint={t("knowledge.workspaces.form.allowMemberUploadsHint")}
        checked={form.allowMemberUploads}
        onCheckedChange={(checked) => patch({ allowMemberUploads: checked })}
      />

      {mode === "edit" ? (
        <>
          <SwitchRow
            id="workspace-dlp-scan"
            label={t("knowledge.workspaces.form.dlpScan")}
            hint={t("knowledge.workspaces.form.dlpScanHint")}
            checked={form.dlpDocumentScanEnabled}
            onCheckedChange={(checked) => {
              if (checked && !dlpPassed) {
                setScanBlocked(true);
                return;
              }
              patch({ dlpDocumentScanEnabled: checked });
            }}
          />
          {!dlpPassed && dlpBlocked ? (
            <p className="text-xs text-muted-foreground">
              {t("knowledge.workspaces.form.dlpBlocked", { reason: dlpBlocked })}
            </p>
          ) : null}
          {scanBlocked ? (
            <p className="text-xs text-destructive">
              {t("knowledge.workspaces.form.dlpNotPassed")}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

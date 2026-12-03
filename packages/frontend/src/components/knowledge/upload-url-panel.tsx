// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useStageUploadUrl } from "@/queries/use-upload-drafts";
import { UploadArchiveSelect } from "./upload-destination-chooser";

const OCR_MODES = ["text", "vision", "custom"] as const;

/** Only https addresses reach the server, which checks the scheme again later. */
function normalizeHttpsUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.hostname === "") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * URL ingestion: the archive is mandatory because the server dispatches the KB
 * leg immediately, and the OCR mode is chosen here rather than in the
 * assignment chooser.
 */
export function UploadUrlPanel({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const stageUrl = useStageUploadUrl();
  const [url, setUrl] = useState("");
  const [archiveId, setArchiveId] = useState("");
  const [ocrMode, setOcrMode] = useState<string>("text");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!archiveId) {
      setError(t("knowledge.uploads.destination.archiveRequired"));
      return;
    }
    const normalized = normalizeHttpsUrl(url);
    if (normalized === null) {
      setError(t("knowledge.uploads.url.invalid"));
      return;
    }

    try {
      await stageUrl.mutateAsync({ url: normalized, archiveId, ocrMode, workspaceId });
      // The draft panel is Task 9: acknowledge the import here so the panel
      // closing does not look like a discarded submission.
      toast.success(t("knowledge.uploads.url.success"));
      onClose();
    } catch {
      // The hook already toasted the failure; the panel stays open so the
      // address can be corrected.
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border px-4 py-3">
      <div className="space-y-1">
        <Label htmlFor="upload-url">{t("knowledge.uploads.url.label")}</Label>
        <Input
          id="upload-url"
          type="url"
          placeholder={t("knowledge.uploads.url.placeholder")}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setError(null);
          }}
        />
      </div>

      <UploadArchiveSelect id="upload-url-archive" value={archiveId} onChange={setArchiveId} />

      <div className="space-y-1">
        <Label htmlFor="upload-url-ocr">{t("knowledge.uploads.ocrMode.label")}</Label>
        <Select value={ocrMode} onValueChange={setOcrMode}>
          <SelectTrigger id="upload-url-ocr">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {OCR_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {t(`knowledge.uploads.ocrMode.${mode}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="button" onClick={() => void submit()} disabled={stageUrl.isPending}>
          {t("knowledge.uploads.url.submit")}
        </Button>
      </div>
    </section>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";

export function UploadDropzone({
  onFiles,
  accept,
}: {
  onFiles: (files: File[]) => void;
  /** Advisory file picker filter; the server validates the real types. */
  accept?: string;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onFiles(Array.from(event.dataTransfer.files));
      }}
      className="rounded-2xl border border-dashed bg-transparent px-6 py-10 text-center"
    >
      <p className="text-sm text-muted-foreground">{t("knowledge.uploads.drop")}</p>
      <input
        ref={inputRef}
        type="file"
        multiple
        data-testid="dropzone-input"
        accept={accept}
        className="hidden"
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <Button type="button" className="mt-3" onClick={() => inputRef.current?.click()}>
        {t("knowledge.uploads.choose")}
      </Button>
    </div>
  );
}

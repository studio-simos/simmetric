// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/**
 * Download one chat from the sidebar row options menu. Purely presentational:
 * the in-flight state and handler live in `ThreadItem` because Radix unmounts
 * the menu content on select. Never navigates or opens the chat.
 */
export function DownloadChatMenuItem({
  downloading,
  onDownload,
}: {
  downloading: boolean;
  onDownload: () => void;
}) {
  const { t } = useTranslation();

  return (
    <DropdownMenuItem
      className="whitespace-nowrap"
      disabled={downloading}
      onSelect={onDownload}
    >
      <Download className="h-4 w-4" aria-hidden="true" />
      {downloading ? t("sidebar.thread.downloading") : t("sidebar.thread.download")}
    </DropdownMenuItem>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { toast } from "sonner";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { apiDownload } from "@/lib/api";
import { downloadChatFile } from "@/lib/chat-transfer";
import type { ChatSummary } from "@/lib/chat-types";

/**
 * Download one chat from the sidebar row options menu. The item owns its own
 * in-flight state and never navigates or opens the chat.
 */
export function DownloadChatMenuItem({
  chat,
}: {
  chat: Pick<ChatSummary, "id" | "workspaceId" | "name">;
}) {
  const { t } = useTranslation();
  const [downloading, setDownloading] = useState(false);

  const downloadChat = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadChatFile(apiDownload, chat);
    } catch {
      toast.error(t("sidebar.thread.downloadError"));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <DropdownMenuItem
      disabled={downloading}
      onSelect={() => {
        void downloadChat();
      }}
    >
      <Download className="h-4 w-4" />
      {downloading ? t("sidebar.thread.downloading") : t("sidebar.thread.download")}
    </DropdownMenuItem>
  );
}

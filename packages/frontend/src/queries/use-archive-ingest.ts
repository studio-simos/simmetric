// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { assignDraftToArchive, ingestUrlIntoArchive, stageArchiveFile } from "@/lib/archive-ingest";
import { queryKeys } from "@/lib/query-keys";

export interface IngestFileInput {
  file: File;
  workspaceId: string;
}

export interface IngestUrlInput {
  url: string;
  workspaceId: string;
}

/**
 * Staging and assignment are one action for the user: if the assignment fails
 * after a successful upload, the whole mutation fails and says so.
 */
export function useIngestArchiveFile(archiveId: string) {
  const client = useQueryClient();

  return useMutation<void, Error, IngestFileInput>({
    mutationFn: async ({ file, workspaceId }) => {
      const draftId = await stageArchiveFile({ file, workspaceId });
      await assignDraftToArchive({ draftId, archiveId });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.ocr.list(archiveId) });
    },
  });
}

export function useIngestArchiveUrl(archiveId: string) {
  const client = useQueryClient();

  return useMutation<void, Error, IngestUrlInput>({
    mutationFn: async ({ url, workspaceId }) => {
      await ingestUrlIntoArchive({ url, workspaceId, archiveId });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.ocr.list(archiveId) });
    },
  });
}

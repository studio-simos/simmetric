// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError } from "@/lib/api";
import {
  clearAttachment as clearStored,
  readAttachment,
  writeAttachment,
  type StoredAttachment,
} from "@/lib/chat-attachment-storage";
import { fetchDocumentStatus, uploadDocument } from "@/lib/upload-transport";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

export type ChatAttachmentStatus = "idle" | "uploading" | "processing" | "ready" | "error";

export interface UseChatAttachmentReturn {
  document: StoredAttachment | null;
  /** Name of the file currently uploading, so the chip can show it early. */
  pendingName: string | null;
  status: ChatAttachmentStatus;
  progress: number;
  error: string | null;
  attachFile: (file: File) => void;
  remove: () => void;
}

interface AttachmentKey {
  workspaceId: string | null;
  chatId: string | null;
}

/**
 * One document attached to the composer. Upload and ingestion polling live
 * here; the attachment is persisted per workspace+chat and stays across
 * messages until the user removes it.
 */
export function useChatAttachment(
  workspaceId: string | null,
  chatId: string | null,
  options?: { pollIntervalMs?: number },
): UseChatAttachmentReturn {
  const { t } = useTranslation();
  const [document, setDocument] = useState<StoredAttachment | null>(null);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [status, setStatus] = useState<ChatAttachmentStatus>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const uploadController = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const pollToken = useRef<{ cancelled: boolean; timer: ReturnType<typeof setTimeout> | null }>({
    cancelled: false,
    timer: null,
  });
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const stopPolling = useCallback(() => {
    pollToken.current.cancelled = true;
    if (pollToken.current.timer) clearTimeout(pollToken.current.timer);
    pollToken.current.timer = null;
  }, []);

  const poll = useCallback(
    (attached: StoredAttachment, key: AttachmentKey) => {
      stopPolling();
      const token = { cancelled: false, timer: null as ReturnType<typeof setTimeout> | null };
      pollToken.current = token;

      const tick = async () => {
        if (token.cancelled) return;
        try {
          const response = await fetchDocumentStatus(attached.id);
          if (token.cancelled) return;
          setProgress(response.progress);
          if (response.status === "completed") {
            setStatus("ready");
            return;
          }
          if (response.status === "failed" || response.status === "cancelled") {
            setStatus("error");
            setError(tRef.current("chat.attachment.failed"));
            return;
          }
          setStatus("processing");
          token.timer = setTimeout(tick, pollIntervalMs);
        } catch (failure) {
          if (token.cancelled) return;
          if (failure instanceof ApiError && failure.status === 404) {
            // Deleted elsewhere: drop it quietly, the user cannot fix it here.
            setDocument(null);
            setPendingName(null);
            setStatus("idle");
            setProgress(0);
            setError(null);
            clearStored(key.workspaceId, key.chatId);
            return;
          }
          // A transient hiccup must not kill a healthy ingestion.
          token.timer = setTimeout(tick, pollIntervalMs);
        }
      };

      void tick();
    },
    [pollIntervalMs, stopPolling],
  );

  // Switching chat or workspace switches attachment too: the new slot is read
  // while rendering the transition, so no frame shows the previous chat's file.
  useKeyedReset(
    `${workspaceId ?? ""}|${chatId ?? ""}`,
    () => {
      const stored = readAttachment(workspaceId, chatId);
      setDocument(stored);
      setPendingName(null);
      setStatus(stored ? "processing" : "idle");
      setProgress(0);
      setError(null);
    },
    { runOnMount: true },
  );

  useEffect(() => {
    generationRef.current += 1;
    const stored = readAttachment(workspaceId, chatId);
    if (stored) poll(stored, { workspaceId, chatId });
    else stopPolling();
    return () => {
      // A chat or workspace change must also abort an in-flight upload.
      uploadController.current?.abort();
      stopPolling();
    };
  }, [workspaceId, chatId, poll, stopPolling]);

  const attachFile = useCallback(
    (file: File) => {
      if (!workspaceId) return;

      const generation = generationRef.current;
      stopPolling();
      uploadController.current?.abort();
      const controller = new AbortController();
      uploadController.current = controller;

      const captured: AttachmentKey = { workspaceId, chatId };
      setDocument(null);
      setPendingName(file.name);
      setStatus("uploading");
      setProgress(0);
      setError(null);

      void (async () => {
        try {
          const uploaded = await uploadDocument({
            file,
            workspaceId: captured.workspaceId ?? "",
            signal: controller.signal,
            onProgress: (percent) => {
              if (!controller.signal.aborted && generation === generationRef.current) {
                setProgress(percent);
              }
            },
          });
          if (controller.signal.aborted || generation !== generationRef.current) return;

          const attached = { id: uploaded.id, name: uploaded.name };
          setPendingName(null);
          setDocument(attached);
          setStatus("processing");
          setProgress(uploaded.progress);
          writeAttachment(captured.workspaceId ?? "", captured.chatId, attached);
          poll(attached, captured);
        } catch (failure) {
          if (controller.signal.aborted || generation !== generationRef.current) return;
          if (failure instanceof DOMException && failure.name === "AbortError") return;
          setStatus("error");
          setError(
            failure instanceof Error ? failure.message : tRef.current("chat.attachment.failed"),
          );
        }
      })();
    },
    [workspaceId, chatId, poll, stopPolling],
  );

  const remove = useCallback(() => {
    uploadController.current?.abort();
    uploadController.current = null;
    stopPolling();
    setDocument(null);
    setPendingName(null);
    setStatus("idle");
    setProgress(0);
    setError(null);
    clearStored(workspaceId, chatId);
  }, [workspaceId, chatId, stopPolling]);

  return { document, pendingName, status, progress, error, attachFile, remove };
}

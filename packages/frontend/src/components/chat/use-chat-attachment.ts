// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiPost } from "@/lib/api";
import {
  MAX_ATTACHED_DOCUMENTS,
  readAttachments,
  writeAttachments,
  type StoredAttachment,
} from "@/lib/chat-attachment-storage";
import { fetchDocumentStatus, uploadDocument } from "@/lib/upload-transport";
import { useKeyedReset } from "@/hooks/use-keyed-reset";

export type ChatAttachmentStatus =
  | "uploading"
  | "processing"
  | "ready"
  | "cancelled"
  | "error";

/** One document in the composer, tracked independently of the others. */
export interface AttachedDocument {
  /** Stable client-only identity: survives the id becoming known. */
  key: string;
  /** Server id, known once the upload succeeds. */
  id: string | null;
  name: string;
  status: ChatAttachmentStatus;
  progress: number;
  error: string | null;
}

export interface UseChatAttachmentReturn {
  documents: AttachedDocument[];
  /** True while a new document can still be added (D-01 cap). */
  canAttach: boolean;
  attachFiles: (files: File[]) => void;
  /** Retry an errored entry: re-upload the retained File or re-poll when an id exists. */
  retry: (key: string) => void;
  remove: (key: string) => void;
}

interface AttachmentKey {
  workspaceId: string | null;
  chatId: string | null;
}

interface PollToken {
  cancelled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  attempts: number;
}

/** Where an errored entry failed — drives what retry must do (WR-03). */
type AttachmentErrorSource = "upload" | "poll" | "server";

/**
 * Storage only ever holds id-bearing, non-cancelled entries (a draft cannot
 * resume an upload, and a cancelled document must not resurrect on reload).
 */
function storedFrom(documents: AttachedDocument[]): StoredAttachment[] {
  return documents
    .filter(
      (doc): doc is AttachedDocument & { id: string } =>
        doc.id !== null && doc.status !== "cancelled",
    )
    .map((doc) => ({ id: doc.id, name: doc.name }));
}

/** Cancelled entries stay visible until removed but do not consume a cap slot. */
function activeDocumentCount(documents: readonly AttachedDocument[]): number {
  return documents.filter((doc) => doc.status !== "cancelled").length;
}

/**
 * Up to `MAX_ATTACHED_DOCUMENTS` documents attached to the composer. Each file
 * owns its upload, its ingestion poll and its error; the selection is persisted
 * per workspace+chat and stays across messages until the user removes it.
 */
export function useChatAttachment(
  workspaceId: string | null,
  chatId: string | null,
  options?: { pollIntervalMs?: number; maxPollAttempts?: number },
): UseChatAttachmentReturn {
  const { t } = useTranslation();
  const [documents, setDocuments] = useState<AttachedDocument[]>([]);

  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const maxPollAttempts = options?.maxPollAttempts ?? 40;
  /** Latest list, readable synchronously from async callbacks. */
  const documentsRef = useRef<AttachedDocument[]>([]);
  /** One upload controller per entry key. */
  const uploadsRef = useRef<Map<string, AbortController>>(new Map());
  /** Original File per entry key, retained so a failed upload can be retried. */
  const filesRef = useRef<Map<string, File>>(new Map());
  /** Why an entry last errored — disambiguates re-poll vs re-upload (WR-03). */
  const errorSourceRef = useRef<Map<string, AttachmentErrorSource>>(new Map());
  /** One poll token per document id. */
  const pollsRef = useRef<Map<string, PollToken>>(new Map());
  /** Bumped on every scope switch/unmount: a stale callback does nothing. */
  const generationRef = useRef(0);
  const keySeqRef = useRef(0);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const nextKey = useCallback((): string => {
    keySeqRef.current += 1;
    return `doc-${keySeqRef.current}`;
  }, []);

  const setDocumentsSynced = useCallback(
    (updater: (previous: AttachedDocument[]) => AttachedDocument[]): void => {
      const next = updater(documentsRef.current);
      documentsRef.current = next;
      setDocuments(next);
    },
    [],
  );

  const updateEntry = useCallback(
    (key: string, patch: Partial<AttachedDocument>): void => {
      setDocumentsSynced((previous) =>
        previous.map((doc) => (doc.key === key ? { ...doc, ...patch } : doc)),
      );
    },
    [setDocumentsSynced],
  );

  const stopPoll = useCallback((documentId: string): void => {
    const token = pollsRef.current.get(documentId);
    if (!token) return;
    token.cancelled = true;
    if (token.timer) clearTimeout(token.timer);
    pollsRef.current.delete(documentId);
  }, []);

  const stopAllPolls = useCallback((): void => {
    for (const documentId of [...pollsRef.current.keys()]) stopPoll(documentId);
  }, [stopPoll]);

  const abortAllUploads = useCallback((): void => {
    for (const controller of uploadsRef.current.values()) controller.abort();
    uploadsRef.current.clear();
  }, []);

  const poll = useCallback(
    (documentId: string, entryKey: string, attachmentKey: AttachmentKey): void => {
      stopPoll(documentId);
      const token: PollToken = { cancelled: false, timer: null, attempts: 0 };
      pollsRef.current.set(documentId, token);

      const giveUp = (): void => {
        errorSourceRef.current.set(entryKey, "poll");
        updateEntry(entryKey, {
          status: "error",
          error: tRef.current("chat.attachment.processingTimeout"),
        });
        stopPoll(documentId);
      };

      const tick = async () => {
        if (token.cancelled) return;
        token.attempts += 1;
        try {
          const response = await fetchDocumentStatus(documentId);
          if (token.cancelled) return;
          if (response.status === "completed") {
            updateEntry(entryKey, { status: "ready", progress: response.progress });
            return;
          }
          if (response.status === "cancelled") {
            updateEntry(entryKey, { status: "cancelled", error: null });
            stopPoll(documentId);
            if (attachmentKey.workspaceId) {
              writeAttachments(
                attachmentKey.workspaceId,
                attachmentKey.chatId,
                storedFrom(documentsRef.current),
              );
            }
            return;
          }
          if (response.status === "failed") {
            errorSourceRef.current.set(entryKey, "server");
            updateEntry(entryKey, {
              status: "error",
              error: tRef.current("chat.attachment.failed"),
            });
            stopPoll(documentId);
            return;
          }
          if (token.attempts >= maxPollAttempts) {
            giveUp();
            return;
          }
          updateEntry(entryKey, { status: "processing", progress: response.progress });
          token.timer = setTimeout(tick, pollIntervalMs);
        } catch (failure) {
          if (token.cancelled) return;
          if (failure instanceof ApiError && failure.status === 404) {
            // Deleted elsewhere: drop ONLY this entry and rewrite the draft.
            setDocumentsSynced((previous) => previous.filter((doc) => doc.key !== entryKey));
            pollsRef.current.delete(documentId);
            if (attachmentKey.workspaceId) {
              writeAttachments(
                attachmentKey.workspaceId,
                attachmentKey.chatId,
                storedFrom(documentsRef.current),
              );
            }
            return;
          }
          // A transient hiccup must not kill a healthy ingestion, but the
          // attempt cap still bounds it so a stuck document cannot spin forever.
          if (token.attempts >= maxPollAttempts) {
            giveUp();
            return;
          }
          token.timer = setTimeout(tick, pollIntervalMs);
        }
      };

      void tick();
    },
    [maxPollAttempts, pollIntervalMs, setDocumentsSynced, stopPoll, updateEntry],
  );

  // Switching chat or workspace switches the draft too: the new list is read
  // while rendering the transition, so no frame shows the previous chat's files.
  useKeyedReset(
    `${workspaceId ?? ""}|${chatId ?? ""}`,
    () => {
      const entries: AttachedDocument[] = readAttachments(workspaceId, chatId).map((stored) => ({
        key: nextKey(),
        id: stored.id,
        name: stored.name,
        status: "processing",
        progress: 0,
        error: null,
      }));
      documentsRef.current = entries;
      setDocuments(entries);
    },
    { runOnMount: true },
  );

  useEffect(() => {
    generationRef.current += 1;
    // A chat/workspace change aborts the previous scope's uploads and polls.
    abortAllUploads();
    stopAllPolls();

    const attachmentKey: AttachmentKey = { workspaceId, chatId };
    for (const entry of documentsRef.current) {
      if (entry.id) poll(entry.id, entry.key, attachmentKey);
    }

    return () => {
      generationRef.current += 1;
      abortAllUploads();
      stopAllPolls();
    };
  }, [workspaceId, chatId, poll, stopAllPolls, abortAllUploads]);

  const startUpload = useCallback(
    (entryKey: string, file: File, attachmentKey: AttachmentKey): void => {
      const generation = generationRef.current;
      const controller = new AbortController();
      uploadsRef.current.set(entryKey, controller);
      errorSourceRef.current.delete(entryKey);
      updateEntry(entryKey, { status: "uploading", progress: 0, error: null });

      void (async () => {
        try {
          const uploaded = await uploadDocument({
            file,
            workspaceId: attachmentKey.workspaceId as string,
            signal: controller.signal,
            onProgress: (percent) => {
              if (!controller.signal.aborted && generation === generationRef.current) {
                updateEntry(entryKey, { progress: percent });
              }
            },
          });
          if (controller.signal.aborted || generation !== generationRef.current) return;
          if (uploadsRef.current.get(entryKey) === controller) {
            uploadsRef.current.delete(entryKey);
          }

          updateEntry(entryKey, {
            id: uploaded.id,
            name: uploaded.name,
            status: "processing",
            progress: uploaded.progress,
          });
          if (attachmentKey.workspaceId) {
            writeAttachments(
              attachmentKey.workspaceId,
              attachmentKey.chatId,
              storedFrom(documentsRef.current),
            );
          }
          poll(uploaded.id, entryKey, attachmentKey);
        } catch (failure) {
          if (uploadsRef.current.get(entryKey) === controller) {
            uploadsRef.current.delete(entryKey);
          }
          if (controller.signal.aborted || generation !== generationRef.current) return;
          if (failure instanceof DOMException && failure.name === "AbortError") return;
          errorSourceRef.current.set(entryKey, "upload");
          updateEntry(entryKey, {
            status: "error",
            error:
              failure instanceof Error ? failure.message : tRef.current("chat.attachment.failed"),
          });
        }
      })();
    },
    [poll, updateEntry],
  );

  const attachFiles = useCallback(
    (files: File[]): void => {
      if (!workspaceId) return;
      const remaining = MAX_ATTACHED_DOCUMENTS - activeDocumentCount(documentsRef.current);
      if (remaining <= 0) return;
      const accepted = files.slice(0, remaining);
      if (accepted.length === 0) return;

      const attachmentKey: AttachmentKey = { workspaceId, chatId };

      for (const file of accepted) {
        const entryKey = nextKey();
        filesRef.current.set(entryKey, file);
        setDocumentsSynced((previous) => [
          ...previous,
          {
            key: entryKey,
            id: null,
            name: file.name,
            status: "uploading",
            progress: 0,
            error: null,
          },
        ]);
        startUpload(entryKey, file, attachmentKey);
      }
    },
    [workspaceId, chatId, nextKey, setDocumentsSynced, startUpload],
  );

  const retry = useCallback(
    (key: string): void => {
      const entry = documentsRef.current.find((doc) => doc.key === key);
      if (!entry) return;
      // Settled entries have nothing to retry.
      if (entry.status === "ready" || entry.status === "cancelled") return;

      const attachmentKey: AttachmentKey = { workspaceId, chatId };
      const retained = filesRef.current.get(key);
      const errorSource = errorSourceRef.current.get(key);
      // WR-03: an entry with no server id failed during upload — re-upload
      // the retained File under the same entry key. A server-reported
      // ingestion failure is terminal, so a retained original is re-uploaded
      // as well. Any other error with a document id (poll timeout, transient
      // poll failure) re-polls the existing document instead of restarting
      // ingestion from zero and orphaning the original row.
      const reupload =
        retained !== undefined &&
        (entry.id === null || (entry.status === "error" && errorSource === "server"));
      if (reupload) {
        uploadsRef.current.get(key)?.abort();
        uploadsRef.current.delete(key);
        errorSourceRef.current.delete(key);
        startUpload(key, retained, attachmentKey);
        return;
      }
      if (entry.id) {
        errorSourceRef.current.delete(key);
        updateEntry(key, { status: "processing", error: null });
        poll(entry.id, entry.key, attachmentKey);
      }
    },
    [workspaceId, chatId, startUpload, updateEntry, poll],
  );

  const remove = useCallback(
    (key: string): void => {
      const entry = documentsRef.current.find((doc) => doc.key === key);
      if (!entry) return;
      filesRef.current.delete(key);
      errorSourceRef.current.delete(key);

      const abortLocal = (): void => {
        uploadsRef.current.get(key)?.abort();
        uploadsRef.current.delete(key);
        if (entry.id) stopPoll(entry.id);
      };

      const rewriteStorage = (): void => {
        if (workspaceId) {
          writeAttachments(workspaceId, chatId, storedFrom(documentsRef.current));
        }
      };

      // Settled entries are a pure detach: never cancel a ready/terminal document.
      if (
        entry.status === "ready" ||
        entry.status === "cancelled" ||
        entry.status === "error"
      ) {
        abortLocal();
        setDocumentsSynced((previous) => previous.filter((doc) => doc.key !== key));
        rewriteStorage();
        return;
      }

      // An upload still in flight with no server id has nothing to cancel remotely.
      if (entry.status === "uploading" && !entry.id) {
        abortLocal();
        updateEntry(key, { status: "cancelled", error: null });
        rewriteStorage();
        return;
      }

      const documentId = entry.id;
      if (!documentId) {
        abortLocal();
        updateEntry(key, { status: "cancelled", error: null });
        rewriteStorage();
        return;
      }

      // Cooperative cancel: stop local work, then ask the server to flip the row.
      abortLocal();
      const generation = generationRef.current;
      const attachmentKey: AttachmentKey = { workspaceId, chatId };

      void (async () => {
        try {
          await apiPost<unknown>(`/documents/${documentId}/cancel`, {});
          if (generation !== generationRef.current) return;
          updateEntry(key, { status: "cancelled", error: null });
          rewriteStorage();
        } catch (failure) {
          if (generation !== generationRef.current) return;
          if (failure instanceof ApiError && failure.status === 404) {
            // Deleted elsewhere: drop only this entry and rewrite the draft.
            setDocumentsSynced((previous) => previous.filter((doc) => doc.key !== key));
            rewriteStorage();
            return;
          }
          if (failure instanceof ApiError && failure.status === 409) {
            // Already terminal on the server: reconcile with its authoritative state.
            try {
              const response = await fetchDocumentStatus(documentId);
              if (generation !== generationRef.current) return;
              if (response.status === "completed") {
                updateEntry(key, {
                  status: "ready",
                  progress: response.progress,
                  error: null,
                });
              } else if (response.status === "failed") {
                errorSourceRef.current.set(key, "server");
                updateEntry(key, {
                  status: "error",
                  error: tRef.current("chat.attachment.failed"),
                });
              } else if (response.status === "cancelled") {
                updateEntry(key, { status: "cancelled", error: null });
              } else {
                poll(documentId, key, attachmentKey);
                return;
              }
              rewriteStorage();
              return;
            } catch {
              if (generation !== generationRef.current) return;
              poll(documentId, key, attachmentKey);
              return;
            }
          }
          // Cancel failed: do not claim cancellation; keep processing and re-poll.
          poll(documentId, key, attachmentKey);
        }
      })();
    },
    [workspaceId, chatId, stopPoll, setDocumentsSynced, updateEntry, poll],
  );

  return {
    documents,
    canAttach: activeDocumentCount(documents) < MAX_ATTACHED_DOCUMENTS,
    attachFiles,
    retry,
    remove,
  };
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { readStoredTheme } from "./appearance";
import { useSettingsStore } from "./settings-store";
import type {
  LocalChatFolder as ChatFolder,
  LocalChatMessage as ChatMessage,
  LocalChatThread as ChatThread,
  SortOrder,
  Feedback,
  MessageStatus,
  Preferences,
  Profile,
  Theme,
} from "./chat-types";

interface Generating {
  threadId: string;
  messageId: string;
}

interface ChatState {
  threads: ChatThread[];
  folders: ChatFolder[];
  sortOrder: SortOrder;
  setSortOrder: (order: SortOrder) => void;
  createFolder: (id: string, name: string) => void;
  renameFolder: (id: string, name: string) => void;
  deleteFolder: (id: string) => void;
  moveThread: (threadId: string, folderId: string | null) => void;
  theme: Theme;
  profile: Profile;
  preferences: Preferences;
  setProfile: (profile: Profile) => void;
  setPreferences: (patch: Partial<Preferences>) => void;
  hydrated: boolean;
  generating: Generating | null;
  createThread: (id: string, title: string) => void;
  renameThread: (id: string, title: string) => void;
  deleteThread: (id: string) => void;
  clearAll: () => void;
  addMessage: (threadId: string, message: ChatMessage) => void;
  removeMessage: (threadId: string, messageId: string) => void;
  updateMessage: (
    threadId: string,
    messageId: string,
    patch: Partial<Pick<ChatMessage, "content" | "status" | "feedback">>,
  ) => void;
  appendToMessage: (threadId: string, messageId: string, chunk: string) => void;
  setFeedback: (threadId: string, messageId: string, feedback: Feedback) => void;
  setGenerating: (generating: Generating | null) => void;
  setTheme: (theme: Theme) => void;
}

const mapThread = (
  threads: ChatThread[],
  id: string,
  fn: (thread: ChatThread) => ChatThread,
): ChatThread[] => threads.map((t) => (t.id === id ? fn(t) : t));

export const useChatStore = create<ChatState>()(
  persist(
    (set) => ({
      threads: [],
      folders: [],
      sortOrder: "updated-desc",
      setSortOrder: (sortOrder) => set({ sortOrder }),
      createFolder: (id, name) =>
        set((s) => ({
          folders: [...s.folders, { id, name, createdAt: Date.now() }],
        })),
      renameFolder: (id, name) =>
        set((s) => ({
          folders: s.folders.map((f) => (f.id === id ? { ...f, name } : f)),
        })),
      deleteFolder: (id) =>
        set((s) => ({
          folders: s.folders.filter((f) => f.id !== id),
          threads: s.threads.map((t) =>
            t.folderId === id ? { ...t, folderId: null } : t,
          ),
        })),
      moveThread: (threadId, folderId) =>
        set((s) => ({
          threads: mapThread(s.threads, threadId, (t) => ({ ...t, folderId })),
        })),
      theme: "dark",
      profile: { name: "Mario Rossi" },
      preferences: {
        fontSize: "medium",
        enterToSend: true,
        replySpeed: "normal",
      },
      setProfile: (profile) => set({ profile }),
      setPreferences: (patch) =>
        set((s) => ({ preferences: { ...s.preferences, ...patch } })),
      hydrated: false,
      generating: null,
      createThread: (id, title) =>
        set((s) => {
          const now = Date.now();
          return {
            threads: [
              { id, title, createdAt: now, updatedAt: now, messages: [] },
              ...s.threads,
            ],
          };
        }),
      renameThread: (id, title) =>
        set((s) => ({
          threads: mapThread(s.threads, id, (t) => ({ ...t, title })),
        })),
      deleteThread: (id) =>
        set((s) => ({ threads: s.threads.filter((t) => t.id !== id) })),
      clearAll: () => set({ threads: [], folders: [] }),
      addMessage: (threadId, message) =>
        set((s) => ({
          threads: mapThread(s.threads, threadId, (t) => ({
            ...t,
            updatedAt: Date.now(),
            messages: [...t.messages, message],
          })),
        })),
      removeMessage: (threadId, messageId) =>
        set((s) => ({
          threads: mapThread(s.threads, threadId, (t) => ({
            ...t,
            messages: t.messages.filter((m) => m.id !== messageId),
          })),
        })),
      updateMessage: (threadId, messageId, patch) =>
        set((s) => ({
          threads: mapThread(s.threads, threadId, (t) => ({
            ...t,
            messages: t.messages.map((m) =>
              m.id === messageId ? { ...m, ...patch } : m,
            ),
          })),
        })),
      appendToMessage: (threadId, messageId, chunk) =>
        set((s) => ({
          threads: mapThread(s.threads, threadId, (t) => ({
            ...t,
            messages: t.messages.map((m) =>
              m.id === messageId ? { ...m, content: m.content + chunk } : m,
            ),
          })),
        })),
      setFeedback: (threadId, messageId, feedback) =>
        set((s) => ({
          threads: mapThread(s.threads, threadId, (t) => ({
            ...t,
            messages: t.messages.map((m) =>
              m.id === messageId ? { ...m, feedback } : m,
            ),
          })),
        })),
      setGenerating: (generating) => set({ generating }),
      setTheme: (theme) => set({ theme }),
    }),
    {
      name: "simmetric-chat",
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({
        threads: s.threads,
        folders: s.folders,
        sortOrder: s.sortOrder,
        theme: s.theme,
        profile: s.profile,
        preferences: s.preferences,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ChatState>;
        const fixStatus = (status: MessageStatus): MessageStatus =>
          status === "streaming" ? "stopped" : status;
        return {
          ...current,
          // Phase 256 (CR-01): the persisted store is untrusted — a value from
          // an older build or a tampered entry must not reach `THEME_ICONS[...]`
          // (an unknown key renders `undefined` and its element throws, taking
          // the whole page down through the error boundary). `readStoredTheme`
          // is the same sanitizer `appearance.ts` uses; anything unusable is dark.
          theme: readStoredTheme(p.theme ?? current.theme),
          folders: p.folders ?? current.folders,
          sortOrder: p.sortOrder ?? current.sortOrder,
          profile: p.profile ?? current.profile,
          preferences: { ...current.preferences, ...p.preferences },
          threads: (p.threads ?? []).map((t) => ({
            ...t,
            messages: t.messages.map((m) => ({
              ...m,
              status: fixStatus(m.status),
            })),
          })),
        };
      },
    },
  ),
);

export const hydrateChatStore = async (): Promise<void> => {
  await useChatStore.persist.rehydrate();
  await useSettingsStore.persist.rehydrate();
  useChatStore.setState({ hydrated: true });
};

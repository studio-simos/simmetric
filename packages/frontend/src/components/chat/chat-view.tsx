// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, Columns2, MessageSquareOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChatConsole, type ChatConsoleTab } from "@/components/chat/chat-console";
import { ChatStatusBanner } from "@/components/chat/chat-status-banner";
import { NoWorkspaceBanner } from "@/components/chat/no-workspace-banner";
import { ProviderStatusBanner } from "@/components/chat/provider-status-banner";
import { OfflineNotice } from "@/components/pwa/offline-notice";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs, type BreadcrumbItem } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Composer } from "@/components/chat/composer";
import { ImageRequestCard } from "@/components/chat/image-request-card";
import { useChatImageGroups } from "@/components/chat/image-request-cards";
import { ModelSelector } from "@/components/chat/model-selector";
import { PlanBanner } from "@/components/chat/plan-banner";
import { Skeleton } from "@/components/ui/skeleton";
import { useAutoLoadOnVisible } from "@/hooks/use-auto-load-on-visible";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useAppName } from "@/hooks/use-app-name";
import { useMounted } from "@/hooks/use-mounted";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { useModelCompareShortcut } from "@/hooks/use-model-compare-shortcut";
import { useAvailableModels } from "@/queries/use-available-models";
import { meQueryOptions, useMe } from "@/queries/use-auth";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import { useMcpConnectionList } from "@/queries/use-mcp-connections";
import { useSkillCatalog } from "@/queries/use-skills";
import type { ModelSelection } from "@/lib/available-models";
import { resolveChatModel } from "@/lib/chat-model-chain";
import { readActiveModel } from "@/lib/model-preference";
import { isMacPlatform, shortcutLabel } from "@/lib/model-compare";
import { adoptAttachments } from "@/lib/chat-attachment-storage";
import { adoptComposerDraft } from "@/lib/chat-composer-storage";
import { flattenMessagePages } from "@/lib/chat-messages-cache";
import { compareTimelineEntries, type TimelineEntry } from "@/lib/chat-timeline";
import {
  adoptArchiveDraft,
  MAX_ATTACHED_ARCHIVES,
  readArchiveDraft,
  writeArchiveDraft,
} from "@/lib/chat-archive-storage";
import {
  isChatErrorCode,
  type ChatMessage,
  type ChatSummary,
  type MessageStatus,
} from "@/lib/chat-types";
import { isChatMissing } from "@/lib/chat-view-state";
import {
  isPrivacyTargetLive,
  privacyWindowForMessage,
  type ChatPrivacyTarget,
} from "@/lib/console-privacy-window";
import { queryKeys } from "@/lib/query-keys";
import { useChat, useChatMessages, useChats, useUpdateChatModel } from "@/queries/use-chats";
import { useRegenerateLast } from "@/queries/use-chat-mutations";
import {
  prependChatSummary,
  reconcileAdoptedMessages,
  seedAdoptedChatMessages,
  useSendChatMessage,
} from "@/queries/use-chat-messages";
import { useWorkspaces } from "@/queries/use-workspaces";
import { ChatMessageItem } from "./chat-message";
import { useChatAttachment, type AttachedDocument } from "./use-chat-attachment";
import { Welcome } from "./welcome";

/**
 * The way to the comparison, in the header next to the title: the shortcut
 * alone would be a feature nobody discovers.
 */
const subscribeNever = () => () => {};

/** Deep-link best-effort bound (D-08): at most 10 pages × 50 messages. */
const DEEP_LINK_PAGE_CAP = 10;
/** How long the transient deep-link ring stays on screen. */
const DEEP_LINK_HIGHLIGHT_MS = 2000;

/**
 * The chord as this platform writes it. `navigator` does not exist during the
 * server render, so the server snapshot says Ctrl and hydration corrects it —
 * an external store is how a browser-only value is read without setting state
 * from an effect.
 */
function useShortcutLabel(): string {
  return useSyncExternalStore(
    subscribeNever,
    () => shortcutLabel(isMacPlatform(navigator.userAgent)),
    () => "Ctrl+Shift+M",
  );
}

function CompareButton() {
  const { t } = useTranslation();
  const label = t("modelCompare.openHint", { keys: useShortcutLabel() });

  return (
    <Link
      to="/model-compare"
      aria-label={label}
      title={label}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Columns2 className="h-4 w-4" />
    </Link>
  );
}

/**
 * The header row. `consoleSlot` is a slot rather than a prop bag so this stays
 * a hook-free presentational function while `ChatView` owns the Console state.
 */
function Header({
  items,
  consoleSlot,
}: {
  items: BreadcrumbItem[];
  consoleSlot: ReactNode;
}) {
  return (
    <PageHeader
      sticky={false}
      triggerClassName="h-9 w-9 text-muted-foreground hover:text-foreground"
      actions={
        <>
          {consoleSlot}
          <CompareButton />
          <PageActions className="ml-0" />
        </>
      }
    >
      <PageBreadcrumbs items={items} />
    </PageHeader>
  );
}

function LoadingState() {
  return (
    <div className="mx-auto w-full max-w-3xl flex-1 space-y-8 px-4 py-10">
      <Skeleton className="ml-auto h-10 w-2/5 rounded-3xl" />
      <div className="flex gap-4">
        <Skeleton className="h-8 w-8 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
    </div>
  );
}

export function ChatView({
  threadId,
  messageId,
}: {
  threadId?: string;
  messageId?: string | undefined;
}) {
  const { t } = useTranslation();
  const reach = useBreadcrumbReachability();
  const appName = useAppName();
  // PWA-03: offline disables the send; reconnection re-enables it.
  const isOnline = useOnlineStatus();
  const navigate = useNavigate();
  useModelCompareShortcut();
  const workspacesQuery = useWorkspaces();
  const workspaces = workspacesQuery.data;
  const { workspaceId } = useCurrentWorkspace(workspaces);
  // The MCP scope filter reads both keys: a connection is in scope by
  // workspace or by project, never by a global connection (both null).
  const projectId = workspaces?.find((workspace) => workspace.id === workspaceId)?.projectId ?? null;
  // Phase 270 (D-11/D-13, T-270-18): connector skills are filtered out
  // server-side when the workspace has no authorized OAuth connection. The
  // palette hint is derived only from the non-secret normalized fields, and
  // only admin callers with an active workspace read the statuses list.
  const me = useMe();
  const canManageMcp = (me.data?.permissions ?? []).includes("admin:settings");
  const mcpConnectionsQuery = useMcpConnectionList(canManageMcp && workspaceId !== null, {
    staleTime: 30_000,
  });
  const hiddenConnectorProviders = useMemo(() => {
    if (workspaceId === null) return [];
    const providersWithRows = new Set<string>();
    const availableProviders = new Set<string>();
    for (const connection of mcpConnectionsQuery.data?.connections ?? []) {
      if (connection.authType !== "oauth") continue;
      const provider = connection.oauthProvider;
      if (provider === null || provider.length === 0) continue;
      // Any OAuth row for a provider means the palette should explain that
      // connector skills may be hidden for this workspace.
      providersWithRows.add(provider);
      // Same predicate as server `hasAuthorizedProviderConnection`: workspace
      // scoped or global (both parents null); enabled; persisted `authorized`.
      // `expiring` is the wire-derived state of a persisted `authorized` row.
      const inWorkspaceScope =
        connection.workspaceId === workspaceId ||
        (connection.workspaceId === null && connection.projectId === null);
      const authorized =
        connection.oauthStatus === "authorized" || connection.oauthStatus === "expiring";
      if (inWorkspaceScope && connection.enabled && authorized) {
        availableProviders.add(provider);
      }
    }
    return [...providersWithRows]
      .filter((provider) => !availableProviders.has(provider))
      .sort();
  }, [mcpConnectionsQuery.data, workspaceId]);
  // D-07: the Console starts closed on every load. A plain `useState(false)` is
  // the whole seed — nothing reads storage at import, so the server render and
  // the first client render agree and hydration cannot diverge.
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleTab, setConsoleTab] = useState<ChatConsoleTab>("tokens");
  // The Privacy selection: the message whose badge opened the Console plus the
  // turn window derived from its neighbours. Ephemeral, never persisted.
  const [privacyTarget, setPrivacyTarget] = useState<ChatPrivacyTarget | null>(null);
  // D-05/Pitfall 8: a chat or thread switch closes the Console and clears the
  // Privacy selection in the same render that changes the scope. An effect
  // would run a render too late — the ledger read for the new chat would
  // already have been enabled with the previous chat's turn window.
  const consoleScope = workspaceId === null ? null : `${workspaceId}|${threadId ?? "new"}`;
  const [knownScope, setKnownScope] = useState<string | null>(consoleScope);
  if (consoleScope !== knownScope) {
    setKnownScope(consoleScope);
    // The first resolved scope is the warm-up, not a switch: nothing to clear.
    // A transition to `null` (the active workspace disappeared) is a real
    // switch: it must close the panel and drop the dead scope's selection,
    // otherwise the user is left on three permanently disabled reads.
    if (knownScope !== null) {
      setConsoleOpen(false);
      setConsoleTab("tokens");
      setPrivacyTarget(null);
    }
  }
  const chatsQuery = useChats(workspaceId);
  const chats = chatsQuery.data ?? [];
  const chatsLoading = chatsQuery.isLoading;
  const chatFromList = threadId ? chats.find((item) => item.id === threadId) : undefined;
  // Audit fix: the sidebar list is paginated (100 per page) — a deep-linked
  // chat beyond the first page resolves through the single-chat endpoint
  // instead of being declared missing.
  const needsChatLookup =
    threadId !== undefined && chatFromList === undefined && !chatsLoading;
  const chatDetailQuery = useChat(workspaceId, needsChatLookup ? (threadId ?? null) : null);
  const chat = chatFromList ?? chatDetailQuery.data;
  const messagesQuery = useChatMessages(workspaceId, chat && threadId ? threadId : null);
  // D-04/D-07: synthetic image request cards, merged into the timeline by
  // request time — never ChatMessage rows. One read per chat; each card polls
  // its own status route.
  const imageGroups = useChatImageGroups(workspaceId, threadId ?? null);

  const availableModelsQuery = useAvailableModels();
  const availableModels = availableModelsQuery.data ?? [];
  // D-06: only a load failure with no cached data is a blocking error; a failed
  // background refetch keeps the cached list rendered (TanStack v5 sets
  // isError while keeping data).
  const modelsLoadError =
    availableModelsQuery.isError && availableModelsQuery.data === undefined;
  // D-04: "no usable model" — the catalog resolved without error and is empty.
  const noProvider =
    !availableModelsQuery.isLoading &&
    !modelsLoadError &&
    availableModels.length === 0;
  // Warm on mount, not on the first `/`: a slash invocation typed before the
  // catalog resolves would send without `skillCall` (RESEARCH Pitfall 4).
  const skillsQuery = useSkillCatalog();
  // D-08: only invocable skills resolve — custom ∪ accessible, enabled, and
  // scoped to this workspace or global. `builtin` is never a `/slug` target.
  // Memoized on the catalog + workspace: a fresh array on every streaming
  // render would invalidate the composer's palette memo and reset the
  // highlight to row 0 mid-navigation.
  const invocableSkills = useMemo(
    () =>
      [...(skillsQuery.data?.custom ?? []), ...(skillsQuery.data?.accessible ?? [])].filter(
        (skill) =>
          skill.isEnabled && (skill.workspaceId === null || skill.workspaceId === workspaceId),
      ),
    [skillsQuery.data, workspaceId],
  );
  const updateChatModel = useUpdateChatModel(workspaceId);
  // D-04: the explicit pick belongs to this chat and resets on a workspace or
  // chat switch; it is never seeded from browser storage.
  const [localSelection, setLocalSelection] = useState<ModelSelection | null>(null);
  useKeyedReset(`${workspaceId ?? ""}|${threadId ?? "new"}`, () => setLocalSelection(null));
  // D-03/D-04: the browser preference is read only after mount so the server
  // render and the first client render agree (no hydration mismatch). Only
  // Strumenti → Scegli modello writes it.
  const mounted = useMounted();
  const [userPreference, setUserPreference] = useState<ModelSelection | null>(null);
  useEffect(() => {
    if (!mounted) return;
    setUserPreference(readActiveModel());
  }, [mounted]);

  // A saved chat pin is the chat's own model: both fields non-empty and the
  // `"default"` / `""` sentinels are "no pin" (D-04/D-05).
  const persistedProviderId = (chat?.providerId ?? "").trim();
  const persistedModel = (chat?.model ?? "").trim();
  const persistedSelection: ModelSelection | null =
    persistedProviderId !== "" && persistedModel !== "" && persistedModel !== "default"
      ? { providerId: persistedProviderId, model: persistedModel }
      : null;
  // D-05: the active workspace's default; empty / `"default"` model values are
  // treated as absent. Only the authenticated workspace list is consulted
  // (T-272-04).
  const workspaceAgentConfig =
    workspaces?.find((workspace) => workspace.id === workspaceId)?.agentConfig ?? null;
  const workspaceModel = (workspaceAgentConfig?.model ?? "").trim();
  const workspaceProvider = (workspaceAgentConfig?.providerId ?? "").trim();
  const workspaceSelection =
    workspaceModel !== "" && workspaceModel !== "default"
      ? {
          providerId:
            workspaceProvider === "" || workspaceProvider === "default"
              ? null
              : workspaceProvider,
          model: workspaceModel,
        }
      : null;

  const selectedModel = resolveChatModel({
    models: availableModels,
    localSelection,
    chatSelection: persistedSelection,
    userPreference,
    workspaceSelection,
  });
  // WR-02: the "unavailable" notice describes a fallback, never the user's own
  // valid pick while the chat list refetch (PATCH result) is still in flight.
  const staleSelection =
    localSelection === null &&
    persistedSelection !== null &&
    (selectedModel === null ||
      selectedModel.providerId !== persistedSelection.providerId ||
      selectedModel.name !== persistedSelection.model);

  const queryClient = useQueryClient();
  // Snapshot of the new-chat turn taken at send time, readable synchronously
  // by `onChatCreated` even if `done` lands before the state re-render.
  const pendingTurnRef = useRef<{
    createdAt: string;
    text: string;
    skillCall?: { slug: string; params: Record<string, string> };
  } | null>(null);
  // WR-11: raw typed text handed back to the composer when a failed/stopped
  // run never persisted the user row. Monotonic seq makes each restore apply.
  const [draftRecovery, setDraftRecovery] = useState<{ text: string; seq: number } | null>(null);
  const sendChat = useSendChatMessage({
    workspaceId,
    chatId: threadId ?? null,
    onDraftRestore: (text) => {
      setDraftRecovery((previous) => ({
        text,
        seq: (previous?.seq ?? 0) + 1,
      }));
    },
    onChatCreated: (createdId, finalState) => {
      // D-01: seed the created chat's caches before navigating so the
      // remounted view renders the turn without a skeleton or not-found flash.
      if (workspaceId) {
        const createdAt = pendingTurnRef.current?.createdAt ?? pendingCreatedAt;
        seedAdoptedChatMessages(queryClient, workspaceId, createdId, {
          createdAt,
          ...(readyAttachments.length > 0 ? { attachments: readyAttachments } : {}),
          state: finalState,
        });
        const summary: ChatSummary = {
          id: createdId,
          // WR-03: mirror the server's masked canonical title; never seed the
          // raw prompt (which may carry a secret) into the chats-list cache.
          name: (finalState.done?.userMessage?.content ?? t("chat.newChat"))
            .trim()
            .slice(0, 50),
          workspaceId,
          createdAt,
          updatedAt: createdAt,
          ...(selectionForRequest
            ? { providerId: selectionForRequest.providerId, model: selectionForRequest.model }
            : {}),
        };
        prependChatSummary(queryClient, workspaceId, summary);
        // The drafts attached before the chat existed belong to this chat.
        adoptAttachments(workspaceId, createdId);
        adoptArchiveDraft(workspaceId, createdId);
        const meUserId = me.data?.id ?? null;
        if (meUserId) {
          adoptComposerDraft(meUserId, workspaceId, createdId);
        } else {
          // WR-01: `me` can still be loading on a cold open; wait for the
          // shared query instead of dropping the new-chat draft.
          void queryClient
            .ensureQueryData(meQueryOptions)
            .then((user) => adoptComposerDraft(user.id, workspaceId, createdId))
            .catch(() => undefined);
        }
      }
      void navigate({ to: "/chat/$threadId", params: { threadId: createdId } });
    },
  });

  // D-10/T-246-12: the Console refreshes its token reads when a run ends — by
  // completion, error or stop. `use-chat-stream` clears `isStreaming` on all
  // three terminal paths, while the `state.done` effect in `use-chat-messages`
  // would miss the error and stop arms. The ref is assigned unconditionally
  // before the invalidation branch, so a re-render with the same value yields
  // `ended === false` and the initial `false` on mount invalidates nothing.
  const wasStreamingRef = useRef(false);
  useEffect(() => {
    const ended = wasStreamingRef.current && !sendChat.isStreaming;
    wasStreamingRef.current = sendChat.isStreaming;
    if (ended && workspaceId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatTokens.workspace(workspaceId) });
      // The Privacy tab's snapshot can itself be a mid-run read. D-10 names the
      // token reads, but the same falling edge must refresh the ledger, or a
      // partial snapshot stays on screen once the "partial" notice disappears.
      void queryClient.invalidateQueries({ queryKey: queryKeys.privacyLedger.all });
    }
  }, [queryClient, sendChat.isStreaming, workspaceId]);

  // Page 0 is the newest page; flatten reverses the pages so the view keeps
  // the chronological order (oldest → newest) it has always rendered.
  const messages = flattenMessagePages(messagesQuery.data);
  const selectionForRequest: ModelSelection | null = selectedModel
    ? { providerId: selectedModel.providerId, model: selectedModel.name }
    : null;
  const { regenerate } = useRegenerateLast({
    workspaceId,
    chatId: threadId ?? null,
    send: sendChat.send,
    selection: selectionForRequest,
  });
  const chatAttachment = useChatAttachment(workspaceId, threadId ?? null);
  // 261205-hp8 (D-03): every READY document rides the turn; an entry still
  // uploading/ingesting blocks the send in the composer instead.
  const readyAttachments = chatAttachment.documents
    .filter((doc): doc is AttachedDocument & { id: string } => doc.status === "ready" && doc.id !== null)
    .map((doc) => ({ id: doc.id, name: doc.name }));
  const firstReadyAttachment = readyAttachments[0];
  // D-05: the archive selection is per workspace+chat, independent of the
  // single-file attachment. The server record is authoritative; the
  // localStorage draft is the cache for a chat that does not exist yet.
  const [archiveIds, setArchiveIds] = useState<string[]>([]);
  /** The `workspaceId|chatId` whose local draft has already been read. */
  const restoredArchiveKeyRef = useRef<string | null>(null);
  /** The key whose server record has been applied — at most once per chat. */
  const serverArchiveKeyRef = useRef<string | null>(null);
  const serverArchiveIds = chat?.attachedArchiveIds ?? null;

  useEffect(() => {
    if (!workspaceId) return;
    const key = `${workspaceId}|${threadId ?? "new"}`;

    // Read the draft exactly once per chat: a later render (or a refetch)
    // must not overwrite the user's own toggles with the stale draft.
    if (restoredArchiveKeyRef.current !== key) {
      restoredArchiveKeyRef.current = key;
      serverArchiveKeyRef.current = null;
      setArchiveIds(readArchiveDraft(workspaceId, threadId ?? null));
    }

    // A late-arriving chats list upgrades the restore, so a draft never masks
    // the server truth. `attachedArchiveIds` is a non-null `String[]`, so `[]`
    // is an authoritative "no archives" answer, not an absent one — applying and
    // marking it here stops a stale draft from masking it. Marking the key keeps
    // a refetch from re-applying it.
    if (serverArchiveIds !== null && serverArchiveKeyRef.current !== key) {
      serverArchiveKeyRef.current = key;
      setArchiveIds(serverArchiveIds.slice(0, MAX_ATTACHED_ARCHIVES));
    }
  }, [workspaceId, threadId, serverArchiveIds]);

  /** Membership toggle capped at the wire limit (never a sixth id). */
  const toggleArchive = (id: string) => {
    const next = archiveIds.includes(id)
      ? archiveIds.filter((archiveId) => archiveId !== id)
      : archiveIds.length >= MAX_ATTACHED_ARCHIVES
        ? archiveIds
        : [...archiveIds, id];
    if (next === archiveIds) return;
    setArchiveIds(next);
    // The server record stays the source of truth on reload; the draft only
    // keeps the in-session selection across a refresh of a chat not yet saved.
    if (workspaceId) writeArchiveDraft(workspaceId, threadId ?? null, next);
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  // A brand-new chat has no cache entry yet: show the in-flight turn locally
  // until the server assigns an id and navigation loads the real history.
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [pendingCreatedAt, setPendingCreatedAt] = useState(() => new Date().toISOString());
  const wasNewChatStreamingRef = useRef(false);

  const stream = sendChat.state;
  // WR-05: a new chat has no cache entry, so a run cut short by Stop has no
  // server-side `markStopped` — derive "stopped" from the run state itself.
  const localAssistantStatus: MessageStatus = stream.error
    ? "error"
    : stream.done
      ? "done"
      : sendChat.isStreaming
        ? "streaming"
        : "stopped";
  // WR-10: a new-chat run that ends without `done` (stop/error/abort) must not
  // leave the raw typed prompt on screen. Replace it with a non-secret
  // placeholder; the hook restores the text into the composer draft.
  useEffect(() => {
    const streaming = sendChat.isStreaming;
    const ended = wasNewChatStreamingRef.current && !streaming;
    wasNewChatStreamingRef.current = streaming;
    if (threadId !== undefined || pendingPrompt === null) return;
    if (!ended || sendChat.state.done !== null) return;
    setPendingPrompt((current) => (current === null ? null : t("chat.promptHidden")));
  }, [threadId, pendingPrompt, sendChat.isStreaming, sendChat.state.done, t]);

  // Phase 290 (D-05/D-06): live-only classified error detail for a new-chat
  // error bubble; only a closed-enum code is attached.
  const localErrorDetail =
    stream.error && stream.errorCode && isChatErrorCode(stream.errorCode)
      ? { code: stream.errorCode, detail: stream.errorDetail }
      : undefined;
  const localMessages: ChatMessage[] =
    threadId === undefined && pendingPrompt !== null
      ? [
          {
            id: "local-user",
            role: "user",
            content: pendingPrompt,
            createdAt: pendingCreatedAt,
            status: "done",
            ...(readyAttachments.length > 0
              ? {
                  metadata: {
                    attachedDocumentIds: readyAttachments.map((attachment) => attachment.id),
                    attachedDocumentNames: readyAttachments.map((attachment) => attachment.name),
                    ...(firstReadyAttachment
                      ? {
                          attachedDocumentId: firstReadyAttachment.id,
                          attachedDocumentName: firstReadyAttachment.name,
                        }
                      : {}),
                  },
                }
              : {}),
          },
          // Audit fix: also render the local assistant bubble for a run that
          // ended WITHOUT done (stop before the first token) so the stopped
          // message keeps its retry affordance instead of vanishing.
          ...(sendChat.isStreaming ||
          stream.content !== "" ||
          stream.error !== null ||
          stream.done === null
            ? [
                {
                  id: "local-assistant",
                  role: "assistant" as const,
                  content: stream.content,
                  createdAt: pendingCreatedAt,
                  status: localAssistantStatus,
                  ...(localErrorDetail ? { errorDetail: localErrorDetail } : {}),
                },
              ]
            : []),
        ]
      : [];
  const displayMessages = reconcileAdoptedMessages(
    threadId === undefined ? localMessages : messages,
  );
  // D-10: a new turn or a streaming transition clears any open secret reveal.
  const secretResetKey = `${displayMessages[displayMessages.length - 1]?.id ?? ""}:${sendChat.isStreaming ? "streaming" : "idle"}`;
  // D-01: an optimistic/streaming/seeded turn must stay visible through id
  // adoption; LoadingState may only cover a cold history load.
  const hasVisibleTurn =
    displayMessages.length > 0 || pendingPrompt !== null || sendChat.isStreaming;

  // D-08 (SEARCH-03): best-effort deep-link to one message. The target is
  // "pending" until the search finds it or stops silently (no next page, error
  // or page cap); the auto-scroll-to-bottom effect is suppressed while pending
  // so it cannot fight the target scroll. A missing/deleted/out-of-cap target
  // never shows an error, retry prompt or not-found notice.
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [settledMessageId, setSettledMessageId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledMessageIdRef = useRef<string | null>(null);
  const deepLinkFetchPageCountRef = useRef<number | null>(null);
  const deepLinkPendingRef = useRef(false);
  const deepLinkPending = messageId !== undefined && settledMessageId !== messageId;
  useEffect(() => {
    deepLinkPendingRef.current = deepLinkPending;
  }, [deepLinkPending]);

  // IMG-04 (D-04/D-07) — one chronological timeline: messages and the synthetic
  // image request cards share it, ordered by each side's earliest timestamp.
  // The cards are NOT ChatMessage rows; the merge is client-side only.
  const chatTimeline = useMemo<TimelineEntry[]>(() => {
    const entries: TimelineEntry[] = displayMessages.map((message, index) => ({
      kind: "message",
      message,
      index,
    }));
    if (workspaceId !== null) {
      for (const group of imageGroups) entries.push({ kind: "image", group });
    }
    // D-02: deterministic total order, message before an image card on a tie.
    return entries.sort(compareTimelineEntries);
  }, [displayMessages, imageGroups, workspaceId]);

  // WR-03: the partial notice belongs to the selected turn, not the global run.
  // A historical badge opened while another answer streams is complete.
  const privacyTargetIsLive = isPrivacyTargetLive(
    displayMessages,
    privacyTarget,
    sendChat.isStreaming,
  );

  const lastContent = displayMessages[displayMessages.length - 1]?.content.length ?? 0;

  useEffect(() => {
    const el = scrollRef.current;
    if (el && atBottom && !deepLinkPendingRef.current) el.scrollTop = el.scrollHeight;
  }, [displayMessages.length, lastContent, atBottom]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  const scrollToBottom = () => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  };

  /**
   * An older page is PREPENDED above the viewport, so the browser would keep
   * `scrollTop` and show a different message. Recording both metrics before the
   * fetch and re-applying `oldTop + (newHeight - oldHeight)` once the page lands
   * pins the message the user was reading. That target is absolute, not a delta
   * added to whatever the browser's own scroll anchoring did, so the two cannot
   * stack into a double jump. An effect, not a layout effect: the browser has
   * already held the position by layout time, so there is no painted frame left
   * to correct (and layout effects do not belong in an SSR component).
   */
  const olderPageAnchorRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
    pageCount: number;
  } | null>(null);

  const loadOlderMessages = () => {
    const el = scrollRef.current;
    if (!el || messagesQuery.isFetchingNextPage || !messagesQuery.hasNextPage) return;
    olderPageAnchorRef.current = {
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      pageCount: messagesQuery.data?.pages.length ?? 0,
    };
    void messagesQuery.fetchNextPage();
  };

  // Keyed on the page count, not the message count: a streamed reply mutates the
  // newest page without adding one, and that must not move the scroll.
  useEffect(() => {
    const anchor = olderPageAnchorRef.current;
    if (!anchor) return;
    if (messagesQuery.isError) {
      olderPageAnchorRef.current = null;
      return;
    }
    if ((messagesQuery.data?.pages.length ?? 0) <= anchor.pageCount) return;
    olderPageAnchorRef.current = null;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
  }, [messagesQuery.data, messagesQuery.isError]);

  // Reset the deep-link state whenever the requested target changes (including
  // a new `?message=` on the same chat) and clear any pending highlight timer.
  useEffect(() => {
    handledMessageIdRef.current = null;
    deepLinkFetchPageCountRef.current = null;
    setSettledMessageId(null);
    setHighlightedMessageId(null);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, [messageId]);

  // Clear a still-running highlight timer on unmount.
  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (messageId === undefined) return;
    if (handledMessageIdRef.current === messageId) return;
    // Wait for the first page (or its error) before reading `hasNextPage`: while
    // the query is still pending that flag is false, and reading it early would
    // wrongly end the search before the history arrives.
    if (messagesQuery.data === undefined && !messagesQuery.isError) return;

    const target = displayMessages.find((message) => message.id === messageId);
    if (target) {
      handledMessageIdRef.current = messageId;
      setSettledMessageId(messageId);
      const node = document.getElementById(`chat-message-${messageId}`);
      if (node) {
        const reduceMotion =
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        node.scrollIntoView({
          block: "center",
          behavior: reduceMotion ? "auto" : "smooth",
        });
      }
      setHighlightedMessageId(messageId);
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightedMessageId((current) => (current === messageId ? null : current));
      }, DEEP_LINK_HIGHLIGHT_MS);
      return;
    }

    // Stop silently on a page-load error, when no older page exists, or at the
    // page cap. Marking the target handled keeps a missing message from looping.
    const stopWithoutTarget = () => {
      handledMessageIdRef.current = messageId;
      setSettledMessageId(messageId);
      // Restore the normal opening position (newest messages) that the pending
      // guard suppressed, since no highlight will land.
      const el = scrollRef.current;
      if (el && atBottom) el.scrollTop = el.scrollHeight;
    };
    const pageCount = messagesQuery.data?.pages.length ?? 0;
    if (
      messagesQuery.isError ||
      !messagesQuery.hasNextPage ||
      pageCount >= DEEP_LINK_PAGE_CAP
    ) {
      stopWithoutTarget();
      return;
    }

    // Re-evaluated on every page; the ref keeps a re-render at the same page
    // count from issuing a second fetch for the same next page.
    if (
      !messagesQuery.isFetchingNextPage &&
      deepLinkFetchPageCountRef.current !== pageCount
    ) {
      deepLinkFetchPageCountRef.current = pageCount;
      void messagesQuery.fetchNextPage();
    }
  }, [
    messageId,
    displayMessages,
    messagesQuery,
    messagesQuery.data,
    messagesQuery.hasNextPage,
    messagesQuery.isFetchingNextPage,
    messagesQuery.isError,
    messagesQuery.fetchNextPage,
    atBottom,
  ]);

  // Scroll-triggered loading: reaching the top of the history pulls the next
  // older page without a click. The button stays for keyboard users and as the
  // progress indicator, and without IntersectionObserver it is the only trigger.
  const loadOlderSentinelRef = useAutoLoadOnVisible(
    loadOlderMessages,
    messagesQuery.hasNextPage && !messagesQuery.isFetchingNextPage,
  );

  // D-05: opening from the trigger lands on Token and drops any prior Privacy
  // target; a dismissal keeps both (the outside-pointer race, Pitfall 5).
  const handleConsoleOpenChange = (next: boolean) => {
    if (next) {
      setConsoleTab("tokens");
      setPrivacyTarget(null);
    }
    setConsoleOpen(next);
  };

  /**
   * One click handler sets the target, the tab and the open state together.
   * Clearing the target inside `onOpenChange(false)` would lose it: the
   * popover dismisses on the pointer-down that precedes this click.
   */
  const openPrivacyFor = (message: ChatMessage) => {
    const window = privacyWindowForMessage(displayMessages, message);
    setPrivacyTarget({
      messageId: message.id,
      online: message.metadata?.privacy?.online ?? null,
      ...window,
    });
    setConsoleTab("privacy");
    setConsoleOpen(true);
  };

  const handleSelectModel = (selection: ModelSelection) => {
    setLocalSelection(selection);
    if (threadId !== undefined) {
      updateChatModel.mutate({
        chatId: threadId,
        providerId: selection.providerId,
        model: selection.model,
      });
    }
  };

  // PWA-03 / DESK no-workspace guard: every send path (composer, Welcome
  // picks) is gated on connectivity, a usable model and an active workspace,
  // not just the composer's disabled state.
  const sendBlocked = selectedModel === null || !isOnline || workspaceId === null;
  const handleSend = (
    text: string,
    skillCall?: { slug: string; params: Record<string, string> },
  ) => {
    if (sendBlocked) return;
    const createdAt = new Date().toISOString();
    setPendingCreatedAt(createdAt);
    if (threadId === undefined) {
      setPendingPrompt(text);
      pendingTurnRef.current = { createdAt, text, ...(skillCall ? { skillCall } : {}) };
    }
    void sendChat.send({
      content: text,
      ...(readyAttachments.length > 0 ? { attachments: readyAttachments } : {}),
      ...(selectionForRequest ? { selection: selectionForRequest } : {}),
      ...(skillCall ? { skillCall } : {}),
      // D-06: context, never user text — `content` above stays byte-identical.
      // Always send the array (even `[]`): the server treats a present-empty
      // list as an explicit detach, so removing the last chip must persist.
      attachedArchiveIds: archiveIds,
    });
  };

  const loading =
    workspacesQuery.isLoading ||
    (threadId !== undefined &&
      !hasVisibleTurn &&
      (chatsLoading ||
        chatDetailQuery.isLoading ||
        (Boolean(chat) && messagesQuery.isLoading)));
  // The server answers `200 []` for unknown or foreign chats, so membership in
  // the active workspace's list (or the single-chat lookup for a deep-link)
  // is the reliable not-found signal.
  const notFound = isChatMissing({
    threadId,
    chatsLoading: chatsLoading || workspacesQuery.isLoading || chatDetailQuery.isLoading,
    chatsFetching: chatsQuery.isFetching || chatDetailQuery.isFetching,
    chatsSuccess: chatsQuery.isSuccess,
    chatFound: Boolean(chat),
  });
  const loadError =
    workspacesQuery.isError ||
    chatsQuery.isError ||
    (messagesQuery.isError && messages.length === 0 && !notFound);

  const retry = () => {
    void workspacesQuery.refetch();
    void chatsQuery.refetch();
    void messagesQuery.refetch();
  };

  const breadcrumbItems: BreadcrumbItem[] =
    threadId === undefined
      ? [breadcrumbLink(breadcrumbTargets.chats, t, reach)]
      : [
          breadcrumbLink(breadcrumbTargets.chats, t, reach),
          { label: chat?.name ?? appName },
        ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <Header
        items={breadcrumbItems}
        consoleSlot={
          <ChatConsole
            open={consoleOpen}
            onOpenChange={handleConsoleOpenChange}
            activeTab={consoleTab}
            onActiveTabChange={setConsoleTab}
            workspaceId={workspaceId}
            projectId={projectId}
            chatId={threadId ?? null}
            privacyTarget={privacyTarget}
            privacyTargetIsLive={privacyTargetIsLive}
          />
        }
      />
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        {loading ? (
          <LoadingState />
        ) : notFound ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
            <MessageSquareOff className="h-10 w-10 text-muted-foreground" />
            <h2 className="text-lg font-semibold">{t("chat.notFound")}</h2>
            <p className="max-w-sm text-sm text-muted-foreground">{t("chat.deletedHint")}</p>
            <Link
              to="/"
              className="mt-2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-transform hover:scale-105"
            >
              {t("chat.newChat")}
            </Link>
          </div>
        ) : loadError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
            <h2 className="text-lg font-semibold">{t("chat.loadError")}</h2>
            <button
              type="button"
              onClick={retry}
              className="rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
            >
              {t("common.retry")}
            </button>
          </div>
        ) : displayMessages.length === 0 ? (
          <Welcome {...(sendBlocked ? {} : { onPick: handleSend })} />
        ) : (
          <>
            {messagesQuery.hasNextPage ? (
              <div ref={loadOlderSentinelRef} className="mx-auto w-full max-w-3xl px-4 pt-6">
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={loadOlderMessages}
                    disabled={messagesQuery.isFetchingNextPage}
                    className="rounded-full border bg-surface px-4 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {messagesQuery.isFetchingNextPage ? t("chat.loadingOlder") : t("chat.loadOlder")}
                  </button>
                </div>
              </div>
            ) : null}
            <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-6">
              {chatTimeline.map((entry) =>
                entry.kind === "image" ? (
                  workspaceId === null ? null : (
                    <ImageRequestCard
                      key={`image-${entry.group.requestId}`}
                      workspaceId={workspaceId}
                      requestId={entry.group.requestId}
                      initialRows={entry.group.rows}
                    />
                  )
                ) : (
                  <Fragment key={entry.message.id}>
                    {entry.index === displayMessages.length - 1 &&
                    entry.message.role === "assistant" &&
                    entry.message.status === "streaming" ? (
                      <PlanBanner plan={stream.plan} />
                    ) : null}
                    <ChatMessageItem
                      message={entry.message}
                      onSelectPrivacy={openPrivacyFor}
                      {...(workspaceId !== null ? { workspaceId } : {})}
                      {...(threadId !== undefined ? { chatId: threadId } : {})}
                      resetKey={secretResetKey}
                      {...(highlightedMessageId === entry.message.id
                        ? { highlighted: true }
                        : {})}
                      {...(entry.index === displayMessages.length - 1 &&
                      entry.message.role === "assistant" &&
                      !sendChat.isStreaming &&
                      (threadId !== undefined || entry.message.id === "local-assistant")
                        ? {
                            onRetry: () => {
                              // PWA-03: a retry is a send — no POST while offline.
                              if (!isOnline) return;
                              if (threadId !== undefined) {
                                void regenerate();
                              } else {
                                // Audit fix: a new-chat turn that failed/stopped
                                // before adoption retries the original prompt
                                // (WR-10 hid it behind a placeholder).
                                const pendingTurn = pendingTurnRef.current;
                                if (pendingTurn) {
                                  handleSend(pendingTurn.text, pendingTurn.skillCall);
                                }
                              }
                            },
                          }
                        : {})}
                    />
                  </Fragment>
                ),
              )}
            </div>
          </>
        )}
      </div>
      {!loading && !notFound && !loadError ? (
        <div className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          <ProviderStatusBanner show={noProvider} />
          <NoWorkspaceBanner show={workspacesQuery.isSuccess && workspaceId === null} />
          <OfflineNotice />
          <ChatStatusBanner statusMessage={stream.statusMessage} />
          <Composer
            onSend={handleSend}
            onStop={() => {
              void sendChat.stop();
            }}
            isStreaming={sendChat.isStreaming}
            focusKey={threadId ?? "new"}
            attachment={{
              documents: chatAttachment.documents,
              canAttach: chatAttachment.canAttach,
            }}
            onAttachFiles={chatAttachment.attachFiles}
            onRemoveAttachment={chatAttachment.remove}
            onRetryAttachment={chatAttachment.retry}
            invocableSkills={invocableSkills}
            hiddenConnectorProviders={hiddenConnectorProviders}
            archiveIds={archiveIds}
            onToggleArchive={toggleArchive}
            skillsLoading={skillsQuery.isLoading}
            skillsError={skillsQuery.isError}
            onRetrySkills={() => void skillsQuery.refetch()}
            sendBlocked={sendBlocked}
            imageWorkspaceId={workspaceId}
            imageChatId={threadId ?? null}
            imageDisabled={!isOnline}
            draftScope={{
              userId: me.data?.id ?? null,
              workspaceId,
              chatId: threadId ?? null,
            }}
            draftRecovery={draftRecovery}
            modelSlot={
              <ModelSelector
                models={availableModels}
                value={selectedModel}
                onSelect={handleSelectModel}
                stale={staleSelection}
                disabled={sendChat.isStreaming}
                loading={availableModelsQuery.isLoading}
                error={modelsLoadError}
                onRetry={() => void availableModelsQuery.refetch()}
                onOpen={() => void availableModelsQuery.refetch()}
              />
            }
          />
        </div>
      ) : null}
      {!loading && !notFound && displayMessages.length > 0 ? (
        <div className="relative h-0">
          {!atBottom ? (
            <button
              type="button"
              aria-label={t("chat.scrollToBottom")}
              onClick={scrollToBottom}
              className="absolute -top-12 left-1/2 z-10 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border bg-surface text-foreground shadow-md transition-all hover:scale-105 animate-in fade-in zoom-in-75"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createContext, useContext, useEffect, useMemo, useState, type DragEvent } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  ArrowDownUp,
  ChevronRight,
  Code2,
  Folder,
  FolderInput,
  FolderMinus,
  FolderPlus,
  LogOut,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  SquarePen,
  Trash2,
} from "lucide-react";

import { SourceCodeLink } from "@/components/source-code-link";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAutoLoadOnVisible } from "@/hooks/use-auto-load-on-visible";
import { useCurrentWorkspace } from "@/hooks/use-current-workspace";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { apiDownload } from "@/lib/api";
import { APP_VERSION } from "@/lib/app-version";
import { deleteChatAndLeave } from "@/lib/chat-actions";
import { carriesChat, chatDragPayload, planChatDrop } from "@/lib/chat-drag";
import { useChatStore } from "@/lib/chat-store";
import { downloadChatFile } from "@/lib/chat-transfer";
import type { ChatFolder, ChatSummary, SortOrder } from "@/lib/chat-types";
import { filterChats, groupChats, sortChats } from "@/lib/group-threads";
import { isMacPlatform } from "@/lib/model-compare";
import { getDisplayName, getInitials } from "@/lib/profile";
import { useLogout, useMe } from "@/queries/use-auth";
import {
  useChatFolders,
  useChats,
  useCreateFolder,
  useDeleteChat,
  useDeleteFolder,
  useMoveChat,
  usePinChat,
  useRenameChat,
  useRenameFolder,
  useUnpinChat,
} from "@/queries/use-chats";
import { useWorkspaces } from "@/queries/use-workspaces";
import { BrandWordmark } from "./brand-wordmark";
import { ChatSearchDialog } from "./chat-search-dialog";
import { DownloadChatMenuItem } from "./download-chat-menu-item";
import { ToolsIcon } from "@/lib/tools";
import { WorkspaceSwitcher } from "./workspace-switcher";

const EMPTY_CHATS: ChatSummary[] = [];
const EMPTY_FOLDERS: ChatFolder[] = [];

interface ChatDragState {
  /** The conversation being dragged, `null` between drags. */
  chat: ChatSummary | null;
  begin: (chat: ChatSummary) => void;
  end: () => void;
  /** Move the dragged conversation into `folderId`, or out of every folder. */
  dropInto: (folderId: string | null) => void;
}

const NO_DRAG: ChatDragState = {
  chat: null,
  begin: () => undefined,
  end: () => undefined,
  dropInto: () => undefined,
};

const ChatDragContext = createContext<ChatDragState>(NO_DRAG);

const useChatDrag = () => useContext(ChatDragContext);

function ThreadItem({
  chat,
  active,
  folders,
  onDelete,
}: {
  chat: ChatSummary;
  active: boolean;
  folders: ChatFolder[];
  onDelete: (chat: ChatSummary) => void;
}) {
  const { t } = useTranslation();
  const renameChat = useRenameChat();
  const pinChat = usePinChat();
  const unpinChat = useUnpinChat();
  const moveChat = useMoveChat();
  const drag = useChatDrag();
  const { isMobile, setOpenMobile } = useSidebar();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(chat.name);
  // Radix unmounts the menu content on select, so the in-flight state and the
  // handler live here (not inside the menu item) to survive close/reopen.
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

  const startDrag = (event: DragEvent<HTMLAnchorElement>) => {
    event.dataTransfer.effectAllowed = "move";
    for (const [format, value] of Object.entries(chatDragPayload(chat.id))) {
      event.dataTransfer.setData(format, value);
    }
    drag.begin(chat);
  };

  const commit = () => {
    const name = draft.trim();
    if (name && name !== chat.name) {
      void renameChat.mutate({ workspaceId: chat.workspaceId, chatId: chat.id, name });
    } else {
      setDraft(chat.name);
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <SidebarMenuItem>
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setDraft(chat.name);
              setEditing(false);
            }
          }}
          className="h-8 w-full rounded-md border border-ring/50 bg-sidebar-accent px-2 text-sm outline-none"
        />
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} className="transition-colors">
        <Link
          to="/chat/$threadId"
          params={{ threadId: chat.id }}
          draggable
          onDragStart={startDrag}
          onDragEnd={drag.end}
          onClick={() => isMobile && setOpenMobile(false)}
          className={drag.chat?.id === chat.id ? "opacity-50" : undefined}
          title={t("sidebar.thread.dragTitle")}
        >
          <span className="truncate">{chat.name}</span>
        </Link>
      </SidebarMenuButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuAction showOnHover aria-label={t("sidebar.thread.options")}>
            <MoreHorizontal />
          </SidebarMenuAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="w-48">
          <DropdownMenuItem
            onSelect={() => {
              setDraft(chat.name);
              setEditing(true);
            }}
          >
            <Pencil className="h-4 w-4" /> {t("sidebar.thread.rename")}
          </DropdownMenuItem>
          {chat.isPinned ? (
            <DropdownMenuItem
              onSelect={() => unpinChat.mutate({ workspaceId: chat.workspaceId, chatId: chat.id })}
            >
              <PinOff className="h-4 w-4" /> {t("sidebar.thread.unpin")}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              onSelect={() => pinChat.mutate({ workspaceId: chat.workspaceId, chatId: chat.id })}
            >
              <Pin className="h-4 w-4" /> {t("sidebar.thread.pin")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2">
              <FolderInput className="h-4 w-4" /> {t("sidebar.thread.move")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-48">
              {folders.length === 0 ? (
                <DropdownMenuItem disabled>{t("sidebar.thread.noFolders")}</DropdownMenuItem>
              ) : null}
              {folders.map((folder) => (
                <DropdownMenuItem
                  key={folder.id}
                  disabled={chat.folderId === folder.id}
                  onSelect={() =>
                    moveChat.mutate({
                      workspaceId: chat.workspaceId,
                      chatId: chat.id,
                      folderId: folder.id,
                    })
                  }
                >
                  <Folder className="h-4 w-4" /> <span className="truncate">{folder.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {chat.folderId ? (
            <DropdownMenuItem
              onSelect={() =>
                moveChat.mutate({
                  workspaceId: chat.workspaceId,
                  chatId: chat.id,
                  folderId: null,
                })
              }
            >
              <FolderMinus className="h-4 w-4" /> {t("sidebar.thread.removeFromFolder")}
            </DropdownMenuItem>
          ) : null}
          <DownloadChatMenuItem
            downloading={downloading}
            onDownload={() => {
              void downloadChat();
            }}
          />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => onDelete(chat)}
          >
            <Trash2 className="h-4 w-4" /> {t("sidebar.thread.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}

const SORT_OPTIONS: { value: SortOrder; labelKey: string }[] = [
  { value: "updated-desc", labelKey: "sidebar.sort.updatedDesc" },
  { value: "updated-asc", labelKey: "sidebar.sort.updatedAsc" },
  { value: "created-desc", labelKey: "sidebar.sort.createdDesc" },
  { value: "created-asc", labelKey: "sidebar.sort.createdAsc" },
];

function FolderSection({
  folder,
  chats,
  folders,
  pathname,
  startEditing,
  onDelete,
  onDeleteFolder,
}: {
  folder: ChatFolder;
  chats: ChatSummary[];
  folders: ChatFolder[];
  pathname: string;
  startEditing: boolean;
  onDelete: (chat: ChatSummary) => void;
  onDeleteFolder: (folder: ChatFolder) => void;
}) {
  const { t } = useTranslation();
  const renameFolder = useRenameFolder();
  const drag = useChatDrag();
  const [open, setOpen] = useState(true);
  const [over, setOver] = useState(false);
  const [editing, setEditing] = useState(startEditing);
  const [draft, setDraft] = useState(folder.name);

  const commit = () => {
    const name = draft.trim();
    if (name && name !== folder.name) {
      void renameFolder.mutate({
        workspaceId: folder.workspaceId,
        folderId: folder.id,
        name,
      });
    } else {
      setDraft(folder.name);
    }
    setEditing(false);
  };

  return (
    <SidebarMenuItem
      onDragOver={(event) => {
        if (!drag.chat) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        if (!drag.chat || !carriesChat(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        drag.dropInto(folder.id);
      }}
      className={over ? "rounded-lg ring-2 ring-ring/60" : undefined}
    >
      {editing ? (
        <input
          autoFocus
          value={draft}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setDraft(folder.name);
              setEditing(false);
            }
          }}
          aria-label={t("sidebar.folder.name")}
          className="h-8 w-full rounded-md border border-ring/50 bg-sidebar-accent px-2 text-sm outline-none"
        />
      ) : (
        <>
          <SidebarMenuButton onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            <ChevronRight className={`h-4 w-4 transition-transform ${open ? "rotate-90" : ""}`} />
            <Folder className="h-4 w-4" />
            <span className="truncate">{folder.name}</span>
            <span className="ml-auto text-xs text-muted-foreground">{chats.length}</span>
          </SidebarMenuButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuAction showOnHover aria-label={t("sidebar.folder.options")}>
                <MoreHorizontal />
              </SidebarMenuAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-44">
              <DropdownMenuItem
                onSelect={() => {
                  setDraft(folder.name);
                  setEditing(true);
                }}
              >
                <Pencil className="h-4 w-4" /> {t("sidebar.folder.rename")}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => onDeleteFolder(folder)}
              >
                <Trash2 className="h-4 w-4" /> {t("sidebar.folder.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      {open && !editing ? (
        <SidebarMenu className="mt-0.5 ml-4 border-l border-sidebar-border pl-2">
          {chats.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("sidebar.folder.empty")}</p>
          ) : null}
          {chats.map((chat) => (
            <ThreadItem
              key={chat.id}
              chat={chat}
              folders={folders}
              active={pathname === `/chat/${chat.id}`}
              onDelete={onDelete}
            />
          ))}
        </SidebarMenu>
      ) : null}
    </SidebarMenuItem>
  );
}

export function AppSidebar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const workspacesQuery = useWorkspaces();
  const workspaces = workspacesQuery.data;
  const { workspaceId, setWorkspaceId } = useCurrentWorkspace(workspaces);
  const chatsQuery = useChats(workspaceId);
  const chats = chatsQuery.data ?? EMPTY_CHATS;
  const chatsLoading = chatsQuery.isLoading;
  const foldersQuery = useChatFolders(workspaceId);
  const folders = foldersQuery.data ?? EMPTY_FOLDERS;
  const createFolder = useCreateFolder();
  const deleteChat = useDeleteChat();
  const deleteFolder = useDeleteFolder();
  const moveChat = useMoveChat();
  const unpinChat = useUnpinChat();
  const sortOrder = useChatStore((s) => s.sortOrder);
  const setSortOrder = useChatStore((s) => s.setSortOrder);
  const { data: me } = useMe();
  const logout = useLogout();
  const profileName = getDisplayName(me ?? {});
  const pathname = useRouterState({ select: (r) => r.location.pathname });

  const [query, setQuery] = useState("");
  const [newFolderId, setNewFolderId] = useState<string | null>(null);
  const [chatToDelete, setChatToDelete] = useState<ChatSummary | null>(null);
  const [folderToDelete, setFolderToDelete] = useState<ChatFolder | null>(null);
  const [draggedChat, setDraggedChat] = useState<ChatSummary | null>(null);
  const [overRoot, setOverRoot] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState("");

  useKeyedReset(workspaceId ?? "", () => {
    setSearchOpen(false);
    setSearchSeed("");
  });

  const openSearch = (seed: string) => {
    setSearchSeed(seed);
    setSearchOpen(true);
  };

  // D-07: global Ctrl/Cmd+K opens the full-text dialog with an empty seed; an
  // already-open dialog is left untouched (no toggle).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.code === "KeyK" || event.key.toLowerCase() === "k") &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !event.repeat
      ) {
        event.preventDefault();
        if (!searchOpen) {
          setSearchSeed("");
          setSearchOpen(true);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchOpen]);

  const shortcutHint =
    typeof navigator !== "undefined" && isMacPlatform(navigator.userAgent) ? "⌘K" : "Ctrl K";

  /**
   * The single drop path: a folder id files the conversation, `null` takes it
   * out of every folder. A pinned conversation is unpinned in the same gesture
   * — pinned rows live under "Fissate", so otherwise the move would be
   * invisible where it was dropped.
   */
  const dropInto = (folderId: string | null) => {
    const chat = draggedChat;
    setDraggedChat(null);
    setOverRoot(false);
    if (!chat) return;
    const plan = planChatDrop(
      { folderId: chat.folderId ?? null, isPinned: chat.isPinned === true },
      folderId,
    );
    if (!plan) return;
    if (plan.unpin) {
      unpinChat.mutate({ workspaceId: chat.workspaceId, chatId: chat.id });
    }
    moveChat.mutate({ workspaceId: chat.workspaceId, chatId: chat.id, folderId: plan.folderId });
  };

  const dragState: ChatDragState = {
    chat: draggedChat,
    begin: setDraggedChat,
    end: () => {
      setDraggedChat(null);
      setOverRoot(false);
    },
    dropInto,
  };

  const filtered = useMemo(() => filterChats(chats, query), [chats, query]);
  // Reaching the end of the loaded list pulls the next page of chats. The
  // button below stays as the explicit and keyboard path and as the progress
  // label. A search filter disables the auto-trigger: the filter is applied
  // client-side, so a short filtered list would otherwise keep the sentinel on
  // screen and page through the whole workspace just to fill the sidebar.
  const loadMoreChatsRef = useAutoLoadOnVisible(
    () => void chatsQuery.fetchNextPage(),
    query === "" && chatsQuery.hasNextPage && !chatsQuery.isFetchingNextPage,
  );
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const pinned = useMemo(
    () =>
      sortChats(
        filtered.filter((chat) => chat.isPinned),
        sortOrder,
      ),
    [filtered, sortOrder],
  );
  const unfiled = useMemo(
    () =>
      filtered.filter(
        (chat) => !chat.isPinned && (!chat.folderId || !folderIds.has(chat.folderId)),
      ),
    [filtered, folderIds],
  );
  // The buckets are "today / 7 days / 30 days": the anchor is read once, when
  // the sidebar mounts, so the groups are stable for the life of the page.
  const [now] = useState(() => Date.now());
  const groups = useMemo(() => groupChats(unfiled, now, sortOrder), [unfiled, now, sortOrder]);
  const folderChats = (id: string) =>
    sortChats(
      filtered.filter((chat) => !chat.isPinned && chat.folderId === id),
      sortOrder,
    );
  const visibleFolders = query ? folders.filter((f) => folderChats(f.id).length > 0) : folders;

  const addFolder = async () => {
    if (!workspaceId) return;
    try {
      const folder = await createFolder.mutateAsync({
        workspaceId,
        name: t("sidebar.newFolder"),
      });
      setNewFolderId(folder.id);
    } catch {
      // The mutation's onError already surfaced the toast.
    }
  };

  const newChat = () => {
    void navigate({ to: "/" });
    if (isMobile) setOpenMobile(false);
  };

  const confirmDeleteChat = async () => {
    if (!chatToDelete) return;
    const target = chatToDelete;
    setChatToDelete(null);
    await deleteChatAndLeave({
      deleteChat: async () => {
        await deleteChat.mutateAsync({ workspaceId: target.workspaceId, chatId: target.id });
      },
      navigateHome: () => {
        if (pathname === `/chat/${target.id}`) void navigate({ to: "/" });
      },
    });
  };

  const confirmDeleteFolder = () => {
    if (!folderToDelete) return;
    deleteFolder.mutate({
      workspaceId: folderToDelete.workspaceId,
      folderId: folderToDelete.id,
      cascade: false,
    });
    setFolderToDelete(null);
  };

  return (
    <ChatDragContext.Provider value={dragState}>
      <Sidebar collapsible="offcanvas" className="border-r-0">
        <SidebarHeader className="gap-3 px-3 pt-3">
          <BrandWordmark />
          <WorkspaceSwitcher
            workspaceId={workspaceId}
            onChange={(id) => {
              setWorkspaceId(id);
              // A chat URL is resolved against the ACTIVE workspace: staying on
              // /chat/<id> after switching workspace showed "Conversazione non
              // trovata" because the thread belongs to the previous workspace.
              if (pathname.startsWith("/chat/")) void navigate({ to: "/" });
            }}
          />
          <Button
            variant="outline"
            onClick={newChat}
            className="h-10 justify-start gap-2 rounded-xl bg-transparent"
          >
            <SquarePen className="h-4 w-4" /> {t("chat.newChat")}
          </Button>
          <Button
            asChild
            variant={pathname.startsWith("/strumenti") ? "secondary" : "ghost"}
            className="h-9 justify-start gap-2 rounded-xl"
          >
            <Link to="/strumenti" onClick={() => isMobile && setOpenMobile(false)}>
              <ToolsIcon className="h-4 w-4" /> {t("strumenti.breadcrumb.root")}
            </Link>
          </Button>
          <div className="flex flex-col">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && query.trim().length >= 2) {
                    e.preventDefault();
                    openSearch(query.trim());
                  }
                }}
                placeholder={t("sidebar.searchChats")}
                aria-label={t("sidebar.searchChats")}
                aria-keyshortcuts="Control+K Meta+K"
                className={`h-9 w-full rounded-xl bg-sidebar-accent/60 ${
                  query === "" ? "pr-12" : "pr-3"
                } pl-9 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:bg-sidebar-accent`}
              />
              {query === "" ? (
                <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1 text-xs text-muted-foreground">
                  {shortcutHint}
                </kbd>
              ) : null}
            </div>
            {query.trim().length >= 2 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1 h-auto min-h-10 w-full justify-start gap-2 rounded-xl px-3 py-2 text-left text-sm font-normal whitespace-normal text-muted-foreground"
                onClick={() => openSearch(query.trim())}
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                {t("sidebar.searchAllMessages")}
              </Button>
            ) : null}
          </div>
        </SidebarHeader>

        <SidebarContent
          className={overRoot ? "px-1 ring-2 ring-ring/60 ring-inset" : "px-1"}
          onDragOver={(event) => {
            if (!draggedChat) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setOverRoot(true);
          }}
          onDragLeave={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && event.currentTarget.contains(next)) return;
            setOverRoot(false);
          }}
          onDrop={(event) => {
            if (!draggedChat || !carriesChat(event.dataTransfer)) return;
            event.preventDefault();
            dropInto(null);
          }}
        >
          {draggedChat ? (
            <div className="mx-2 mt-2 rounded-lg border border-dashed border-ring/60 px-3 py-2 text-xs text-muted-foreground">
              {draggedChat.folderId ? t("sidebar.dragHintInFolder") : t("sidebar.dragHintToFolder")}
            </div>
          ) : null}
          <div className="flex items-center justify-between px-3 pt-1">
            <span className="text-xs font-medium text-muted-foreground">
              {t("sidebar.conversations")}
            </span>
            <div className="flex items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => void addFolder()}
                disabled={!workspaceId}
                aria-label={t("sidebar.newFolder")}
                title={t("sidebar.newFolder")}
              >
                <FolderPlus className="h-4 w-4" />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label={t("sidebar.sort.aria")}
                    title={t("sidebar.sort.aria")}
                  >
                    <ArrowDownUp className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuLabel>{t("sidebar.sort.label")}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuRadioGroup
                    value={sortOrder}
                    onValueChange={(value) => setSortOrder(value as SortOrder)}
                  >
                    {SORT_OPTIONS.map((option) => (
                      <DropdownMenuRadioItem key={option.value} value={option.value}>
                        {t(option.labelKey)}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {chatsLoading && chats.length === 0 ? (
            <div className="space-y-2 px-3 py-4">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : null}

          {workspacesQuery.isError || chatsQuery.isError || foldersQuery.isError ? (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              <p>{t("chat.loadError")}</p>
              <Button
                variant="link"
                className="h-auto p-0"
                onClick={() => {
                  void workspacesQuery.refetch();
                  void chatsQuery.refetch();
                  void foldersQuery.refetch();
                }}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : null}

          {pinned.length > 0 ? (
            <SidebarGroup>
              <SidebarGroupLabel>{t("sidebar.pinned")}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {pinned.map((chat) => (
                    <ThreadItem
                      key={chat.id}
                      chat={chat}
                      folders={folders}
                      active={pathname === `/chat/${chat.id}`}
                      onDelete={setChatToDelete}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : null}

          {visibleFolders.length > 0 ? (
            <SidebarGroup>
              <SidebarGroupLabel>{t("sidebar.folders")}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {visibleFolders.map((folder) => (
                    <FolderSection
                      key={folder.id}
                      folder={folder}
                      chats={folderChats(folder.id)}
                      folders={folders}
                      pathname={pathname}
                      startEditing={folder.id === newFolderId}
                      onDelete={setChatToDelete}
                      onDeleteFolder={setFolderToDelete}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : null}

          {!chatsLoading && chatsQuery.isSuccess && filtered.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {query ? t("sidebar.emptyFiltered") : t("sidebar.empty")}
            </p>
          ) : null}

          {groups.map((group) => (
            <SidebarGroup key={group.labelKey}>
              <SidebarGroupLabel>{t(group.labelKey)}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.threads.map((chat) => (
                    <ThreadItem
                      key={chat.id}
                      chat={chat}
                      folders={folders}
                      active={pathname === `/chat/${chat.id}`}
                      onDelete={setChatToDelete}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}

          {/* Paged chat list: the first page is the newest 100 conversations;
              older ones load on demand instead of an unbounded response. */}
          {chatsQuery.hasNextPage ? (
            <div ref={loadMoreChatsRef} className="px-3 pb-3">
              <Button
                variant="ghost"
                size="sm"
                className="w-full"
                disabled={chatsQuery.isFetchingNextPage}
                onClick={() => void chatsQuery.fetchNextPage()}
              >
                {chatsQuery.isFetchingNextPage
                  ? t("chat.loadingMoreChats")
                  : t("chat.loadMoreChats")}
              </Button>
            </div>
          ) : null}
        </SidebarContent>

        <SidebarFooter className="p-3">
          <div
            data-slot="sidebar-user"
            className="flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-sidebar-accent"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-secondary text-sm font-semibold">
              {getInitials(profileName)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{profileName}</p>
              <p className="truncate text-xs text-muted-foreground">{me?.email ?? ""}</p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("sidebar.logout")}
              title={t("sidebar.logout")}
              onClick={() => logout.mutate()}
              className="h-8 w-8 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
          {/* AGPL-3.0 §13: persistent source offer for authenticated users.
              `collapsible="offcanvas"` means there is no icon-collapse mode, so
              the offer is icon-only because it shares the compact action row;
              the login page carries the textual offer. */}
          <div
            data-slot="sidebar-user-actions"
            className="flex items-center justify-end gap-1 pr-2"
          >
            <Link
              to="/settings"
              search={{}}
              aria-label={t("sidebar.settings")}
              onClick={() => isMobile && setOpenMobile(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg p-1.5 text-muted-foreground transition-all hover:rotate-45 hover:bg-sidebar-accent hover:text-foreground"
            >
              <Settings className="h-4 w-4" />
            </Link>
            <SourceCodeLink
              ariaLabel={t("common.sourceCode", { version: APP_VERSION })}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <Code2 className="h-4 w-4" />
            </SourceCodeLink>
          </div>
        </SidebarFooter>
      </Sidebar>

      <ChatSearchDialog
        workspaceId={workspaceId}
        open={searchOpen}
        onOpenChange={setSearchOpen}
        initialQuery={searchSeed}
        {...(isMobile ? { onAfterSelect: () => setOpenMobile(false) } : {})}
      />

      <AlertDialog
        open={chatToDelete !== null}
        onOpenChange={(open) => !open && setChatToDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sidebar.deleteChat.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sidebar.deleteChat.body", { name: chatToDelete?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteChat}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("sidebar.thread.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={folderToDelete !== null}
        onOpenChange={(open) => !open && setFolderToDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sidebar.deleteFolder.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sidebar.deleteFolder.body", { name: folderToDelete?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteFolder}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("sidebar.thread.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ChatDragContext.Provider>
  );
}

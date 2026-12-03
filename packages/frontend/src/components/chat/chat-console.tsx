// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ConsolePrivacySection } from "@/components/chat/console-privacy-section";
import { ConsoleSkillsMcpSection } from "@/components/chat/console-skills-mcp-section";
import { ConsoleTokenSection } from "@/components/chat/console-token-section";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ChatPrivacyTarget } from "@/lib/console-privacy-window";
import { cn } from "@/lib/utils";
import { useMe } from "@/queries/use-auth";
import { useChatPrivacyLedger } from "@/queries/use-chat-privacy-ledger";
import { useChatTokens, useTodayTokens } from "@/queries/use-chat-tokens";
import { useMcpConnectionList } from "@/queries/use-mcp-connections";

/** The `PageActions` trigger recipe, verbatim — 36×36 icon controls. */
const TRIGGER_CLASS =
  "flex h-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** The UI-SPEC shell: the underscore is Tailwind's space inside `calc()`. */
const CONTENT_CLASS =
  "flex w-[min(22rem,calc(100vw_-_1.5rem))] max-h-[min(70dvh,34rem)] flex-col overflow-hidden p-0 motion-reduce:animate-none";

const BODY_CLASS = "mt-0 flex-1 min-h-0 overflow-y-auto px-3 pb-3";

const TAB_CLASS =
  "text-[11px] font-semibold whitespace-normal text-center leading-tight";

export type ChatConsoleTab = "tokens" | "privacy" | "skills";

/**
 * The chat Console: an anchored, portalled overlay in the chat header. It is
 * deliberately not a page, not a route, not a rail and not a modal frame — it
 * floats above the message column and reflows nothing (D-01/D-06), and it
 * carries no persisted open state (D-07).
 *
 * Every read is mounted here, at the panel root, and never inside a
 * `TabsContent`: Radix unmounts the inactive panels, which would silently turn
 * "read on open" into "read on first visit".
 */
export function ChatConsole({
  open,
  onOpenChange,
  activeTab,
  onActiveTabChange,
  workspaceId,
  projectId,
  chatId,
  privacyTarget,
  privacyTargetIsLive,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: ChatConsoleTab;
  onActiveTabChange: (tab: ChatConsoleTab) => void;
  workspaceId: string | null;
  /** The active workspace's project — half of the MCP scope filter. */
  projectId: string | null;
  chatId: string | null;
  privacyTarget: ChatPrivacyTarget | null;
  /** Whether the selected target's turn is the one still streaming. */
  privacyTargetIsLive: boolean;
}) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  // The exact client mirror of the server's `isAdmin`: every MCP route,
  // reading included, is behind `requireAdmin`. Mounting the read for anyone
  // else is the historical 403 loop (D-11/D-12, T-246-10).
  const canManageMcp = (me.data?.permissions ?? []).includes("admin:settings");
  const today = useTodayTokens(workspaceId, open);
  const tokens = useChatTokens(workspaceId, chatId, open);
  const mcp = useMcpConnectionList(open && canManageMcp && workspaceId !== null, {
    refetchOnMount: "always",
    staleTime: 0,
  });
  const privacy = useChatPrivacyLedger({
    workspaceId,
    chatId,
    from: privacyTarget?.from ?? null,
    to: privacyTarget?.to ?? null,
    enabled: open && chatId !== null && privacyTarget !== null,
  });
  const label = open ? t("chat.console.close") : t("chat.console.open");
  const language = i18n.resolvedLanguage ?? i18n.language;

  // Pitfall 5: the popover defers its outside dismissal to the `click` that
  // follows a badge's `pointerdown`, which is the same click that re-targets
  // an open panel. Exempt exactly the badge pointer-down and nothing broader —
  // a pointer-down on the body or the trigger still closes the Console.
  const handlePointerDownOutside = (event: CustomEvent<{ originalEvent: PointerEvent }>) => {
    const target = event.detail?.originalEvent?.target;
    if (target instanceof Element && target.closest('[data-testid="privacy-badge"]') !== null) {
      event.preventDefault();
    }
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(TRIGGER_CLASS, "w-9 shrink-0")}
        >
          <PanelRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={8}
        className={CONTENT_CLASS}
        onPointerDownOutside={handlePointerDownOutside}
      >
        <div className="flex h-10 shrink-0 items-center border-b px-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("chat.console.title")}
          </span>
        </div>
        <Tabs
          value={activeTab}
          onValueChange={(value) => onActiveTabChange(value as ChatConsoleTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="mx-3 mt-3 grid h-auto min-h-9 grid-cols-3">
            <TabsTrigger value="tokens" className={TAB_CLASS}>
              {t("chat.console.tabs.tokens")}
            </TabsTrigger>
            <TabsTrigger value="privacy" className={TAB_CLASS}>
              {t("chat.console.tabs.privacy")}
            </TabsTrigger>
            <TabsTrigger value="skills" className={TAB_CLASS}>
              {t("chat.console.tabs.skills")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="tokens" className={BODY_CLASS}>
            <ConsoleTokenSection
              today={today}
              tokens={tokens}
              workspaceId={workspaceId}
              chatId={chatId}
              language={language}
            />
          </TabsContent>
          <TabsContent value="privacy" className={BODY_CLASS}>
            <ConsolePrivacySection
              target={privacyTarget}
              query={privacy}
              workspaceId={workspaceId}
              targetIsLive={privacyTargetIsLive}
              language={language}
            />
          </TabsContent>
          <TabsContent value="skills" className={BODY_CLASS}>
            <ConsoleSkillsMcpSection
              canManageMcp={canManageMcp}
              mcp={mcp}
              workspaceId={workspaceId}
              projectId={projectId}
            />
          </TabsContent>
        </Tabs>
      </PopoverContent>
    </Popover>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Library, Mic, Paperclip, Square } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useArchives } from "@/queries/use-archives";
import { useMounted } from "@/hooks/use-mounted";
import { MAX_ATTACHED_DOCUMENTS } from "@/lib/chat-attachment-storage";
import {
  clearComposerDraft,
  readComposerDraft,
  writeComposerDraft,
} from "@/lib/chat-composer-storage";
import { useChatStore } from "@/lib/chat-store";
import {
  parseSkillArgs,
  type ParseSkillArgsResult,
} from "@/lib/skill-args";
import type { CustomSkillRow } from "@/lib/skill-row-normalize";
import { cn } from "@/lib/utils";
import { ArchiveAttachPicker } from "./archive-attach-picker";
import { AttachmentChip } from "./attachment-chip";
import { ImageGenerationPopover } from "./image-generation-popover";
import { SKILLS_PALETTE_MAX_ROWS, SkillsPalette } from "./skills-palette";
import type { AttachedDocument } from "./use-chat-attachment";
import { toBcp47, useSpeechRecognition } from "./use-speech-recognition";

interface ComposerAttachment {
  documents: AttachedDocument[];
  /** False once the five-document wire cap is reached (D-01). */
  canAttach: boolean;
}

/** The `/slug args` shape the send path recognises (UI-SPEC §4). */
type SkillCall = { slug: string; params: Record<string, string> };

const INVOCATION_PATTERN = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/;

/** A space typed after a complete slug means arguments — the palette closes. */
const SPACE_AFTER_SLUG = /^\/[a-z0-9-]+\s/;

const PALETTE_LIST_ID = "skills-palette-listbox";
const PALETTE_OPTION_ID_PREFIX = "skills-palette-option-";

/** Stable defaults: a fresh `[]` per render would invalidate every memo. */
const EMPTY_SKILLS: readonly CustomSkillRow[] = [];
const EMPTY_PROVIDER_LIST: readonly string[] = [];
const EMPTY_ARCHIVE_IDS: string[] = [];
const NOOP_TOGGLE_ARCHIVE = (): void => {};

interface ComposerDraftScope {
  userId: string | null;
  workspaceId: string | null;
  chatId: string | null;
}

export interface ComposerProps {
  onSend: (text: string, skillCall?: SkillCall) => void;
  onStop: () => void;
  isStreaming: boolean;
  focusKey: string;
  attachment: ComposerAttachment;
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (key: string) => void;
  /** D-06: retry an errored attachment from its chip. */
  onRetryAttachment?: (key: string) => void;
  /** The only `/slug` targets: enabled custom ∪ accessible skills (D-08). */
  invocableSkills?: readonly CustomSkillRow[];
  /** Phase 270 (D-11/D-13): OAuth providers whose connector skills are hidden. */
  hiddenConnectorProviders?: readonly string[];
  /** Sits in the action bar, next to the attachment button. */
  modelSlot?: ReactNode;
  /** True when no usable model is known: a request would go out without one. */
  sendBlocked?: boolean;
  /** Selected archive ids; plan 06 wires the real state in `chat-view`. */
  archiveIds?: string[];
  onToggleArchive?: (id: string) => void;
  /** Catalog state for the palette; supplied by `chat-view` (plan 06). */
  skillsLoading?: boolean;
  skillsError?: boolean;
  onRetrySkills?: () => void;
  /** Phase 264 (IMG-04): the image-generation entry's workspace + chat. */
  imageWorkspaceId?: string | null;
  imageChatId?: string | null;
  /** Streaming/offline: the image trigger follows its siblings. */
  imageDisabled?: boolean;
  /** Phase 272 (D-08): per user+workspace+chat text draft persistence. */
  draftScope?: ComposerDraftScope;
  /**
   * WR-11: typed text recovered after a failed/stopped send that never
   * persisted the user row. `seq` changes on every restore so repeat failures
   * re-apply even if the text is identical.
   */
  draftRecovery?: { text: string; seq: number } | null;
}

export function Composer({
  onSend,
  onStop,
  isStreaming,
  focusKey,
  attachment,
  onAttachFiles,
  onRemoveAttachment,
  onRetryAttachment,
  invocableSkills = EMPTY_SKILLS,
  hiddenConnectorProviders = EMPTY_PROVIDER_LIST,
  modelSlot,
  sendBlocked = false,
  archiveIds = EMPTY_ARCHIVE_IDS,
  onToggleArchive = NOOP_TOGGLE_ARCHIVE,
  skillsLoading = false,
  skillsError = false,
  onRetrySkills,
  imageWorkspaceId = null,
  imageChatId = null,
  imageDisabled = false,
  draftScope,
  draftRecovery = null,
}: ComposerProps) {
  const { t, i18n } = useTranslation();
  const [value, setValue] = useState("");
  // D-08: the draft lives in localStorage keyed by user + workspace + chat; it
  // is read only after mount (never at import or in the state initializer) and
  // written on every post-hydration change.
  const mounted = useMounted();
  const draftUserId = draftScope?.userId ?? null;
  const draftWorkspaceId = draftScope?.workspaceId ?? null;
  const draftChatId = draftScope?.chatId ?? null;
  const hasDraftScope = draftScope !== undefined;
  const canPersistDraft = hasDraftScope && Boolean(draftUserId && draftWorkspaceId);
  const draftKey =
    hasDraftScope
      ? `${draftUserId ?? ""}|${draftWorkspaceId ?? ""}|${draftChatId ?? "new"}`
      : null;
  const hydratedDraftKeyRef = useRef<string | null>(null);
  const typedDraftKeyRef = useRef<string | null>(null);
  const lastRecoverySeqRef = useRef(0);
  const valueRef = useRef("");
  const applyValue = useCallback(
    (next: string | ((prev: string) => string)) => {
      const resolved = typeof next === "function" ? next(valueRef.current) : next;
      valueRef.current = resolved;
      setValue(resolved);
      if (draftKey === null) return;
      // WR-01: remember the scope even while persistence is unavailable
      // (`me` or the workspace list still loading) so resolving the scope
      // preserves the typed text instead of reading an empty stored slot.
      typedDraftKeyRef.current = draftKey;
      if (!canPersistDraft) return;
      if (mounted && hydratedDraftKeyRef.current === draftKey) {
        writeComposerDraft(draftUserId, draftWorkspaceId, draftChatId, resolved);
      }
    },
    [canPersistDraft, draftKey, mounted, draftUserId, draftWorkspaceId, draftChatId],
  );
  useEffect(() => {
    if (!mounted || draftKey === null) return;
    if (hydratedDraftKeyRef.current === draftKey) return;
    const previousKey = hydratedDraftKeyRef.current;
    const typedInThisScope = typedDraftKeyRef.current === draftKey;
    hydratedDraftKeyRef.current = draftKey;
    typedDraftKeyRef.current = null;
    if (!canPersistDraft) return;
    // WR-01: a key change that only fills in a previously missing userId or
    // workspaceId keeps the text already typed in the field and persists it
    // under the complete key; only a real chat/scope switch reads storage.
    const [prevUserId = "", prevWorkspaceId = "", prevChatId = "new"] =
      (previousKey ?? "").split("|");
    const scopeResolved =
      previousKey !== null &&
      prevChatId === (draftChatId ?? "new") &&
      (prevUserId === "" || prevUserId === draftUserId) &&
      (prevWorkspaceId === "" || prevWorkspaceId === draftWorkspaceId);
    if (typedInThisScope || (scopeResolved && valueRef.current !== "")) {
      // The user typed before the restore read or before the scope resolved:
      // keep their text and persist it.
      writeComposerDraft(draftUserId, draftWorkspaceId, draftChatId, valueRef.current);
      return;
    }
    const restored = readComposerDraft(draftUserId, draftWorkspaceId, draftChatId);
    valueRef.current = restored;
    setValue(restored);
  }, [mounted, draftKey, canPersistDraft, draftUserId, draftWorkspaceId, draftChatId]);
  // WR-11: a failed/stopped send hands the typed text back to the draft.
  useEffect(() => {
    if (!draftRecovery || draftRecovery.seq === lastRecoverySeqRef.current) return;
    lastRecoverySeqRef.current = draftRecovery.seq;
    // WR-16: recovery arrives after an asynchronous refetch; if the user has
    // already started typing a new message, keep their text instead of
    // overwriting field and stored draft.
    if (valueRef.current !== "") return;
    applyValue(draftRecovery.text);
  }, [draftRecovery, applyValue]);
  /** Slug whose invocation could not be parsed; the notice names it. */
  const [paramErrorSlug, setParamErrorSlug] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  /**
   * Escape/select close the palette without touching the field: suppression is
   * cleared by the next value change, so the derived open rule re-opens it only
   * then (UI-SPEC §3).
   */
  const [paletteSuppressed, setPaletteSuppressed] = useState(false);
  const [dictationErrorDismissed, setDictationErrorDismissed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** Last-chip removal returns focus here (UI-SPEC focus-return contract). */
  const focusTextarea = useCallback(() => {
    textareaRef.current?.focus();
  }, []);
  const enterToSend = useChatStore((s) => s.preferences.enterToSend);
  const dictation = useSpeechRecognition();
  /** The span the current dictation session owns; everything else is preserved. */
  const dictatedRef = useRef({ start: 0, length: 0, active: false });
  const lastTranscriptRef = useRef("");

  // One mount only: enabling on selection keeps chip names resolving after the
  // popover closes (UI-SPEC §2).
  const archivesQuery = useArchives(popoverOpen || archiveIds.length > 0);
  const archives = archivesQuery.data ?? [];

  useEffect(() => {
    textareaRef.current?.focus();
  }, [focusKey, isStreaming]);

  // Cancelled attachments are dropped from the next send: only ready ones
  // travel, and a cancelled chip must not block sending.
  const documentsReady = attachment.documents.every(
    (doc) => doc.status === "ready" || doc.status === "cancelled",
  );
  const canSend = value.trim().length > 0 && !isStreaming && documentsReady && !sendBlocked;
  // D-06: name the document state blocking the send instead of only disabling.
  const blockingDocuments = attachment.documents.filter(
    (doc) => doc.status === "uploading" || doc.status === "processing" || doc.status === "error",
  );
  const firstBlockingDocument = blockingDocuments[0];

  const clearDraftAfterSend = () => {
    valueRef.current = "";
    setValue("");
    if (canPersistDraft) {
      clearComposerDraft(draftUserId, draftWorkspaceId, draftChatId);
    }
  };

  const submit = () => {
    if (!canSend) return;
    const trimmed = value.trim();
    const invocation = INVOCATION_PATTERN.exec(trimmed);
    if (invocation) {
      const slug = invocation[1] as string;
      const skill = invocableSkills.find((candidate) => candidate.slug === slug);
      if (skill) {
        const parsed: ParseSkillArgsResult = parseSkillArgs(
          invocation[2] ?? "",
          skill.inputSchema,
          skill.defaultParams,
        );
        if (!parsed.ok) {
          // `missing-required` is a not-silent arm: never downgrade to a
          // normal send, the user would lose the invocation without knowing.
          setParamErrorSlug(slug);
          return;
        }
        setParamErrorSlug(null);
        // D-06: the message stays exactly what the user typed; the structured
        // call rides additively and the server re-resolves it.
        onSend(trimmed, { slug: skill.slug, params: parsed.params });
        clearDraftAfterSend();
        return;
      }
    }
    setParamErrorSlug(null);
    onSend(trimmed);
    clearDraftAfterSend();
  };

  // --- Skills palette (D-07) ---------------------------------------------

  const trimmedStart = value.trimStart();
  const paletteRuleOpen =
    trimmedStart.startsWith("/") && !SPACE_AFTER_SLUG.test(trimmedStart);
  const paletteOpen = paletteRuleOpen && !paletteSuppressed;

  const paletteQuery = value.startsWith("/") ? value.slice(1) : value;
  const filteredPaletteItems = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return invocableSkills;
    return invocableSkills.filter(
      (skill) =>
        skill.slug.toLowerCase().includes(q) ||
        skill.name.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q),
    );
  }, [invocableSkills, paletteQuery]);

  // The palette renders at most ten rows; keep the highlight (and therefore
  // `aria-activedescendant`) inside what is actually rendered.
  const paletteRowCount = Math.min(filteredPaletteItems.length, SKILLS_PALETTE_MAX_ROWS);
  const activeSkill =
    paletteOpen && highlightIndex < paletteRowCount
      ? filteredPaletteItems[highlightIndex]
      : undefined;
  const activeDescendantId = activeSkill
    ? `${PALETTE_OPTION_ID_PREFIX}${activeSkill.slug}`
    : undefined;

  // Reset on open and whenever the filtered list identity changes.
  useEffect(() => {
    setHighlightIndex(0);
  }, [filteredPaletteItems, paletteOpen]);

  const closePalette = useCallback(() => {
    setPaletteSuppressed(true);
  }, []);

  /**
   * Insert `/slug ` replacing the slash-trigger token (the leading `/` plus the
   * typed query), preserving any text before it. Keyboard Enter and a row click
   * share this helper, so both produce the same value. Never sends.
   */
  const insertSkill = (slug: string) => {
    const leadingSlash = value.indexOf("/");
    const prefix = leadingSlash >= 0 ? value.slice(0, leadingSlash) : value;
    const next = `${prefix}/${slug} `;
    applyValue(next);
    setParamErrorSlug(null);
    closePalette();
    const nextCaret = next.length;
    queueMicrotask(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
    });
  };

  // --- Dictation (D-02) ---------------------------------------------------

  const dictationErrorVisible = dictation.error !== null && !dictationErrorDismissed;

  useEffect(() => {
    if (dictation.error) dictatedRef.current.active = false;
  }, [dictation.error]);

  useEffect(() => {
    if (dictation.error) setDictationErrorDismissed(false);
  }, [dictation.error]);

  useEffect(() => {
    if (value === "") setDictationErrorDismissed(true);
  }, [value]);

  useEffect(() => {
    if (!dictation.listening) dictatedRef.current.active = false;
  }, [dictation.listening]);

  // Interim results replace the dictated span only: the typed prefix/suffix is
  // never discarded and nothing is ever sent (Pitfall 5, D-02).
  useEffect(() => {
    const span = dictatedRef.current;
    if (!span.active) return;
    if (dictation.transcript === lastTranscriptRef.current) return;
    lastTranscriptRef.current = dictation.transcript;
    // Capture the dictated length BEFORE setValue: React runs the functional
    // updater on the next render, after `span.length` has been replaced, so
    // reading it inside the updater would strip the typed suffix (#G-245-1).
    const nextTranscript = dictation.transcript;
    const previousLength = span.length;
    applyValue(
      (prev) =>
        prev.slice(0, span.start) +
        nextTranscript +
        prev.slice(span.start + previousLength),
    );
    span.length = nextTranscript.length;
    setParamErrorSlug(null);
  }, [dictation.transcript, applyValue]);

  const toggleDictation = () => {
    if (dictation.listening) {
      dictation.stop();
      return;
    }
    const node = textareaRef.current;
    dictatedRef.current = {
      start: node?.selectionStart ?? value.length,
      length: 0,
      active: true,
    };
    lastTranscriptRef.current = "";
    dictation.resetTranscript();
    dictation.start({ language: toBcp47(i18n.resolvedLanguage ?? "en") });
  };

  // --- Keyboard -----------------------------------------------------------

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (paletteOpen && !e.nativeEvent.isComposing) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightIndex((index) => {
          if (paletteRowCount === 0) return 0;
          const delta = e.key === "ArrowDown" ? 1 : -1;
          return Math.min(Math.max(index + delta, 0), paletteRowCount - 1);
        });
        return;
      }
      if (e.key === "Enter" && paletteRowCount > 0) {
        // Insert-first is the contract: Enter never sends while a row exists.
        e.preventDefault();
        const skill = filteredPaletteItems[Math.min(highlightIndex, paletteRowCount - 1)];
        if (skill) insertSkill(skill.slug);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closePalette();
        return;
      }
    }
    const sendCombo = enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (e.key === "Enter" && sendCombo && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const comboboxProps = paletteOpen
    ? {
        role: "combobox" as const,
        "aria-autocomplete": "list" as const,
        "aria-expanded": true,
        "aria-controls": PALETTE_LIST_ID,
        ...(activeDescendantId ? { "aria-activedescendant": activeDescendantId } : {}),
      }
    : {};

  const micDisabled = isStreaming || trimmedStart.startsWith("/");
  const chipsPresent = attachment.documents.length > 0 || archiveIds.length > 0;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-3">
      <div className="relative rounded-3xl border bg-surface p-2 shadow-sm transition-colors focus-within:border-ring/60">
        {chipsPresent ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 px-2 pt-1 pb-2">
            {attachment.documents.map((doc) => (
              <AttachmentChip
                key={doc.key}
                name={doc.name}
                status={doc.status}
                progress={doc.progress}
                error={doc.error}
                {...(onRetryAttachment ? { onRetry: () => onRetryAttachment(doc.key) } : {})}
                onRemove={() => onRemoveAttachment(doc.key)}
              />
            ))}
            {!attachment.canAttach ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t("chat.attachment.maxReached", { max: MAX_ATTACHED_DOCUMENTS })}
              </span>
            ) : null}
            <ArchiveAttachPicker
              mode="chips"
              selectedIds={archiveIds}
              onToggle={onToggleArchive}
              archives={archives}
              onFocusFallback={focusTextarea}
            />
          </div>
        ) : null}
        {firstBlockingDocument ? (
          <p role="status" className="px-2 pb-1 text-xs break-words text-muted-foreground">
            {firstBlockingDocument.status === "error"
              ? t("chat.attachment.blockedError", { name: firstBlockingDocument.name })
              : t("chat.attachment.blockedProcessing", { name: firstBlockingDocument.name })}
          </p>
        ) : null}
        {dictationErrorVisible ? (
          <p role="alert" className="px-2 pb-1 text-xs break-words text-destructive">
            {t(dictation.error as string)}
          </p>
        ) : null}
        {paramErrorSlug ? (
          <p role="alert" className="px-2 pb-1 text-xs break-words text-destructive">
            {t("chat.skillsPalette.paramError", { slug: paramErrorSlug })}
          </p>
        ) : null}
        <textarea
          ref={textareaRef}
          value={value}
          {...comboboxProps}
          onChange={(e) => {
            applyValue(e.target.value);
            setParamErrorSlug(null);
            // The next qualifying value change re-opens a suppressed palette.
            setPaletteSuppressed(false);
          }}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={t("chat.placeholder")}
          className="field-sizing-content block max-h-52 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-[15px] outline-none placeholder:text-muted-foreground"
        />
        <div className="flex items-center justify-between px-1">
          <div className="flex min-w-0 items-center gap-1">
            {modelSlot}
            <input
              ref={fileRef}
              type="file"
              multiple
              // 261205-jg3 (D-07): picker hint only — the server multer
              // fileFilter remains the authority. Images are accepted as
              // OCR-to-text, never embedded directly.
              accept=".pdf,.md,.txt,.csv,.docx,.xls,.xlsx,image/png,image/jpeg,image/webp,image/tiff"
              className="hidden"
              onChange={(e) => {
                const files = e.target.files;
                if (files && files.length > 0) onAttachFiles(Array.from(files));
                e.target.value = "";
              }}
            />
            <button
              type="button"
              aria-label={t("chat.attachment.add")}
              disabled={isStreaming || !attachment.canAttach}
              onClick={() => fileRef.current?.click()}
              className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <Paperclip className="h-[18px] w-[18px]" />
            </button>
            {dictation.supported ? (
              <button
                type="button"
                aria-label={
                  dictation.listening ? t("chat.dictation.stop") : t("chat.dictation.start")
                }
                aria-pressed={dictation.listening}
                disabled={micDisabled}
                onClick={toggleDictation}
                className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <Mic
                  className={cn(
                    "h-[18px] w-[18px]",
                    dictation.listening && "text-destructive",
                  )}
                />
              </button>
            ) : null}
            <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={t("chat.knowledge.open")}
                  aria-haspopup="dialog"
                  aria-expanded={popoverOpen}
                  disabled={isStreaming}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
                >
                  <Library className="h-[18px] w-[18px]" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                side="top"
                align="start"
                sideOffset={8}
                className="w-80 max-w-[90vw] p-0"
              >
                <ArchiveAttachPicker
                  mode="panel"
                  archives={archives}
                  selectedIds={archiveIds}
                  onToggle={onToggleArchive}
                  loading={archivesQuery.isLoading}
                  error={archivesQuery.isError}
                  onRetry={() => void archivesQuery.refetch()}
                />
              </PopoverContent>
            </Popover>
            <ImageGenerationPopover
              workspaceId={imageWorkspaceId}
              chatId={imageChatId}
              disabled={imageDisabled || isStreaming}
            />
          </div>
          {isStreaming ? (
            <button
              type="button"
              aria-label={t("chat.stop")}
              onClick={onStop}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-105 active:scale-95"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              aria-label={t("chat.send")}
              onClick={submit}
              disabled={!canSend}
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-all",
                "hover:scale-105 active:scale-95 disabled:scale-100 disabled:bg-muted disabled:text-muted-foreground",
              )}
            >
              <ArrowUp className="h-[18px] w-[18px]" />
            </button>
          )}
        </div>
        <SkillsPalette
          open={paletteOpen}
          query={value}
          items={filteredPaletteItems}
          loading={skillsLoading}
          error={skillsError}
          {...(onRetrySkills ? { onRetry: onRetrySkills } : {})}
          highlightIndex={highlightIndex}
          onHighlightChange={setHighlightIndex}
          onSelect={insertSkill}
          onClose={closePalette}
          hiddenConnectorProviders={hiddenConnectorProviders}
          listId={PALETTE_LIST_ID}
          optionIdPrefix={PALETTE_OPTION_ID_PREFIX}
        />
        {dictation.listening ? (
          <span role="status" aria-live="polite" className="sr-only">
            {t("chat.dictation.listening")}
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-center text-xs text-muted-foreground">{t("chat.aiDisclaimer")}</p>
    </div>
  );
}

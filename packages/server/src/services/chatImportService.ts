// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { v4 as uuidv4 } from "uuid";
import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { isDlpEnabled } from "./dlpEnabledService";
import { countByType, getDlpBypassRoles, type DlpMatchCount } from "../filters/plugins/dlp";
import { scanContentAsync } from "./dlpFilter";
import { logEvent } from "./eventLogService";
import { logger } from "../utils/logger";
// Phase 276 (SEARCH-01, D-02): index imported messages after their transaction commits.
import { indexChatMessageVector } from "./chatSearchService";

// ===== Format Detection =====

/**
 * Detect the import format based on structural sniffing of the JSON data.
 * Returns the format string or null if unrecognized.
 */
export function detectImportFormat(data: unknown): "simmetric" | "chatgpt" | "claude" | "openwebui" | "generic" | null {
  if (data === null || data === undefined) return null;

  if (typeof data === "object" && !Array.isArray(data) && data !== null) {
    // Simmetric export format (D-03): workspace export or single-chat export
    // wrapper `{ chats: [...] }`. Each element must carry a `messages` array;
    // an empty `chats: []` (empty workspace export) is valid with 0 chats.
    const chats = (data as Record<string, unknown>).chats;
    if (Array.isArray(chats)) {
      const firstChat = chats[0];
      if (
        chats.length === 0 ||
        (typeof firstChat === "object" &&
          firstChat !== null &&
          Array.isArray((firstChat as Record<string, unknown>).messages))
      ) {
        return "simmetric";
      }
    }

    // Normalize: if single ChatGPT conversation (object with mapping), wrap in array
    if ("mapping" in (data as Record<string, unknown>)) {
      data = [data];
    }
  }

  if (!Array.isArray(data) || data.length === 0) return null;

  const first = data[0];
  if (typeof first !== "object" || first === null) return null;

  // ChatGPT format: array where first element has "mapping" property
  if ("mapping" in first) {
    return "chatgpt";
  }

  // Claude format: array where first element has "chat_messages" property
  if ("chat_messages" in first) {
    return "claude";
  }

  // Open WebUI format: array where first element has "messages" AND ("models" OR "history")
  if ("messages" in first && ("models" in first || "history" in first)) {
    return "openwebui";
  }

  // Generic JSON format: array where first element has "messages" (array of objects with role and content)
  if ("messages" in first) {
    const msgs = (first as Record<string, unknown>).messages;
    if (Array.isArray(msgs) && msgs.length > 0 && typeof msgs[0] === "object" && msgs[0] !== null) {
      if ("role" in msgs[0] && "content" in msgs[0]) {
        return "generic";
      }
    }
  }

  return null;
}

// ===== Parsers =====

interface ParsedMessage {
  role: string;
  content: string;
  timestamp?: string;
  model?: string | null;
}

interface ParsedChat {
  title: string;
  messages: ParsedMessage[];
  attachmentCount: number;
  folderName: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  skippedMessageCount: number;
}

/**
 * Parse ChatGPT export format (D-04).
 * Each element has a "mapping" object mapping UUIDs to message nodes,
 * and an optional "title" field. When the mapping carries parent/children
 * links the real tree is walked (toward `current_node` when present, else
 * from root nodes) with a visited Set against cycles; a mapping with no link
 * metadata keeps insertion order.
 */
type ImportElement = Record<string, unknown>;

interface ParseCounters {
  attachmentCount: number;
  skippedMessageCount: number;
}

/** Untrusted import elements must be plain JSON objects, never arrays/null/primitives. */
function isRecord(value: unknown): value is ImportElement {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Same title rule for every parser (preview and confirm): trim, cap 200, fallback. */
function normalizeTitle(value: unknown, fallback: string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  return raw.slice(0, 200) || fallback;
}

/** Shape-safe skip: a malformed chat entry becomes an empty (skipped) chat. */
function emptyParsedChat(title: string): ParsedChat {
  return {
    title,
    messages: [],
    attachmentCount: 0,
    folderName: null,
    createdAt: null,
    updatedAt: null,
    skippedMessageCount: 0,
  };
}

function chatGptNodeMessage(node: unknown, counters: ParseCounters): ParsedMessage | null {
  if (!isRecord(node)) return null;
  const message = node.message;
  if (!isRecord(message)) return null;
  const author = isRecord(message.author) ? message.author : null;

  const role = author?.role;
  if (role !== "user" && role !== "assistant") {
    counters.skippedMessageCount++;
    return null;
  }

  const messageContent = isRecord(message.content) ? message.content : null;
  const contentParts = messageContent?.parts;
  if (!Array.isArray(contentParts)) {
    counters.skippedMessageCount++;
    return null;
  }

  // Join text parts, count non-text parts as attachments (D-04).
  const textParts: string[] = [];
  for (const part of contentParts) {
    if (typeof part === "string") {
      textParts.push(part);
    } else {
      counters.attachmentCount++;
    }
  }

  const content = textParts.join("\n");
  if (!content.trim()) {
    counters.skippedMessageCount++;
    return null;
  }
  return { role, content };
}

function collectChatGPTNodes(mapping: Record<string, ImportElement>, currentNode: unknown): unknown[] {
  const entries = Object.entries(mapping);
  const hasLinks = entries.some(
    ([, node]) => node && typeof node === "object" && ("parent" in node || "children" in node),
  );
  if (!hasLinks) {
    return entries.map(([, node]) => node);
  }

  const visited = new Set<string>();
  const ordered: unknown[] = [];
  const inMapping = (id: string) => Object.prototype.hasOwnProperty.call(mapping, id);

  if (typeof currentNode === "string" && inMapping(currentNode)) {
    // Walk parent pointers from current_node back to the root, then reverse.
    const chain: string[] = [];
    let current: string | null = currentNode;
    while (current !== null && !visited.has(current) && inMapping(current)) {
      visited.add(current);
      chain.push(current);
      const node = mapping[current] as { parent?: unknown };
      current = typeof node?.parent === "string" ? node.parent : null;
    }
    for (const id of chain.reverse()) ordered.push(mapping[id]);
    return ordered;
  }

  const dfs = (id: string): void => {
    if (visited.has(id) || !inMapping(id)) return;
    visited.add(id);
    ordered.push(mapping[id]);
    const node = mapping[id] as { children?: unknown };
    if (Array.isArray(node?.children)) {
      for (const child of node.children) {
        if (typeof child === "string") dfs(child);
      }
    }
  };

  for (const [id, node] of entries) {
    const parent = (node as { parent?: unknown })?.parent;
    if (parent === null || parent === undefined) dfs(id);
  }
  // Cycle / disconnected safety: emit any remaining nodes once, in value order.
  for (const [id] of entries) {
    if (!visited.has(id)) dfs(id);
  }
  return ordered;
}

export function parseChatGPT(data: ImportElement[]): ParsedChat[] {
  return data.map((element: ImportElement) => {
    if (!isRecord(element)) return emptyParsedChat("Untitled Chat");
    const title = normalizeTitle(element.title, "Untitled Chat");
    const counters: ParseCounters = { attachmentCount: 0, skippedMessageCount: 0 };
    const messages: ParsedMessage[] = [];
    const mapping = isRecord(element.mapping)
      ? (element.mapping as Record<string, ImportElement>)
      : {};

    for (const node of collectChatGPTNodes(mapping, element.current_node)) {
      const parsed = chatGptNodeMessage(node, counters);
      if (parsed) messages.push(parsed);
    }

    return {
      title,
      messages,
      attachmentCount: counters.attachmentCount,
      folderName: null,
      createdAt: null,
      updatedAt: null,
      skippedMessageCount: counters.skippedMessageCount,
    };
  });
}

/**
 * Parse Claude export format (D-04).
 * Each element has "chat_messages" array and optional "name" field.
 * Keeps chat_messages order; accepts text as a string or an array of blocks
 * ({ type: "text", text } joined with "\n", every other block an attachment).
 */
export function parseClaude(data: ImportElement[]): ParsedChat[] {
  return data.map((element: ImportElement) => {
    if (!isRecord(element)) return emptyParsedChat("Untitled Chat");
    const title = normalizeTitle(element.name, "Untitled Chat");
    let attachmentCount = 0;
    let skippedMessageCount = 0;

    const messages: ParsedMessage[] = [];
    const chatMessages = Array.isArray(element.chat_messages) ? element.chat_messages : [];

    for (const rawMsg of chatMessages) {
      if (!isRecord(rawMsg)) {
        skippedMessageCount++;
        continue;
      }
      const msg = rawMsg as { sender?: string; text?: unknown };
      // Map sender to role ("human" -> "user", "assistant" -> "assistant").
      let role: string;
      if (msg.sender === "human") {
        role = "user";
      } else if (msg.sender === "assistant") {
        role = "assistant";
      } else {
        skippedMessageCount++;
        continue;
      }

      let content: string;
      if (typeof msg.text === "string") {
        content = msg.text;
      } else if (Array.isArray(msg.text)) {
        const textParts: string[] = [];
        for (const block of msg.text) {
          if (
            block &&
            typeof block === "object" &&
            (block as { type?: unknown }).type === "text" &&
            typeof (block as { text?: unknown }).text === "string"
          ) {
            textParts.push((block as { text: string }).text);
          } else {
            attachmentCount++;
          }
        }
        content = textParts.join("\n");
      } else {
        // Non-string, non-array text keeps counting as an attachment.
        attachmentCount++;
        continue;
      }

      if (!content.trim()) {
        skippedMessageCount++;
        continue;
      }
      messages.push({ role, content });
    }

    return {
      title,
      messages,
      attachmentCount,
      folderName: null,
      createdAt: null,
      updatedAt: null,
      skippedMessageCount,
    };
  });
}

function openWebUiMessage(node: unknown, counters: ParseCounters): ParsedMessage | null {
  if (!node || typeof node !== "object") {
    counters.skippedMessageCount++;
    return null;
  }
  const msg = node as { role?: unknown; content?: unknown };
  if (msg.role !== "user" && msg.role !== "assistant") {
    counters.skippedMessageCount++;
    return null;
  }
  if (typeof msg.content !== "string") {
    // Skip non-text content (attachments per D-12).
    counters.attachmentCount++;
    return null;
  }
  if (!msg.content.trim()) {
    counters.skippedMessageCount++;
    return null;
  }
  return { role: msg.role, content: msg.content };
}

function collectOpenWebUiMessages(element: ImportElement): unknown[] {
  const history = element.history;
  if (history && typeof history === "object" && !Array.isArray(history)) {
    const h = history as { messages?: unknown; currentId?: unknown };
    if (h.messages && typeof h.messages === "object" && !Array.isArray(h.messages)) {
      const record = h.messages as Record<string, unknown>;
      const entries = Object.entries(record);
      const hasLinks = entries.some(
        ([, node]) => node && typeof node === "object" && ("parentId" in node || "childrenIds" in node),
      );
      if (!hasLinks) {
        return entries.map(([, node]) => node);
      }

      const visited = new Set<string>();
      const ordered: unknown[] = [];
      const inRecord = (id: string) => Object.prototype.hasOwnProperty.call(record, id);

      const currentId = typeof h.currentId === "string" ? h.currentId : undefined;
      if (currentId && inRecord(currentId)) {
        const chain: string[] = [];
        let current: string | null = currentId;
        while (current !== null && !visited.has(current) && inRecord(current)) {
          visited.add(current);
          chain.push(current);
          const node = record[current] as { parentId?: unknown };
          current = typeof node?.parentId === "string" ? node.parentId : null;
        }
        for (const id of chain.reverse()) ordered.push(record[id]);
        return ordered;
      }

      const dfs = (id: string): void => {
        if (visited.has(id) || !inRecord(id)) return;
        visited.add(id);
        ordered.push(record[id]);
        const node = record[id] as { childrenIds?: unknown };
        if (Array.isArray(node?.childrenIds)) {
          for (const child of node.childrenIds) {
            if (typeof child === "string") dfs(child);
          }
        }
      };

      for (const [id, node] of entries) {
        const parentId = (node as { parentId?: unknown })?.parentId;
        if (parentId === null || parentId === undefined) dfs(id);
      }
      for (const [id] of entries) {
        if (!visited.has(id)) dfs(id);
      }
      return ordered;
    }
  }

  const msgs = element.messages;
  return Array.isArray(msgs) ? msgs : [];
}

/**
 * Parse Open WebUI export format (D-04).
 * Each element has "messages" array and optional "title". When
 * `history.messages` is present it is walked as a parentId/childrenIds tree
 * (starting from `history.currentId` when present, else from roots);
 * otherwise the `messages` array order is kept.
 */
export function parseOpenWebUI(data: ImportElement[]): ParsedChat[] {
  return data.map((element: ImportElement) => {
    if (!isRecord(element)) return emptyParsedChat("Untitled Chat");
    const title = normalizeTitle(element.title, "Untitled Chat");
    const counters: ParseCounters = { attachmentCount: 0, skippedMessageCount: 0 };
    const messages: ParsedMessage[] = [];

    for (const node of collectOpenWebUiMessages(element)) {
      const parsed = openWebUiMessage(node, counters);
      if (parsed) messages.push(parsed);
    }

    return {
      title,
      messages,
      attachmentCount: counters.attachmentCount,
      folderName: null,
      createdAt: null,
      updatedAt: null,
      skippedMessageCount: counters.skippedMessageCount,
    };
  });
}

/**
 * Parse generic JSON export format (D-04).
 * Each element has "messages" array with "role" and "content" string fields.
 * Keeps array order; a missing/non-string role defaults to "user"; other
 * roles and non-string content are skipped and counted.
 */
export function parseGeneric(data: ImportElement[]): ParsedChat[] {
  return data.map((element: ImportElement, index: number) => {
    const fallbackTitle = `Imported Chat ${index + 1}`;
    if (!isRecord(element)) return emptyParsedChat(fallbackTitle);
    const title = normalizeTitle(element.title, fallbackTitle);
    let skippedMessageCount = 0;
    const messages: ParsedMessage[] = [];
    // D-08: `element.messages` is `unknown` (ImportElement is a string-keyed
    // record). Narrow to the generic-format message array shape — `role` +
    // `content` are both optional at the parse boundary; the guards below
    // narrow before pushing.
    const msgs = Array.isArray(element.messages) ? element.messages : [];

    for (const rawMsg of msgs) {
      if (!isRecord(rawMsg)) {
        skippedMessageCount++;
        continue;
      }
      const msg = rawMsg as { role?: unknown; content?: unknown };
      // WR-04 tolerance: string content is required; a missing/non-string
      // role defaults to "user".
      if (typeof msg.content !== "string") {
        skippedMessageCount++;
        continue;
      }
      const role = typeof msg.role === "string" ? msg.role : "user";
      if (role !== "user" && role !== "assistant") {
        skippedMessageCount++;
        continue;
      }
      messages.push({ role, content: msg.content });
    }

    return {
      title,
      messages,
      attachmentCount: 0,
      folderName: null,
      createdAt: null,
      updatedAt: null,
      skippedMessageCount,
    };
  });
}

/**
 * Parse Simmetric export format (D-03).
 * Each element is a ChatExportItem from the `{ chats: [...] }` export wrapper.
 * Preserves title, system role, order, timestamps and model while counting
 * messages that are dropped for unsupported roles or non-string/empty content.
 */
export function parseSimmetric(chats: ImportElement[]): ParsedChat[] {
  return chats.map((element: ImportElement) => {
    if (!isRecord(element)) return emptyParsedChat("Untitled Chat");
    const title = normalizeTitle(element.title, "Untitled Chat");
    const folderName =
      typeof element.folderName === "string" && element.folderName.length > 0
        ? element.folderName
        : null;
    const createdAt = typeof element.createdAt === "string" ? element.createdAt : null;
    const updatedAt = typeof element.updatedAt === "string" ? element.updatedAt : null;

    let skippedMessageCount = 0;
    const messages: ParsedMessage[] = [];
    const rawMessages = Array.isArray(element.messages) ? element.messages : [];

    for (const raw of rawMessages) {
      if (typeof raw !== "object" || raw === null) {
        skippedMessageCount++;
        continue;
      }
      const msg = raw as { role?: unknown; content?: unknown; timestamp?: unknown; model?: unknown };
      const role = msg.role;
      const content = msg.content;
      if (
        (role !== "user" && role !== "assistant" && role !== "system") ||
        typeof content !== "string" ||
        content.trim().length === 0
      ) {
        skippedMessageCount++;
        continue;
      }

      const parsed: ParsedMessage = {
        role,
        content,
        model: typeof msg.model === "string" && msg.model.length > 0 ? msg.model : null,
      };
      if (typeof msg.timestamp === "string") {
        parsed.timestamp = msg.timestamp;
      }
      messages.push(parsed);
    }

    return {
      title,
      messages,
      attachmentCount: 0,
      folderName,
      createdAt,
      updatedAt,
      skippedMessageCount,
    };
  });
}

// ===== DLP import gate (D-05) =====

interface DlpGateResult {
  active: boolean;
  perChatCounts: DlpMatchCount[][];
  totalMatches: number;
}

/**
 * Deterministic DLP step shared by preview and confirm. Mirrors the chat
 * inlet gate: active only when DLP_ENABLED resolves enabled through the
 * single shared isDlpEnabled() resolver and the caller holds no bypass role. Scans every message of each non-empty parsed chat, replaces
 * matched content with `redactedText`, and aggregates `{ type, count }`
 * counts sorted by type. Never carries matched text or content out.
 */
async function applyDlpImportGate(
  parsedChats: ParsedChat[],
  userRoles?: string[],
): Promise<DlpGateResult> {
  const perChatCounts: DlpMatchCount[][] = parsedChats.map(() => []);

  // Fail-safe (mirrors the chat inlet, D-05/D-07): the resolver treats a
  // config read failure as enabled — scanning and redaction stay active and
  // the failure is logged metadata-only (code=dlp.enabled_read) — so an
  // unreadable setting never rejects the preview/confirm request and never
  // silently disables masking.
  if (!(await isDlpEnabled())) {
    return { active: false, perChatCounts, totalMatches: 0 };
  }

  let bypassRoles: string[] = [];
  try {
    bypassRoles = await getDlpBypassRoles(userRoles ?? []);
  } catch {
    bypassRoles = [];
  }
  if (bypassRoles.length > 0) {
    return { active: false, perChatCounts, totalMatches: 0 };
  }

  let totalMatches = 0;
  for (let i = 0; i < parsedChats.length; i++) {
    const chat = parsedChats[i]!;
    if (chat.messages.length === 0) continue;

    const aggregated = new Map<string, number>();
    for (const message of chat.messages) {
      const scan = await scanContentAsync(message.content);
      if (!scan.hasMatch) continue;
      message.content = scan.redactedText;
      for (const entry of countByType(scan.matches)) {
        aggregated.set(entry.type, (aggregated.get(entry.type) ?? 0) + entry.count);
      }
    }

    const matchCounts = [...aggregated.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([type, count]) => ({ type, count }));
    perChatCounts[i] = matchCounts;
    totalMatches += matchCounts.reduce((sum, entry) => sum + entry.count, 0);
  }

  return { active: true, perChatCounts, totalMatches };
}

function mergeDlpCounts(target: Map<string, number>, counts: DlpMatchCount[]): void {
  for (const entry of counts) {
    target.set(entry.type, (target.get(entry.type) ?? 0) + entry.count);
  }
}

// ===== Preview & Import =====

export const UNRECOGNIZED_FORMAT_ERROR =
  "Unrecognized import format. Supported formats: Simmetric export, ChatGPT, Claude, Open WebUI, and generic JSON.";

function resolveImportItems(data: unknown, format: string): ImportElement[] {
  if (format === "simmetric") {
    const chats = (data as Record<string, unknown> | null)?.chats;
    return Array.isArray(chats) ? (chats as ImportElement[]) : [];
  }
  // Mirror detectImportFormat's single-conversation normalization: a lone
  // ChatGPT object `{ mapping: ... }` must be wrapped once here too, otherwise
  // parseChatGPT receives a non-array and crashes both preview and confirm.
  if (
    format === "chatgpt" &&
    data !== null &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    "mapping" in data
  ) {
    return [data as ImportElement];
  }
  return Array.isArray(data) ? (data as ImportElement[]) : [];
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/**
 * Generate an import preview showing detected format, chat count, message count, and warnings.
 * Returns preview object or error object.
 */
export async function generateImportPreview(
  data: unknown,
  options?: { userRoles?: string[] },
): Promise<{ format: string; chats: { title: string; messageCount: number }[]; warnings: { type: string; count: number }[] } | { error: string }> {
  const format = detectImportFormat(data);
  if (!format) {
    return { error: UNRECOGNIZED_FORMAT_ERROR };
  }

  let parsedChats: ParsedChat[];
  const dataArray = resolveImportItems(data, format);
  switch (format) {
    case "simmetric":
      parsedChats = parseSimmetric(dataArray);
      break;
    case "chatgpt":
      parsedChats = parseChatGPT(dataArray);
      break;
    case "claude":
      parsedChats = parseClaude(dataArray);
      break;
    case "openwebui":
      parsedChats = parseOpenWebUI(dataArray);
      break;
    case "generic":
      parsedChats = parseGeneric(dataArray);
      break;
    default:
      return { error: UNRECOGNIZED_FORMAT_ERROR };
  }

  const totalAttachmentCount = parsedChats.reduce((sum, c) => sum + c.attachmentCount, 0);
  const totalSkippedMessages = parsedChats.reduce((sum, c) => sum + c.skippedMessageCount, 0);
  const nonEmptyChats = parsedChats.filter(c => c.messages.length > 0);
  const chatsSkipped = parsedChats.length - nonEmptyChats.length;

  // D-05: preview scans the same non-empty chats confirm would import. The
  // warning carries only the aggregate total, never a per-type breakdown,
  // matched text, content or category names.
  const dlp = await applyDlpImportGate(nonEmptyChats, options?.userRoles);

  // D-04/D-05: deterministic count-only warnings, non-zero entries only, in
  // fixed order attachments_skipped, messages_skipped, chats_skipped,
  // dlp_redacted.
  const warnings: { type: string; count: number }[] = [];
  if (totalAttachmentCount > 0) {
    warnings.push({ type: "attachments_skipped", count: totalAttachmentCount });
  }
  if (totalSkippedMessages > 0) {
    warnings.push({ type: "messages_skipped", count: totalSkippedMessages });
  }
  if (chatsSkipped > 0) {
    warnings.push({ type: "chats_skipped", count: chatsSkipped });
  }
  if (dlp.totalMatches > 0) {
    warnings.push({ type: "dlp_redacted", count: dlp.totalMatches });
  }

  return {
    format,
    chats: nonEmptyChats.map(c => ({ title: c.title, messageCount: c.messages.length })),
    warnings,
  };
}

/**
 * Import chats into a workspace.
 * Creates new Chat and ChatMessage records with new UUIDs per D-13.
 * Skips chats that fail to import and reports the count.
 */
export async function importChats(
  workspaceId: string,
  userId: string,
  data: unknown,
  format: string,
  options?: { userRoles?: string[]; organizationId?: string },
): Promise<{ imported: number; skipped: number }> {
  let parsedChats: ParsedChat[];
  const dataArray = resolveImportItems(data, format);
  switch (format) {
    case "simmetric":
      parsedChats = parseSimmetric(dataArray);
      break;
    case "chatgpt":
      parsedChats = parseChatGPT(dataArray);
      break;
    case "claude":
      parsedChats = parseClaude(dataArray);
      break;
    case "openwebui":
      parsedChats = parseOpenWebUI(dataArray);
      break;
    case "generic":
      parsedChats = parseGeneric(dataArray);
      break;
    default:
      throw new Error(`Unsupported import format: ${format}`);
  }

  // D-05: confirm re-parses and re-scans the uploaded file (never trusting
  // preview output) before building the Prisma writes, so stored content is
  // redacted deterministically.
  const dlp = await applyDlpImportGate(parsedChats, options?.userRoles);
  const dlpAggregate = new Map<string, number>();

  // D-03: map folderName to an existing live folder inside the target
  // workspace only; first row by (createdAt, id) wins. Never create folders.
  const folders = await prisma.chatFolder.findMany({
    where: { workspaceId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const folderIdByName = new Map<string, string>();
  for (const folder of folders) {
    if (!folderIdByName.has(folder.name)) {
      folderIdByName.set(folder.name, folder.id);
    }
  }

  let imported = 0;
  let skipped = 0;

  for (let chatIndex = 0; chatIndex < parsedChats.length; chatIndex++) {
    const parsedChat = parsedChats[chatIndex]!;
    if (parsedChat.messages.length === 0) {
      skipped++;
      continue;
    }

    try {
      const chatId = uuidv4();
      const chatCreatedAt = parseIsoDate(parsedChat.createdAt) ?? new Date();
      const chatUpdatedAt = parseIsoDate(parsedChat.updatedAt) ?? chatCreatedAt;
      const folderId = parsedChat.folderName
        ? (folderIdByName.get(parsedChat.folderName) ?? null)
        : null;

      let previousTimestamp = chatCreatedAt;
      const importedMessageIds: string[] = [];
      const messageCreates = parsedChat.messages.map((msg, index) => {
        const candidate = parseIsoDate(msg.timestamp);
        const messageCreatedAt =
          candidate !== null && candidate.getTime() > previousTimestamp.getTime()
            ? candidate
            : new Date(
                Math.max(
                  chatCreatedAt.getTime() + index,
                  previousTimestamp.getTime() + 1,
                ),
              );
        previousTimestamp = messageCreatedAt;
        const messageId = uuidv4();
        importedMessageIds.push(messageId);
        return prisma.chatMessage.create({
          data: {
            id: messageId,
            chatId,
            role: msg.role,
            content: msg.content,
            // Explicit org stamp: tenant-scoped reads filter ChatMessage by
            // organizationId — the schema @default hid imported chats in
            // every non-default org.
            ...(options?.organizationId ? { organizationId: options.organizationId } : {}),
            createdAt: messageCreatedAt,
            // Audit fix: persist `modelUsed` (the key assistant rows written by
            // chat.ts carry and the UI renders); the export still reads
            // `modelUsed ?? model` for legacy imported rows.
            metadata:
              typeof msg.model === "string" && msg.model.length > 0
                ? JSON.stringify({ modelUsed: msg.model })
                : null,
          },
        });
      });

      await prisma.$transaction(
        [
          prisma.chat.create({
            data: {
              id: chatId,
              workspaceId,
              name: parsedChat.title.slice(0, 200),
              folderId,
              // Phase 274 (D-03): deterministic owner stamp — the importing user.
              createdBy: userId,
              ...(options?.organizationId ? { organizationId: options.organizationId } : {}),
              createdAt: chatCreatedAt,
              updatedAt: chatUpdatedAt,
            },
          }),
          ...messageCreates,
        ] as unknown as Array<Prisma.PrismaPromise<unknown>>
      );
      // Phase 276 (SEARCH-01, D-02): index only after the transaction commits,
      // so a rejected/skipped chat never triggers helper calls.
      for (const messageId of importedMessageIds) {
        await indexChatMessageVector(messageId);
      }
      imported++;
      // D-05: track DLP counts only for chats whose transaction succeeded.
      mergeDlpCounts(dlpAggregate, dlp.perChatCounts[chatIndex] ?? []);
    } catch (err: unknown) {
      // T-275-02: operational diagnostics only — never chat titles or content.
      logger.warn("[chat-import] chat failed to import", {
        chatIndex,
        error: err instanceof Error ? err.name : "unknown",
      });
      skipped++;
    }
  }

  const matchCounts = [...dlpAggregate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, count]) => ({ type, count }));
  const totalMatches = matchCounts.reduce((sum, entry) => sum + entry.count, 0);
  if (totalMatches > 0) {
    // D-05: counts-only audit event; never content, titles or matched text.
    await logEvent("dlp", workspaceId, "dlp.import_redacted", userId, { matchCounts });
  }

  return { imported, skipped };
}
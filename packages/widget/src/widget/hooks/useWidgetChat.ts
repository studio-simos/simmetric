// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState, useCallback, useRef, useEffect } from "preact/hooks";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import { t } from "../i18n";

// D-02 (Phase 90): split-host seam — identical to agent/skills.ts:44-45 and
// hooks/useChat.ts:25,39. `import type` is erased by esbuild at bundle time →
// zero runtime dependency on @simmetric-chat/shared in the IIFE bundle
// (vite.widget.config.ts has NO @simmetric-chat/shared alias). D-04: `score` is
// now optional (shared superset, Phase 87 D-01); widget consumers that read
// `citation.score` MUST narrow with `!== undefined` (graceful omission, not
// a placeholder). No widget consumer currently reads `.score` (grep-verified).
import type { SourceCitation, ChatMemoryMode } from "@simmetric-chat/shared";
import { WIDGET_LOCALES } from "@simmetric-chat/shared";
import { chatMemoryStorageScope, isChatMemoryExpired, type ChatMemoryStorageScope } from "./chatMemory";
export type { SourceCitation } from "@simmetric-chat/shared";

export interface WidgetMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  citations?: SourceCitation[];
  /** Phase 222 (PRIVIND-01, D-10 — WIDGET VISITORS BOOLEAN ONLY): the run's
   *  privacy verdict from the done aggregate. The verdict is boolean+count —
   *  the payload NEVER rides the widget surface (hard-never: P5/P6).
   *  Absent → no badge (old persisted conversations have no verdict). */
  privacy?: { online: boolean; counted: number } | null;
}

export interface RateLimitInfo {
  hourlyRemaining?: number;
  dailyRemaining?: number;
  retryAfter?: number;
}

export interface UseWidgetChatReturn {
  messages: WidgetMessage[];
  isStreaming: boolean;
  error: string | null;
  chatId: string | null;
  rateLimit: RateLimitInfo | null;
  sessionLimitReached: boolean;
  sessionToken: string | null;
  sendMessage: (message: string) => Promise<void>;
  abortStream: () => void;
  clearError: () => void;
}

const API_BASE = "/api";

// WID-03 D-05/D-06: storage helpers moved from opaque iframe sessionStorage to
// the loader's (parent page) sessionStorage via postMessage. The iframe stays
// sandboxed (no allow-same-origin), the loader has a stable origin, and the
// iframe validates the storage-data reply came from its parent before accepting
// it (defense-in-depth; server still validates the token on every chat request
// via sessionMiddleware → 401 fail-safe).
//
// CRITICAL (CR-01 fix): the iframe is sandboxed WITHOUT allow-same-origin, so
// window.location.origin is the opaque origin and serializes to the string
// "null". event.origin of a message from the parent is the host page's REAL
// origin (e.g. "https://example.com"). Comparing the two ALWAYS fails → every
// storage-data reply was rejected → 500ms timeout → null → a new session was
// created on every load → blow-through 5-sessions/day was NOT prevented
// (root cause of WID-03 intact). The correct validation is event.source ===
// window.parent: only the loader (our parent) is allowed to answer storage-data.
// Sibling iframes and host-page scripts have a different event.source and are
// ignored.
//
// requestStorageFromLoader: posts simmetric:storage-get to the parent and awaits
// simmetric:storage-data. Resolves with the data map (or null on timeout/source
// mismatch). Timeout default 500ms (Pitfall 5: await BEFORE POST /api/sessions
// so a cached valid token is reused and no blow-through happens).
//
// 131-05 (G-131-18): request/reply correlation. Each storage-get carries a
// per-request requestId; the loader echoes it in the storage-data reply; the
// handler resolves ONLY the request whose id matches. Without this, concurrent
// reads (ChatPanel mount: consent + leadSubmitted, plus useWidgetChat's
// session read) resolved on the FIRST reply — the leadSubmitted restore always
// resolved null and the lead card re-showed after reload (deterministic
// 100/100). Legacy cached loaders (max-age=3600) that never learned the echo
// degrade to unambiguous single-flight: a no-requestId reply resolves only
// when exactly ONE storage-get is pending; multi-pending legacy broadcasts are
// ignored → timeout → null (never the wrong data). The event.source ===
// window.parent check stays (CR-01) — the requestId match adds a second binding
// (T-131-12): only the loader can echo the per-request nonce.
//
// postStorageToLoader: posts simmetric:storage-set to the parent; fire-and-forget.
// Called only on done/error/unmount (D-05) — NEVER per-token (avoids postMessage
// flood on multi-hundred-token SSE responses).
// Exported for unit testing (T-65-SC: pure-helper approach — no
// @testing-library/preact). The D-05 throttle test calls postStorageToLoader
// directly to assert the done-path fires exactly one simmetric:storage-set for
// "messages" after two tokens (per-token would fire two).
function makeRequestId(): string {
  // Guarded: the node test env has no crypto.
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

// Module-level pending count for the legacy single-flight fallback: a
// no-requestId reply (stale cached loader) resolves only when exactly ONE
// storage-get request is pending in the whole iframe.
let pendingStorageGetCount = 0;

export function requestStorageFromLoader(widgetId: string, keys: string[], timeoutMs = 500, scope: ChatMemoryStorageScope = "local"): Promise<Record<string, string | null> | null> {
  return new Promise((resolve) => {
    const requestId = makeRequestId();
    pendingStorageGetCount += 1;
    const timer = setTimeout(() => {
      pendingStorageGetCount -= 1;
      window.removeEventListener("message", handler);
      resolve(null);
    }, timeoutMs);
    const handler = (event: MessageEvent) => {
      // D-06 (CR-01 fix): only accept storage-data from our parent (the loader).
      // Origin comparison is impossible under a sandboxed opaque-origin iframe
      // (window.location.origin === "null"), so validate the sender window
      // instead. See block comment above for the full rationale.
      if (event.source !== window.parent) return;
      const data = event.data as { type?: string; data?: Record<string, string | null>; requestId?: string } | null;
      if (!data || data.type !== "simmetric:storage-data") return;
      // 131-05 (G-131-18): correlation. A reply carrying a requestId resolves
      // ONLY the request with that id. A reply WITHOUT a requestId (legacy
      // cached loader) resolves only when exactly one request is pending —
      // single-flight is unambiguous; multi-pending legacy broadcasts cannot
      // be attributed and are ignored (timeout → null, never the wrong data).
      if (data.requestId !== undefined) {
        if (data.requestId !== requestId) return;
      } else if (pendingStorageGetCount !== 1) {
        return;
      }
      pendingStorageGetCount -= 1;
      clearTimeout(timer);
      window.removeEventListener("message", handler);
      resolve(data.data ?? null);
    };
    window.addEventListener("message", handler);
    window.parent.postMessage({ type: "simmetric:storage-get", widgetId, keys, requestId, scope }, "*");
  });
}

// Quick 261027-jsr: a null value is the DELETE form of the storage-set
// handshake — the loader removes the key from BOTH backing stores (localStorage
// and the sessionStorage fallback, so a fallback copy cannot resurrect it).
// Used to invalidate the persisted chat record when a session is created or
// rotated, and when a restored chat pair fails its token check.
export function postStorageToLoader(widgetId: string, key: string, value: string | null, scope: ChatMemoryStorageScope = "local"): void {
  // Quick 261116-prz (D-02): the optional scope selects the backing store on the
  // loader side. It is ADDITIVE — an old cached loader ignores it and takes the
  // legacy localStorage-first arm, so the widget degrades, never breaks.
  window.parent.postMessage({ type: "simmetric:storage-set", widgetId, key, value, scope }, "*");
}

// 260809-uxk (consent deadlock): single-key read/write wrappers over the
// loader handshake, used by ChatPanel for consent + lead-submitted state.
// The sandboxed iframe's own sessionStorage throws SecurityError on the
// opaque origin, so these values MUST persist on the parent page. The 1500ms
// default matches the mount-handshake bump (slow hosts get a fair chance
// before the fresh-session fallback). Exported for unit testing (T-65-SC:
// pure-helper approach — same window-mock idiom as the CR-01 tests).
export async function readStoredValue(widgetId: string, key: string, timeoutMs = 1500): Promise<string | null> {
  const data = await requestStorageFromLoader(widgetId, [key], timeoutMs);
  return data?.[key] ?? null;
}

export function writeStoredValue(widgetId: string, key: string, value: string): void {
  postStorageToLoader(widgetId, key, value);
}

// WID-01 D-09: pure dedup helpers for client `done` events. Exported so the
// dedup logic can be unit-tested in the node environment without rendering the
// Preact hook (the threat model T-65-SC forbids new test deps like
// @testing-library/preact; jest-environment-jsdom is in the workspace but the
// pure-helper approach gives the same coverage with zero new surface).
//
// Key = `${chatId}:${messageId}` when messageId is non-null; fallback
// `${chatId}:${Date.now()}` when null (path aborted, server sets messageId
// to null). The first `done` wins; duplicates are ignored silently. For null
// messageId, dedup only catches truly-simultaneous events (same ms) — best
// effort, since isStreaming(false) is idempotent anyway.
export function makeDoneKey(chatId: string | null | undefined, messageId: string | null | undefined): string {
  const cid = chatId ?? "unknown";
  return messageId ? `${cid}:${messageId}` : `${cid}:${Date.now()}`;
}

// 20261014-wid-chat-reuse: pure extractor for the `chat` SSE payload — the
// server resolves/creates the chat row at stream start and announces it via
// sendSSE("chat", { chatId }) (routes/chat.ts). Exported for unit testing
// (pure-helper idiom — same precedent as makeDoneKey/shouldProcessDone).
export function extractChatIdFromEventData(data: unknown): string | null {
  const chatId = (data as { chatId?: unknown } | null)?.chatId;
  return typeof chatId === "string" && chatId.length > 0 ? chatId : null;
}

export function shouldProcessDone(seenSet: Set<string>, chatId: string | null | undefined, messageId: string | null | undefined): boolean {
  const key = makeDoneKey(chatId, messageId);
  if (seenSet.has(key)) return false;
  seenSet.add(key);
  return true;
}

/**
 * Phase 222 (PRIVIND-01, D-10): attach the run's boolean privacy verdict to
 * BOTH messages of the turn (the last user row + the trailing assistant row).
 * Pure — exported for unit testing (the dedup-helper convention). The verdict
 * is boolean+count ONLY: the widget surface never carries the payload.
 */
export function attachPrivacyVerdict(messages: WidgetMessage[], verdict: { online: boolean; counted: number }): WidgetMessage[] {
  const next = [...messages];
  // Last user message (the turn's request) — first-writer-wins (per-message verdict).
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i]!.role === "user") {
      if (!next[i]!.privacy) {
        next[i] = { ...next[i]!, privacy: verdict };
      }
      break;
    }
  }
  // Trailing assistant message (the turn's answer).
  for (let j = next.length - 1; j >= 0; j--) {
    if (next[j]!.role === "assistant") {
      if (!next[j]!.privacy) {
        next[j] = { ...next[j]!, privacy: verdict };
      }
      break;
    }
  }
  return next;
}

// 260809-uxk Task 2 — pure helpers for SYNCHRONOUS messagesRef updates. The
// token/citations/sendMessage mutation sites update messagesRef.current
// inline via these helpers (never via a post-commit effect), so the done/
// error/unmount persistence always reads a complete snapshot — the old
// post-commit sync effect could lag the done event and persist a truncated
// assistant message. D-05 preserved: persistence still fires only on
// done/error/unmount, never per-token. Exported for unit testing (T-65-SC).
export function appendTokenToMessages(messages: WidgetMessage[], content: string): WidgetMessage[] {
  const updated = [...messages];
  const last = updated[updated.length - 1];
  if (last && last.role === "assistant") {
    updated[updated.length - 1] = { ...last, content };
  }
  return updated;
}

export function attachCitationsToMessages(messages: WidgetMessage[], citations: SourceCitation[]): WidgetMessage[] {
  const updated = [...messages];
  const last = updated[updated.length - 1];
  if (last && last.role === "assistant") {
    updated[updated.length - 1] = { ...last, citations };
  }
  return updated;
}

// 131-07 (G-131-19): the rag-degraded chrome message is translated CLIENT-side
// via t("chatErrors.ragDegraded") — the proxy no longer emits an English
// literal (the SSE status event carries only a machine-readable flag), and the
// client never displays a server-provided message verbatim. The client KNOWS
// the resolved visitor locale (initWidgetI18n(config.locale) in
// useWidgetConfig) — the proxy does not. When i18n is uninitialized, t()
// returns the key itself — the fallback shows the key, never a server English
// literal. Exported for unit testing (T-65-SC pure-helper idiom).
export function translateRagDegraded(): string {
  return t("chatErrors.ragDegraded");
}

// 131-07 (G-131-19): the stream POST body builder. The visitor locale from
// config.locale is threaded into the body so the proxy can forward it
// upstream (additive — omitted when absent, old clients keep parsing).
// Exported for unit testing (T-65-SC pure-helper idiom).
export function buildStreamBody(
  message: string,
  chatId: string | null | undefined,
  locale: string | undefined,
): Record<string, unknown> {
  // 20261014-wlx: il locale della CHAT REQUEST resta pinnato agli 8 built-in
  // (la barra enum — difesa prompt-injection T-131-15): una lingua CUSTOM del
  // widget (es. locale visitatore "xx" authorato nella tab Localizzazione)
  // governa solo i TEXTI di surface (risolti lato loader) e qui viene
  // OMESSO, così lo stream non fa mai 400 sull'enum; il chrome i18n per un
  // locale sconosciuto ricade sulla lingua di fallback del widget.
  const safeLocale =
    locale && (WIDGET_LOCALES as readonly string[]).includes(locale) ? locale : undefined;
  return {
    message,
    ...(chatId ? { chatId } : {}),
    ...(safeLocale ? { locale: safeLocale } : {}),
  };
}

// 151-02 (G-151-1b): daily MESSAGE limit detection for a 429 response. The
// per-widget daily limiter's body carries retryAfter: "86400" (24h window);
// the session-counter path carries dailyRemaining: 0; a `daily: true` flag is
// accepted as an explicit marker. A daily block is a HARD per-visitor cap —
// the client disables the input and never auto-clears. Exported for unit
// testing (T-65-SC pure-helper idiom — the hook is not renderable in node).
export function isDailyRateLimit(body: Record<string, unknown>, rl: RateLimitInfo): boolean {
  const retryAfter = body.retryAfter !== undefined ? Number(body.retryAfter) : NaN;
  return (
    body.daily === true ||
    (Number.isFinite(retryAfter) && retryAfter >= 86400) ||
    rl.dailyRemaining === 0
  );
}

// 261020-jaf: typed 401 sentinel name. A restored visitor session (24h TTL,
// internalWidget.ts) dead on return must not brick the chat with a permanent
// 401 — sendMessage rotates the session ONCE when an onopen 401 carries this
// name and retries the send into the same placeholder pair. Exported for the
// seam pins (chatPanel.seam.test.ts reads the hook source; the node test env
// cannot render the hook).
const SESSION_EXPIRED_ERROR_NAME = "WidgetSessionExpired";

// 261020-jaf: create a fresh visitor session — the SINGLE create path, used
// by the mount effect (no cached token) AND the 401 rotation in sendMessage.
// Persists the token to the loader handshake at BOTH call sites so a reload
// reuses whichever session is live. Returns the token, or null on failure —
// the callers own their error paths (mount: fail silently, the first send
// retries; rotation: surface the session-expired error).
async function createVisitorSession(
  widgetId: string,
  scope: ChatMemoryStorageScope,
  embedOrigin?: string | null,
): Promise<string | null> {
  try {
    const response = await fetch(`${API_BASE}/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Quick 261117-fqz: echo the server-injected embedder origin so the
        // service can forward it (X-Widget-Origin) to the internal API.
        ...(embedOrigin ? { "X-Widget-Origin": embedOrigin } : {}),
      },
      body: JSON.stringify({ widgetId }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data.sessionToken) return null;
    postStorageToLoader(widgetId, "session", JSON.stringify({ token: data.sessionToken }), scope);
    // 261027-jsr (D-04): the invalidation lives here because this is the SINGLE
    // create path — the mount fallback and the 401 rotation both come through
    // it, so neither call site has to remember. A fresh or rotated session must
    // not inherit the previous session's chatId: a stale id would attach the
    // next message to another conversation row. The in-flight conversation is
    // NOT cleared in state — the retry re-arms the pair on its `chat` event.
    postStorageToLoader(widgetId, "chat", null, scope);
    return data.sessionToken as string;
  } catch {
    return null;
  }
}

// Quick 261116-prz (D-01): the SINGLE conversation persistence point. Every
// messages write also stamps the sliding-window timestamp in the same breath,
// so the window always counts from the LAST persisted message. Still fired only
// at the three documented moments (done/error/unmount), NEVER per-token (D-05).
function persistMessages(widgetId: string, messages: WidgetMessage[], scope: ChatMemoryStorageScope): void {
  postStorageToLoader(widgetId, "messages", JSON.stringify(messages), scope);
  postStorageToLoader(widgetId, "messagesAt", String(Date.now()), scope);
}

export function useWidgetChat(
  widgetId: string,
  locale?: string,
  chatMemory?: { mode: ChatMemoryMode; value: number | null },
  // Quick 261117-fqz: the server-injected embedder origin, echoed on session
  // creation and the chat stream POST (never rendered).
  embedOrigin?: string | null,
): UseWidgetChatReturn {
  const [messages, setMessages] = useState<WidgetMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [rateLimit, setRateLimit] = useState<RateLimitInfo | null>(null);
  // 151-02 (G-151-1b): daily MESSAGE limit reached — a hard per-visitor cap.
  // Once set, the ChatPanel disables the input entirely; NO auto-clear (the
  // budget resets only when the server's 24h window rolls over).
  const [sessionLimitReached, setSessionLimitReached] = useState(false);
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamingContentRef = useRef("");
  const currentCitationsRef = useRef<SourceCitation[]>([]);
  const sessionTokenRef = useRef<string | null>(null);
  // 151-02 (G-151-1b): ref mirror of sessionLimitReached so the sendMessage
  // guard reads the latest value inside the useCallback closure (same idiom
  // as sessionTokenRef/messagesRef).
  const sessionLimitReachedRef = useRef(false);
  const messagesRef = useRef<WidgetMessage[]>([]); // mirror — updated SYNCHRONOUSLY at every mutation site (260809-uxk T2)
  // WID-01 D-09: per-conversation seen-set of processed `done` event keys.
  // First done wins; duplicates are ignored silently.
  const doneSeenRef = useRef<Set<string>>(new Set());

  // Quick 261116-prz: the effective window, derived once per render with days/1
  // as the fallback. The config is memoized for the mount lifetime
  // (useWidgetConfig), so these primitives are stable.
  const memoryMode: ChatMemoryMode = chatMemory?.mode ?? "days";
  const memoryValue = chatMemory ? chatMemory.value : 1;
  // D-02: "Fine sessione" moves the conversation to the parent page's
  // sessionStorage; every other mode keeps today's durable localStorage.
  const storageScope = chatMemoryStorageScope(memoryMode);

  // 260809-uxk T2: the post-commit sync effect (messagesRef.current = messages
  // on [messages]) is REMOVED — it could lag the done event (done processed
  // before the effect ran for the last token batch), persisting a truncated
  // assistant message. Every mutation site (sendMessage, token, citations,
  // restore) now updates messagesRef.current synchronously.

  // WID-01 D-09: reset the done seen-set when the conversation changes so a new
  // chat starts with a fresh dedup window (avoids stale-key collisions and
  // bounds memory growth to per-conversation).
  useEffect(() => {
    doneSeenRef.current = new Set();
  }, [chatId]);

  // WID-03 D-05/D-06: handshake-gated session create (Pitfall 5 — await BEFORE
  // POST /api/sessions). On mount, ask the loader for any cached token +
  // messages. If a valid cached token is present, reuse it (and the cached
  // message history) and do NOT create a new session (no blow-through). If no
  // cache, POST /api/sessions and persist the new token to the loader.
  useEffect(() => {
    if (!widgetId) return;

    let cancelled = false;
    (async () => {
      const cached = await requestStorageFromLoader(widgetId, ["session", "messages", "chat", "messagesAt"], 1500, storageScope);
      if (cancelled) return;

      if (cached?.session) {
        try {
          const parsed = JSON.parse(cached.session) as { token?: string };
          if (parsed?.token) {
            setSessionToken(parsed.token);
            sessionTokenRef.current = parsed.token;
            // Quick 261116-prz (D-01): the sliding window is measured from the
            // last persist. A missing timestamp means the conversation predates
            // this feature — it is NOT expired (the upgrade must never destroy
            // an ongoing conversation), and its window starts at the next
            // persist. NaN/absent stays null.
            const rawMessagesAt = cached.messagesAt;
            const parsedMessagesAt = rawMessagesAt != null && rawMessagesAt !== "" ? Number(rawMessagesAt) : NaN;
            const savedAt = Number.isFinite(parsedMessagesAt) ? parsedMessagesAt : null;
            const expired =
              cached.messages != null &&
              isChatMemoryExpired({ mode: memoryMode, value: memoryValue, savedAt });
            if (expired) {
              // The window elapsed: drop the conversation from BOTH backing
              // stores and keep the session token (it is not conversation
              // content, so the visitor does not blow through the daily
              // session budget on every expiry). Clearing "chat" too means the
              // next send creates a NEW server chat — no server row is deleted
              // (D-03); this is a client-side reset only.
              postStorageToLoader(widgetId, "messages", null, storageScope);
              postStorageToLoader(widgetId, "chat", null, storageScope);
              postStorageToLoader(widgetId, "messagesAt", null, storageScope);
              return;
            }
            if (cached?.messages) {
              try {
                const parsedMessages = JSON.parse(cached.messages) as WidgetMessage[];
                if (Array.isArray(parsedMessages)) {
                  setMessages(parsedMessages);
                  messagesRef.current = parsedMessages;
                }
              } catch {
                // corrupted messages payload — start fresh
              }
            }
            if (cached?.chat) {
              try {
                const parsedChat = JSON.parse(cached.chat) as { token?: string; chatId?: string };
                // 20261014-wid-chat-reuse: re-arm ONLY a chat that belongs to
                // the SAME live session — a rotated/expired session starts a
                // brand-new chat (fresh dashboard row per visitor day).
                // 261027-jsr (D-02/D-03): the pair is stored beside the session
                // JWT and the transcript, which 261020-jaf made durable by
                // design; a chat UUID is strictly less sensitive than either.
                // The token equality is the privacy guard: on a shared/kiosk
                // browser a chatId recorded by a previous session must never
                // resume someone else's conversation. A pair whose token cannot
                // be proven to belong to the restored session is dropped AND
                // deleted, so it cannot be retried on the next reload.
                if (parsedChat?.chatId && parsedChat.token === parsed.token) {
                  setChatId(parsedChat.chatId);
                } else {
                  postStorageToLoader(widgetId, "chat", null, storageScope);
                }
              } catch {
                // corrupted chat payload — the next `chat` event re-arms it
              }
            }
            return; // reused cache — no POST /api/sessions
          }
        } catch {
          // corrupted session payload — fall through to create
        }
      }

      try {
        // 261020-jaf: shared create path (persist to the loader happens inside).
        const token = await createVisitorSession(widgetId, storageScope, embedOrigin);
        if (!cancelled && token) {
          setSessionToken(token);
          sessionTokenRef.current = token;
        }
      } catch {
        // Session creation failure handled on first message send
      }
    })();

    return () => { cancelled = true; };
  }, [widgetId, embedOrigin]);

  // WID-03 D-05: cleanup-only unmount effect. The body is empty — persistence
  // happens ONLY in the cleanup return, which runs on unmount or widgetId
  // change. Deps are [widgetId] (NOT [widgetId, messages]) so the cleanup does
  // NOT fire on every token (D-05: per-token postMessage flooding is explicitly
  // forbidden — "per-token NON è un'opzione"). The cleanup reads from
  // messagesRef (the latest committed snapshot) so the final conversation is
  // persisted even though the closure doesn't capture every intermediate state.
  // [Rule 1 - Bug] Plan action specified [widgetId, messages] deps which would
  // fire the cleanup on every messages change (per-token); switched to
  // [widgetId] deps to honor D-05.
  useEffect(() => {
    return () => {
      if (widgetId && messagesRef.current.length > 0) {
        persistMessages(widgetId, messagesRef.current, storageScope);
      }
    };
  }, [widgetId]);

  const abortStream = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsStreaming(false);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const sendMessage = useCallback(async (message: string) => {
    if (!widgetId || !message.trim()) return;
    // 151-02 (G-151-1b): hard daily cap — refuse to send at all once the
    // daily message limit is reached (defense-in-depth: the InputBar is
    // disabled, but welcome-screen chips route through this same path).
    if (sessionLimitReachedRef.current) return;

    // Abort any existing stream
    if (abortRef.current) {
      abortRef.current.abort();
    }

    const userMessage: WidgetMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: message.trim(),
    };

    const assistantMessage: WidgetMessage = {
      id: `assistant-${Date.now()}`,
      role: "assistant",
      content: "",
      citations: [],
    };

    const updated = [...messagesRef.current, userMessage, assistantMessage];
    messagesRef.current = updated;
    setMessages(updated);
    setIsStreaming(true);
    setError(null);
    setRateLimit(null);
    streamingContentRef.current = "";
    currentCitationsRef.current = [];

    const controller = new AbortController();
    abortRef.current = controller;

    // 261020-jaf: at most TWO attempts. Attempt 0 uses the current session;
    // a 401 sentinel (dead restored token after the 24h TTL) rotates the
    // visitor session ONCE and retries into the SAME placeholder pair — the
    // headers re-read sessionTokenRef at call time. Any second failure (or a
    // failed rotation) surfaces as before. Legacy paths (429/502/abort/
    // stream errors) behave byte-identically on attempt 0.
    const runStream = async (freshChat = false): Promise<void> => {
      const token = sessionTokenRef.current;
      await fetchEventSource(`${API_BASE}/chat/${widgetId}/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-Session-Token": token } : {}),
          // Quick 261117-fqz: the same embedder origin the session carried.
          ...(embedOrigin ? { "X-Widget-Origin": embedOrigin } : {}),
        },
        // Audit fix: after a session rotation the captured chatId belongs to
        // the OLD session — the retry must start a fresh chat instead of
        // reusing it (the server rejects the cross-session id).
        body: JSON.stringify(buildStreamBody(message.trim(), freshChat ? null : chatId, locale)),
        signal: controller.signal,
        openWhenHidden: true,

        onopen: async (response) => {
          if (response.status === 401) {
            // 261020-jaf: typed sentinel — sendMessage's attempt loop rotates
            // the visitor session ONCE on this name (the restored token died
            // on the 24h TTL) and retries; a second 401 surfaces as-is.
            const expired = new Error(t("chatErrors.sessionExpired"));
            expired.name = SESSION_EXPIRED_ERROR_NAME;
            throw expired;
          }
          if (response.status === 429) {
            const body = await response.json().catch(() => ({}));
            const rl: RateLimitInfo = {};
            if (body.retryAfter) rl.retryAfter = body.retryAfter;
            if (body.hourlyRemaining !== undefined) rl.hourlyRemaining = body.hourlyRemaining;
            if (body.dailyRemaining !== undefined) rl.dailyRemaining = body.dailyRemaining;
            setRateLimit(rl);
            // 151-02 (G-151-1b): distinguish the DAILY case — the per-widget
            // daily message limiter's 429 body carries retryAfter: "86400"
            // (and the session-counter path carries a dailyRemaining of 0).
            // A daily block is a hard per-visitor cap: set sessionLimitReached
            // so the UI disables the input, and never auto-clear.
            if (isDailyRateLimit(body as Record<string, unknown>, rl)) {
              setSessionLimitReached(true);
              sessionLimitReachedRef.current = true;
            }
            throw new Error(t("chatErrors.rateLimit"));
          }
          if (response.status === 502) {
            throw new Error(t("chatErrors.serviceUnavailable"));
          }
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.error || `HTTP ${response.status}`);
          }
        },

        onmessage: (event) => {
          switch (event.event) {
            case "token": {
              try {
                const data = JSON.parse(event.data);
                streamingContentRef.current += data.token || data;
              } catch {
                streamingContentRef.current += event.data;
              }
              // 260809-uxk T2: SYNCHRONOUS ref update — messagesRef mirrors
              // committed state (base is equivalent to the old
              // functional-setMessages-with-prev), so the done handler reads
              // a complete snapshot including this token batch.
              const updated = appendTokenToMessages(messagesRef.current, streamingContentRef.current);
              messagesRef.current = updated;
              setMessages(updated);
              break;
            }
            case "chat": {
              // 20261014-wid-chat-reuse (THE FIX): the server resolves or creates
              // the chat row at stream start and announces it via sendSSE("chat",
              // {chatId}). Storing that id makes every subsequent message of the
              // same conversation pass it back (buildStreamBody) so the server
              // REUSES the chat row instead of creating one per question. The
              // old code checked data.chatId on `status` events (which never
              // carry it) and had NO chat-case — hence "one chat per question"
              // in the dashboard. Persisted alongside the session so a reload
              // within the SAME session re-arms the same chat.
              try {
                const chatIdFromEvent = extractChatIdFromEventData(JSON.parse(event.data));
                if (chatIdFromEvent) {
                  setChatId(chatIdFromEvent);
                  postStorageToLoader(widgetId, "chat", JSON.stringify({ token: sessionTokenRef.current, chatId: chatIdFromEvent }), storageScope);
                }
              } catch {
                // malformed payload — chat reuse disabled for this stream
              }
              break;
            }
            case "status": {
              try {
                const data = JSON.parse(event.data);
                // WID-02 D-03: surface RAG degradation via existing ErrorBar
                // (auto-hide 5s, dismissible) — no new Preact component.
                // 131-07 (G-131-19): the server message is DROPPED — the
                // client owns the translation via t("chatErrors.ragDegraded")
                // (the proxy emits only a machine-readable flag now).
                if (data.status === "rag-degraded") {
                  setError(translateRagDegraded());
                }
              } catch {
                // Ignore parse errors
              }
              break;
            }
            case "citations": {
              try {
                const data = JSON.parse(event.data);
                currentCitationsRef.current = data.sources || data || [];
                // 260809-uxk T2: synchronous ref update (see token case).
                const updated = attachCitationsToMessages(messagesRef.current, currentCitationsRef.current);
                messagesRef.current = updated;
                setMessages(updated);
              } catch {
                // Ignore parse errors
              }
              break;
            }
            case "done": {
              // WID-01 D-09: dedup duplicate done events. Key = chatId:messageId
              // (fallback chatId:Date.now() for null messageId). First done wins.
              try {
                const data = JSON.parse(event.data);
                const cid = (data.chatId as string | undefined) ?? chatId ?? "unknown";
                const mid = data.messageId as string | null | undefined;
                if (!shouldProcessDone(doneSeenRef.current, cid, mid)) {
                  break;
                }
              } catch {
                // No/invalid payload — process once with timestamp fallback.
                // Use a synthetic key so a follow-up parsed done with the same
                // chatId+timestamp would still be deduped if it arrives in
                // the same ms; otherwise this is best-effort (isStreaming(false)
                // is idempotent).
                if (!shouldProcessDone(doneSeenRef.current, chatId ?? "unknown", undefined)) {
                  break;
                }
              }
              // WID-03 D-05: persist messages to loader on done (NOT per-token).
              // messagesRef.current holds the latest committed state (tokens
              // updated it via setMessages in the "token" case above).
              // Phase 222 (D-10): FIRST attach the boolean privacy verdict to
              // the turn's messages (both roles), THEN persist — the loader
              // snapshot carries the verdict; never the payload (P5).
              try {
                const doneData = JSON.parse(event.data);
                if (
                  doneData &&
                  typeof doneData === "object" &&
                  doneData.privacy &&
                  typeof (doneData.privacy as { online?: unknown }).online === "boolean" &&
                  typeof (doneData.privacy as { counted?: unknown }).counted === "number"
                ) {
                  const verdict = doneData.privacy as { online: boolean; counted: number };
                  const withPrivacy = attachPrivacyVerdict(messagesRef.current, verdict);
                  messagesRef.current = withPrivacy;
                  setMessages(withPrivacy);
                }
              } catch {
                // Malformed done payload — verdict stays absent (never invented).
              }
              if (widgetId && messagesRef.current.length > 0) {
                persistMessages(widgetId, messagesRef.current, storageScope);
              }
              setIsStreaming(false);
              break;
            }
            case "error": {
              // WID-03 D-05: persist the current conversation snapshot before
              // surfacing the error so the visitor's in-flight exchange isn't
              // lost on a transient failure.
              if (widgetId && messagesRef.current.length > 0) {
                persistMessages(widgetId, messagesRef.current, storageScope);
              }
              try {
                const data = JSON.parse(event.data);
                setError(data.error || t("chatErrors.streamingFailed"));
              } catch {
                setError(t("chatErrors.streamingFailed"));
              }
              setIsStreaming(false);
              break;
            }
            default:
              break;
          }
        },

        onclose: () => {
          setIsStreaming(false);
        },

        onerror: (err) => {
          // 261020-jaf: the 401 sentinel must NOT surface through the generic
          // arm (no error flash / no streaming reset) — the rotation loop in
          // the outer .catch owns it and re-streams; only the throw matters
          // (the rejection carries the name). Legacy errors surface as before.
          if (err instanceof Error && err.name === SESSION_EXPIRED_ERROR_NAME) throw err;
          setError(err instanceof Error ? err.message : t("chatErrors.connectionLost"));
          setIsStreaming(false);
          throw err;
        },
      }).catch((err: unknown) => {
        // 261020-jaf: the rotation loop — a typed 401 on attempt 0 rotates the
        // session (fresh token + loader persist, the shared create path used
        // by the mount effect) and re-runs runStream into the SAME placeholder
        // pair. Everything else rethrows to the outer catch (surface as
        // today). The attempt-0 OUTER controller is untouched by a 401 (only
        // the library's internal fetch controller died via dispose) — the
        // retry reuses it, no re-arm needed.
        const errorObj = err as { name?: string; message?: string };
        if (errorObj.name === SESSION_EXPIRED_ERROR_NAME) {
          setIsStreaming(true); // still this send's work — the retry re-streams
          return rotateAndRetry();
        }
        throw err;
      });
    };

    const rotateAndRetry = async (): Promise<void> => {
      const freshToken = await createVisitorSession(widgetId, storageScope, embedOrigin);
      if (!freshToken) {
        setError(t("chatErrors.sessionExpired"));
        setIsStreaming(false);
        return;
      }
      setSessionToken(freshToken);
      sessionTokenRef.current = freshToken;
      // Audit fix: drop the old session's chatId from state too (the loader
      // slot was already cleared by createVisitorSession) so the retried
      // stream starts a fresh chat and the next render cannot reuse it.
      setChatId(null);
      streamingContentRef.current = "";
      currentCitationsRef.current = [];
      try {
        await runStream(true);
      } catch (err: unknown) {
        const errorObj = err as { name?: string; message?: string };
        if (errorObj.name !== "AbortError") {
          setError(errorObj.message || t("chatErrors.sendFailed"));
        }
        setIsStreaming(false);
      }
    };

    try {
      await runStream();
    } catch (err: unknown) {
      const errorObj = err as { name?: string; message?: string };
      if (errorObj.name !== "AbortError") {
        setError(errorObj.message || t("chatErrors.sendFailed"));
      }
      setIsStreaming(false);
    } finally {
      abortRef.current = null;
    }
  }, [widgetId, chatId, locale, storageScope, embedOrigin]);

  return {
    messages,
    isStreaming,
    error,
    chatId,
    rateLimit,
    sessionLimitReached,
    sessionToken,
    sendMessage,
    abortStream,
    clearError,
  };
}
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Quick 261116-prz — the restore/persist seam for the configurable chat-memory
 * window.
 *
 * The widget test env is node-only (jest.config.js: testEnvironment "node", no
 * jsdom; T-65-SC forbids new test deps), so the Preact hook cannot render.
 * Following chatPanel.seam.test.ts, this reads the sources and pins the
 * structural contract:
 *
 * - the mount restore requests `messagesAt` alongside the conversation keys;
 * - `isChatMemoryExpired` is consulted BEFORE the transcript is adopted;
 * - the expired arm clears messages/chat/messagesAt (both backing stores) and
 *   never adopts the transcript — the next send starts a NEW server chat;
 * - every `messages` persistence is paired with a `messagesAt` write, and
 *   App.tsx hands the resolved pair to the hook.
 */

import * as fs from "fs";
import * as path from "path";

const codeOnly = (src: string): string =>
  src
    .split("\n")
    .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

describe("chat-memory restore/persist seam (261116-prz)", () => {
  const hookSource = codeOnly(
    fs.readFileSync(path.resolve(__dirname, "../widget/hooks/useWidgetChat.ts"), "utf-8"),
  );
  const appSource = codeOnly(
    fs.readFileSync(path.resolve(__dirname, "../widget/App.tsx"), "utf-8"),
  );

  it("the mount restore requests messagesAt with the other conversation keys", () => {
    const restore = hookSource.match(
      /requestStorageFromLoader\(\s*widgetId\s*,\s*\[([^\]]*"session"[^\]]*)\]/,
    );
    expect(restore).not.toBeNull();
    const keys = restore?.[1] ?? "";
    expect(keys).toContain('"session"');
    expect(keys).toContain('"messages"');
    expect(keys).toContain('"chat"');
    expect(keys).toContain('"messagesAt"');
  });

  it("consults isChatMemoryExpired BEFORE adopting the transcript", () => {
    const expiry = hookSource.indexOf("isChatMemoryExpired(");
    const adopt = hookSource.indexOf("setMessages(parsedMessages)");
    expect(expiry).toBeGreaterThanOrEqual(0);
    expect(adopt).toBeGreaterThan(expiry);
  });

  it("the expired arm clears messages/chat/messagesAt and never adopts the transcript", () => {
    const start = hookSource.indexOf("if (expired)");
    expect(start).toBeGreaterThanOrEqual(0);
    const messagesClear = hookSource.indexOf('postStorageToLoader(widgetId, "messages", null, storageScope)', start);
    const chatClear = hookSource.indexOf('postStorageToLoader(widgetId, "chat", null, storageScope)', start);
    const atClear = hookSource.indexOf('postStorageToLoader(widgetId, "messagesAt", null, storageScope)', start);
    expect(messagesClear).toBeGreaterThan(start);
    expect(chatClear).toBeGreaterThan(messagesClear);
    expect(atClear).toBeGreaterThan(chatClear);

    const arm = hookSource.slice(start, atClear + 60);
    expect(arm).not.toContain("setMessages(");
    expect(arm).not.toContain("setChatId(");
  });

  it("pairs every messages persistence with a messagesAt write and App passes the resolved pair", () => {
    const persistStart = hookSource.indexOf("function persistMessages(");
    expect(persistStart).toBeGreaterThanOrEqual(0);
    const atWrite = hookSource.indexOf('postStorageToLoader(widgetId, "messagesAt"', persistStart);
    const persistBody = hookSource.slice(persistStart, atWrite + 80);
    expect(persistBody).toContain('postStorageToLoader(widgetId, "messages"');
    expect(persistBody).toContain("String(Date.now())");

    // The three documented persistence points all route through the helper.
    const calls = hookSource.match(/persistMessages\(widgetId, messagesRef\.current/g);
    expect(calls).not.toBeNull();
    expect(calls).toHaveLength(3);

    expect(appSource).toMatch(
      /useWidgetChat\(\s*config\.widgetId,\s*config\.locale,\s*\{ mode: config\.chatMemoryMode, value: config\.chatMemoryValue \},\s*config\.embedOrigin,\s*\)/,
    );
  });

  it("derives the storage scope from the mode and applies it to restore, every conversation write and the visitor session (D-02)", () => {
    // The scope is the mode's single mapping, derived once.
    expect(hookSource).toContain("chatMemoryStorageScope(memoryMode)");
    expect(hookSource).toMatch(/const storageScope = chatMemoryStorageScope\(memoryMode\)/);

    // Restore asks the loader for the scoped backing store.
    expect(hookSource).toMatch(
      /requestStorageFromLoader\(widgetId, \["session", "messages", "chat", "messagesAt"\], 1500, storageScope\)/,
    );

    // The shared persist helper threads the scope into BOTH writes.
    const persistStart = hookSource.indexOf("function persistMessages(");
    const persistEnd = hookSource.indexOf("}", hookSource.indexOf('postStorageToLoader(widgetId, "messagesAt"', persistStart));
    const persistBody = hookSource.slice(persistStart, persistEnd);
    expect(persistBody).toContain("scope: ChatMemoryStorageScope");
    expect(persistBody).toMatch(/postStorageToLoader\(widgetId, "messages", JSON\.stringify\(messages\), scope\)/);
    expect(persistBody).toMatch(/postStorageToLoader\(widgetId, "messagesAt", String\(Date\.now\(\)\), scope\)/);

    // The visitor-session write is scoped too, from both call sites (mount and
    // 401 rotation), so switching to session mode cannot leave durable bytes.
    const createStart = hookSource.indexOf("async function createVisitorSession(");
    const createEnd = hookSource.indexOf("function persistMessages(", createStart);
    const createBody = hookSource.slice(createStart, createEnd);
    expect(createBody).toContain("scope: ChatMemoryStorageScope");
    expect(createBody).toMatch(/postStorageToLoader\(widgetId, "session", JSON\.stringify\(\{ token: data\.sessionToken \}\), scope\)/);
    expect(createBody).toMatch(/postStorageToLoader\(widgetId, "chat", null, scope\)/);
    const sessionCalls = hookSource.match(/createVisitorSession\(widgetId, storageScope, embedOrigin\)/g);
    expect(sessionCalls).toHaveLength(2);

    // The `chat` SSE write is scoped, and sendMessage re-arms on a scope change.
    expect(hookSource).toMatch(
      /postStorageToLoader\(widgetId, "chat", JSON\.stringify\(\{ token: sessionTokenRef\.current, chatId: chatIdFromEvent \}\), storageScope\)/,
    );
    expect(hookSource).toMatch(/\}, \[widgetId, chatId, locale, storageScope, embedOrigin\]\);/);
  });
});

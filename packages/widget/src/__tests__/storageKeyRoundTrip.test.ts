// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

/**
 * Quick 261027-jsr — the storage-key round-trip seam.
 *
 * THE DEFECT THIS PINS: the iframe already wrote `{ token, chatId }` under the
 * logical key `"chat"` (the `chat` SSE handler in useWidgetChat.ts) and already
 * validated the pair on restore, but the loader's `storageKey()` map listed only
 * five keys. An unlisted logical key resolves to null and is skipped by BOTH the
 * storage-get loop and the storage-set branch — so the chat write never reached
 * the parent page and the restore read never saw it. A reload silently abandoned
 * the server-assigned conversation row.
 *
 * A hand-typed list of keys in this test would repeat the same mistake for the
 * NEXT key, so the inventory is DISCOVERED from the iframe sources themselves
 * (`postStorageToLoader`, `requestStorageFromLoader([...])`, `readStoredValue`,
 * `writeStoredValue`) and every discovered key must round-trip through the
 * loader's real `storageKey()`, extracted from the served script text. The
 * discovered set must EQUAL the expected seven — an extractor that matches nothing
 * fails here instead of passing vacuously (T-jsr-04).
 *
 * Node-only test env (packages/widget/jest.config.js: testEnvironment "node",
 * no jsdom; T-65-SC forbids new test deps) — the source-regex idiom from
 * widgetPrivacyContract.test.ts / chatPanel.seam.test.ts.
 */

jest.mock("../services/widgetApi", () => ({
  createSession: jest.fn(),
  getWidgetConfig: jest.fn(),
  validateSession: jest.fn(),
  incrementSessionCounters: jest.fn(),
}));

import * as fs from "fs";
import * as path from "path";
import request from "supertest";
import { createApp } from "../index";

const app = createApp();

const hookPath = path.resolve(__dirname, "../widget/hooks/useWidgetChat.ts");
const panelPath = path.resolve(__dirname, "../widget/components/ChatPanel.tsx");

/** Strip comment-only lines and single-line block comments — a docblock
 *  example must never satisfy a structural pin. */
const codeOnly = (src: string): string =>
  src
    .split("\n")
    .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const hookSource = codeOnly(fs.readFileSync(hookPath, "utf-8"));
const panelSource = codeOnly(fs.readFileSync(panelPath, "utf-8"));

/** The seven logical keys the iframe uses, per the discovery below.
 *  Quick 261116-prz adds messagesAt — the sliding-window timestamp written
 *  beside messages. */
const EXPECTED_LOGICAL_KEYS = [
  "session",
  "messages",
  "chat",
  "messagesAt",
  "consent",
  "leadSubmitted",
  "contactBannerDismissed",
];

/** Expected slug for each logical key — the namespaced key the loader writes. */
const EXPECTED_SLUGS: Record<string, string> = {
  session: "session",
  messages: "messages",
  chat: "chat",
  messagesAt: "messages-at",
  consent: "consent",
  leadSubmitted: "lead-submitted",
  contactBannerDismissed: "contact-banner-dismissed",
};

function collectMatches(src: string, re: RegExp): string[] {
  const out: string[] = [];
  for (const match of src.matchAll(re)) {
    out.push(match[1]);
  }
  return out;
}

/** Discover every logical key the iframe sends through the handshake. */
function discoverLogicalKeys(hook: string, panel: string): Set<string> {
  const keys = new Set<string>();

  // postStorageToLoader(<widgetId>, "<key>", ...) — useWidgetChat.ts
  for (const k of collectMatches(
    hook,
    /postStorageToLoader\(\s*[A-Za-z0-9_.]+\s*,\s*"([A-Za-z0-9_-]+)"/g,
  )) {
    keys.add(k);
  }

  // requestStorageFromLoader(<widgetId>, [ "<key>", ... ], ...) — useWidgetChat.ts
  // The array may also carry variables (the readStoredValue wrapper passes
  // [key]); only string literals are logical keys.
  for (const arrayBody of collectMatches(
    hook,
    /requestStorageFromLoader\(\s*[A-Za-z0-9_.]+\s*,\s*\[([^\]]*)\]/g,
  )) {
    for (const k of collectMatches(arrayBody, /"([A-Za-z0-9_-]+)"/g)) {
      keys.add(k);
    }
  }

  // readStoredValue(<widgetId>, "<key>") / writeStoredValue(<widgetId>, "<key>", ...)
  // — ChatPanel.tsx (and any other iframe caller).
  for (const src of [hook, panel]) {
    for (const k of collectMatches(
      src,
      /readStoredValue\(\s*[A-Za-z0-9_.]+\s*,\s*"([A-Za-z0-9_-]+)"/g,
    )) {
      keys.add(k);
    }
    for (const k of collectMatches(
      src,
      /writeStoredValue\(\s*[A-Za-z0-9_.]+\s*,\s*"([A-Za-z0-9_-]+)"/g,
    )) {
      keys.add(k);
    }
  }

  return keys;
}

/** Locate a `function <name>(` block by brace counting. The bodies of the key
 *  helpers and storageKey contain no braces inside string literals. */
function functionRange(text: string, name: string): { start: number; end: number } {
  const start = text.indexOf("function " + name + "(");
  if (start === -1) throw new Error(`function ${name} not found in the served loader`);
  const openBrace = text.indexOf("{", text.indexOf(")", start));
  let depth = 0;
  for (let i = openBrace; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return { start, end: i };
    }
  }
  throw new Error(`unterminated function ${name} in the served loader`);
}

describe("storage-key round-trip (261027-jsr)", () => {
  let served: string;
  let storageKey: (widgetId: string, k: string) => string | null;

  beforeAll(async () => {
    const res = await request(app).get("/widget/probe.js");
    expect(res.status).toBe(200);
    served = res.text as string;
    // The helpers and the map live in ONE contiguous stretch: from the first
    // key helper through the end of storageKey.
    const start = served.indexOf("function sessionKey(");
    const end = functionRange(served, "storageKey").end;
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const slice = served.slice(start, end + 1);
    // Same evaluated-text idiom as the SyntaxError guard in loader.test.ts.
    storageKey = new Function(slice + "; return storageKey;")() as typeof storageKey;
  });

  it("discovers exactly the seven logical keys the iframe uses", () => {
    const discovered = discoverLogicalKeys(hookSource, panelSource);
    expect([...discovered].sort()).toEqual([...EXPECTED_LOGICAL_KEYS].sort());
  });

  it("round-trips EVERY discovered key through the served storageKey() — never null", () => {
    const discovered = [...discoverLogicalKeys(hookSource, panelSource)];
    expect(discovered.length).toBeGreaterThan(0); // anti-vacuity
    for (const key of discovered) {
      expect(storageKey("widget-1", key)).toBe(`sc-widget-widget-1-${EXPECTED_SLUGS[key]}`);
    }
  });

  it("keeps the unknown-key contract: an unlisted logical key maps to null (the documented skip)", () => {
    expect(storageKey("widget-1", "notAKey")).toBeNull();
  });
});

describe("storage-set delete form (261027-jsr)", () => {
  let served: string;

  beforeAll(async () => {
    const res = await request(app).get("/widget/probe.js");
    expect(res.status).toBe(200);
    served = res.text as string;
  });

  it("removePersisted clears BOTH backing stores — a sessionStorage fallback copy must not resurrect a cleared key", () => {
    expect(served).toContain("function removePersisted(fullKey)");
    const range = functionRange(served, "removePersisted");
    const body = served.slice(range.start, range.end + 1);
    expect(body).toContain("localStorage.removeItem(fullKey)");
    expect(body).toContain("sessionStorage.removeItem(fullKey)");
  });

  it("the set branch treats a null value as a delete, before it would write", () => {
    const setBranchStart = served.indexOf("msg.type === 'simmetric:storage-set'");
    expect(setBranchStart).toBeGreaterThanOrEqual(0);
    // The null arm lives INSIDE the WR-01-guarded listener (T-jsr-02).
    const guardIndex = served.indexOf("event.source !== iframeEl.contentWindow");
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(setBranchStart).toBeGreaterThan(guardIndex);

    const branchEnd = served.indexOf("})();", setBranchStart);
    expect(branchEnd).toBeGreaterThan(setBranchStart);
    const branch = served.slice(setBranchStart, branchEnd);

    const nullArm = branch.indexOf("msg.value === null");
    const removeCall = branch.indexOf("removePersisted(fullKey)");
    const writeCall = branch.indexOf("writePersistedScoped(fullKey, msg.value, scope)");
    expect(nullArm).toBeGreaterThanOrEqual(0);
    expect(removeCall).toBeGreaterThan(nullArm);
    expect(writeCall).toBeGreaterThan(removeCall);
  });
});

/**
 * Iframe-side pins for the same quick task (source-regex seam idiom, same as
 * chatPanel.seam.test.ts — the node env cannot render the Preact hook). These
 * three must fail on the pre-fix hook: no chat invalidation on session create,
 * no purge of a mismatched pair, and no protection against clearing the
 * in-flight chatId during a 401 rotation.
 */
describe("session create/rotation chat invalidation (261027-jsr)", () => {
  const createStart = hookSource.indexOf("async function createVisitorSession");
  const createEnd = hookSource.indexOf("export function useWidgetChat(", createStart);
  const createSlice = hookSource.slice(createStart, createEnd);

  it("createVisitorSession — the single create path — deletes the persisted chat record after persisting the session", () => {
    expect(createStart).toBeGreaterThanOrEqual(0);
    const sessionPost = createSlice.indexOf('postStorageToLoader(widgetId, "session"');
    const chatDelete = createSlice.indexOf('postStorageToLoader(widgetId, "chat", null, scope)');
    expect(sessionPost).toBeGreaterThanOrEqual(0);
    expect(chatDelete).toBeGreaterThan(sessionPost);
  });

  it("the restore adopts a chatId ONLY after the token comparison, and purges the pair otherwise", () => {
    const tokenCheck = hookSource.indexOf("parsedChat.token === parsed.token");
    const adopt = hookSource.indexOf("setChatId(parsedChat.chatId)");
    expect(tokenCheck).toBeGreaterThanOrEqual(0);
    expect(adopt).toBeGreaterThan(tokenCheck);
    // The else arm posts the delete — a mismatched pair is removed, never kept.
    const purge = hookSource.indexOf('postStorageToLoader(widgetId, "chat", null, storageScope)', adopt);
    expect(purge).toBeGreaterThan(adopt);
    expect(hookSource.slice(tokenCheck, purge + 60)).toMatch(
      /else\s*\{\s*postStorageToLoader\(widgetId, "chat", null, storageScope\);/,
    );
  });

  it("audit fix: rotateAndRetry clears the in-flight chatId and retries with a fresh chat", () => {
    // The server answers 404 chat_not_found when the supplied chatId's
    // widgetSessionId differs from the new session — retrying with the old
    // session's chatId never reached the model. The retry must drop it.
    const rotateStart = hookSource.indexOf("const rotateAndRetry = async");
    expect(rotateStart).toBeGreaterThanOrEqual(0);
    const rotateEnd = hookSource.indexOf("abortRef.current = null;", rotateStart);
    expect(rotateEnd).toBeGreaterThan(rotateStart);
    const slice = hookSource.slice(rotateStart, rotateEnd);
    expect(slice).toContain("setChatId(null)");
    expect(slice).toContain("runStream(true)");
  });
});

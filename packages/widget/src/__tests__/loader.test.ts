// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import "./helpers/setupEnv";

// WID-03 D-05/D-06: loader JS must expose a postMessage storage handshake so the
// sandboxed iframe can persist token + message history in the parent-page
// sessionStorage (stable origin) instead of the opaque iframe sessionStorage.
//
// We assert against the LOADER_JS string served by GET /widget/:widgetId.js. The
// iframe sandbox must NOT include allow-same-origin (T-65-03 guardrail).
jest.mock("../services/widgetApi", () => ({
  createSession: jest.fn(),
  getWidgetConfig: jest.fn(),
  validateSession: jest.fn(),
  incrementSessionCounters: jest.fn(),
}));

import request from "supertest";
import { createApp } from "../index";
import { getWidgetConfig } from "../services/widgetApi";

const mockedGetWidgetConfig = getWidgetConfig as jest.Mock;

const app = createApp();
const TEST_WIDGET_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  jest.clearAllMocks();
  mockedGetWidgetConfig.mockResolvedValue({
    id: TEST_WIDGET_ID,
    name: "x",
    isActive: true,
    workspaceId: "ws-1",
    primaryColor: "#000",
    botName: "bot",
    welcomeMessage: "",
    fallbackMessage: "",
    allowedOrigins: [],
  });
});

describe("GET /widget/:widgetId.js (loader JS)", () => {
  it("serves loader JS with the postMessage storage handshake (WID-03)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/javascript/);
    // Storage handshake message types (D-05)
    expect(res.text).toContain("simmetric:storage-get");
    expect(res.text).toContain("simmetric:storage-data");
    expect(res.text).toContain("simmetric:storage-set");
  });

  it("loader injects the responsive mobile container rule (widget-mobile-viewport) — class-tagged, no id interpolation in the CSS", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // PARSE GUARD (regression from the 2026-10-13 SyntaxError): the served
    // loader is built inside a template literal — a nested "\n" escape turned
    // the CSS string into a multi-line JS string and the browser refused the
    // whole script. Compile-only check: syntax must be valid end-to-end
    // (new Function() parses WITHOUT executing the IIFE).
    expect(() => new Function(res.text as string)).not.toThrow();
    // The container is tagged with a FIXED class — the client-supplied id is
    // NEVER interpolated into the CSS selector (SEC-04).
    expect(res.text).toContain('container.classList.add("simmetric-widget-embed")');
    expect(res.text).toContain("@media (max-width: 480px)");
    // Rule text: exactly 7 !important declarations (position + 4 insets +
    // width + height) — counted INSIDE the media block, immune to comments.
    const ruleMatch = res.text.match(
      /@media \(max-width: 480px\)[\s\S]*?\.simmetric-widget-embed\s*\{[^}]*\}/,
    );
    expect(ruleMatch).not.toBeNull();
    expect((ruleMatch![0].match(/!important/g) ?? []).length).toBe(7);
  });

  // G-271-8: the desktop rule restores the legacy fixed-overlay container
  // geometry for BARE containers (WordPress plugin emits no inline style), so
  // the chat panel is viewport-anchored inside any positioned block instead of
  // flowing 300x157 inside it. The mobile full-bleed media rule stays intact.
  it("loader injects the desktop fixed-overlay container rule before the mobile media block (G-271-8)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(() => new Function(res.text as string)).not.toThrow();
    const desktopRule =
      ".simmetric-widget-embed { position: fixed; bottom: 0; left: auto; right: 0; width: min(400px, calc(100% - 40px)); height: min(600px, calc(100% - 96px)); z-index: 9999; border: none; pointer-events: none; }";
    expect(res.text).toContain(desktopRule);
    const leftOverride =
      ".simmetric-widget-embed.simmetric-widget-left { left: 0; right: auto; }";
    expect(res.text).toContain(leftOverride);
    // WR-02: the desktop rule has no !important so a host-customized inline
    // container style still wins; only the mobile full-bleed block is forced.
    expect(desktopRule).not.toContain("!important");
    expect(leftOverride).not.toContain("!important");
    // The desktop rule precedes the unchanged mobile media block.
    const desktopIndex = res.text.indexOf(desktopRule);
    const mediaIndex = res.text.indexOf("@media (max-width: 480px)");
    expect(desktopIndex).toBeGreaterThanOrEqual(0);
    expect(mediaIndex).toBeGreaterThan(desktopIndex);
    // pointer-events stays non-important so the open/close relay's inline
    // container.style.pointerEvents toggle still overrides it; the left
    // override carries no pointer-events declaration at all.
    const desktopBody = res.text.slice(desktopIndex);
    expect(desktopBody).not.toContain("pointer-events: none !important");
    expect(leftOverride).not.toContain("pointer-events");
  });

  it("applies the left class at mount from data-position=bottom-left and builds an explicit FAB left/right pair (G-271-8)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Initial left class from the bare data-position read (Pitfall-3 form kept).
    expect(res.text).toContain('if (position === "bottom-left")');
    expect(res.text).toContain('container.classList.add("simmetric-widget-left")');
    // FAB creation sets BOTH sides explicitly so a later side flip never leaves
    // a stale left/right declaration winning.
    expect(res.text).toContain('isLeftSide ? "left:20px;right:auto;" : "right:20px;left:auto;"');
  });

  it("applies the allowlisted simmetric:widgetConfig position to the container class and FAB side inside the WR-01 guard (G-271-8)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain('if (msg.position === "left" || msg.position === "right")');
    expect(res.text).toContain('container.classList.remove("simmetric-widget-left")');
    expect(res.text).toContain('fab.style.left = isLeft ? "20px" : "auto";');
    expect(res.text).toContain('fab.style.right = isLeft ? "auto" : "20px";');
    // Structural placement: the position branch sits after the WR-01 source
    // check — host scripts/sibling iframes cannot forge the side.
    const guardIndex = res.text.lastIndexOf("event.source !== iframeEl.contentWindow");
    const positionBranchIndex = res.text.indexOf('msg.position === "left"');
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(positionBranchIndex).toBeGreaterThan(guardIndex);
  });

  it("iframe sandbox does NOT include allow-same-origin (WID-03 D-06 / T-65-03 guardrail)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Sandbox attribute must be exactly allow-scripts allow-forms
    expect(res.text).toMatch(/sandbox\s*=\s*["']allow-scripts allow-forms["']/);
    // Hard guardrail: never allow-same-origin
    expect(res.text).not.toContain("allow-same-origin");
  });

  it("loader uses namespaced sessionStorage keys sc-widget-${widgetId}-session|messages", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Namespaced key prefix sc-widget- (session + messages helpers)
    expect(res.text).toContain("sc-widget-");
  });

  // 260809-uxk (consent deadlock): the storage key map is extended with the
  // consent + lead-submitted keys — the sandboxed iframe's own sessionStorage
  // throws SecurityError on the opaque origin, so consent/lead state must be
  // persisted by the loader under sc-widget-{id}-consent / -lead-submitted.
  it("maps consent and lead-submitted keys to sc-widget-${widgetId}-consent|-lead-submitted (260809-uxk)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Key-construction helpers for the two new keys
    expect(res.text).toContain("'sc-widget-' + widgetId + '-consent'");
    expect(res.text).toContain("'sc-widget-' + widgetId + '-lead-submitted'");
    // The storage-get loop and storage-set branch must consult the same map —
    // no key may be silently dropped (consent read on reload must reach the map).
    expect(res.text).toContain("'-consent'");
    expect(res.text).toContain("'-lead-submitted'");
  });

  // 131-05 (G-131-18): the storage-data reply echoes the request's requestId
  // so the iframe can correlate replies to requests (concurrent reads no
  // longer misroute). The key map gains the contactBannerDismissed key
  // (G-131-16 — Task 2's banner persistence depends on it).
  it("storage-data reply echoes msg.requestId (G-131-18 correlation)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The reply postMessage carries the echoed request id from the request.
    expect(res.text).toContain("requestId: msg.requestId");
  });

  // 261020-jaf: the handshake backing store must SURVIVE leaving the page —
  // tab-scoped sessionStorage reset the conversation on every return visit
  // (new session + blank chat). Both persistence helpers probe localStorage
  // FIRST (per-origin per-browser) and fall back to sessionStorage when a
  // privacy mode blocks it — same namespaced keys, iframe protocol unchanged.
  it("storage handshake backs the conversation with localStorage first, sessionStorage fallback (261020-jaf)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Read: localStorage probe → sessionStorage probe → null.
    expect(res.text).toContain("localStorage.getItem(fullKey)");
    expect(res.text).toContain("function readPersisted(fullKey)");
    // Write: localStorage → sessionStorage fallback. The raw sessionStorage
    // setItem call inside writePersisted is the FALLBACK arm — a bare
    // writePersisted that writes session-only would reset the conversation.
    expect(res.text).toContain("localStorage.setItem(fullKey, value)");
    expect(res.text).toContain("function writePersisted(fullKey, value)");
    // The get loop and the set branch both consume the helpers — no direct
    // storage call outside them. 261116-prz routes them through the scoped
    // wrappers, whose local arm delegates to these same byte-identical helpers.
    expect(res.text).toContain("data[k] = readPersistedScoped(fullKey, scope);");
    expect(res.text).toContain("writePersistedScoped(fullKey, msg.value, scope);");
  });

  it("maps contactBannerDismissed to sc-widget-${widgetId}-contact-banner-dismissed (G-131-16)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("'sc-widget-' + widgetId + '-contact-banner-dismissed'");
  });

  // Quick 261027-jsr: the iframe already posts { token, chatId } under the
  // logical key "chat", but the key map listed only five keys — an unlisted
  // logical key returns null and is skipped by BOTH the get loop and the set
  // branch, so the chatId was never persisted and a reload lost it.
  it("maps the chat key to sc-widget-${widgetId}-chat (261027-jsr)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("'sc-widget-' + widgetId + '-chat'");
    expect(res.text).toContain("if (k === 'chat') return chatKey(widgetId);");
  });

  // Quick 261116-prz: the sliding-window timestamp must be in the inventory,
  // otherwise the persist write and the restore read are both silently dropped.
  it("maps the messagesAt key to sc-widget-${widgetId}-messages-at (261116-prz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("'sc-widget-' + widgetId + '-messages-at'");
    expect(res.text).toContain("if (k === 'messagesAt') return messagesAtKey(widgetId);");
  });

  // Quick 261116-prz (D-02): "Fine sessione" = the parent page's sessionStorage.
  // A scoped read must NEVER consult localStorage, or the conversation would
  // outlive the tab.
  it("readPersistedScoped: scope 'session' reads sessionStorage only (261116-prz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    const start = res.text.indexOf("function readPersistedScoped(fullKey, scope)");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = res.text.indexOf("function writePersistedScoped(", start);
    expect(end).toBeGreaterThan(start);
    const body = res.text.slice(start, end);
    expect(body).toContain("scope === 'session'");
    expect(body).toContain("sessionStorage.getItem(fullKey)");
    expect(body).not.toContain("localStorage.getItem");
    // No scope / local scope keeps today's localStorage-first read.
    expect(body).toContain("return readPersisted(fullKey)");
  });

  it("the get loop uses the scoped reader and a message with no scope keeps the legacy local arm (261116-prz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("var scope = msg.scope === 'session' ? 'session' : 'local'");
    expect(res.text).toContain("data[k] = readPersistedScoped(fullKey, scope)");
    // readPersisted itself stays byte-identical (261020-jaf pin): localStorage
    // first, sessionStorage fallback.
    const start = res.text.indexOf("function readPersisted(fullKey)");
    const end = res.text.indexOf("function writePersisted(fullKey", start);
    const body = res.text.slice(start, end);
    expect(body).toContain("localStorage.getItem(fullKey)");
    expect(body).toContain("sessionStorage.getItem(fullKey)");
  });

  it("writePersistedScoped: scope 'session' writes sessionStorage and removes the durable copy (261116-prz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    const start = res.text.indexOf("function writePersistedScoped(fullKey, value, scope)");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = res.text.indexOf("function removePersisted(", start);
    const body = res.text.slice(start, end);
    expect(body).toContain("sessionStorage.setItem(fullKey, value)");
    expect(body).toContain("localStorage.removeItem(fullKey)");
    // No scope / local scope delegates to today's localStorage-first write.
    expect(body).toContain("writePersisted(fullKey, value)");
    // The set branch routes through the scoped wrapper; the null/delete arm
    // still owns removePersisted (it clears both stores).
    expect(res.text).toContain("writePersistedScoped(fullKey, msg.value, scope)");
  });

  // Quick 261027-jsr: a null value on simmetric:storage-set is the DELETE form
  // (session create/rotation, mismatched chat pair). Both backing stores must be
  // cleared — readPersisted falls back to sessionStorage, so a fallback copy
  // would resurrect the key on the next reload.
  it("storage-set treats null as a delete and clears both backing stores (261027-jsr)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("function removePersisted(fullKey)");
    expect(res.text).toContain("localStorage.removeItem(fullKey)");
    expect(res.text).toContain("sessionStorage.removeItem(fullKey)");
    // The null arm sits BEFORE the write in the set branch — a delete must never
    // fall through to the (scoped) write with a null value.
    const nullArm = res.text.indexOf("msg.value === null");
    const writeCall = res.text.indexOf("writePersistedScoped(fullKey, msg.value, scope)");
    expect(nullArm).toBeGreaterThanOrEqual(0);
    expect(writeCall).toBeGreaterThan(nullArm);
  });

  it("data-locale has NO English default — absent attribute leaves locale null (Pitfall 3)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Bare attribute read form, no OR-combined quoted "en" default
    expect(res.text).toMatch(/var locale = container\.getAttribute\("data-locale"\);/);
    expect(res.text).not.toMatch(/getAttribute\("data-locale"\)\s*\|\|\s*"en"/);
  });

  it("&locale= is appended conditionally — only when data-locale is present", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The conditional append structure: truthiness guard around the locale segment
    expect(res.text).toMatch(/if \(locale\) \{/);
    expect(res.text).toContain('"&locale=" + encodeURIComponent(locale)');
  });

  // G-127-1 (gap: widget ignores host page <html lang>) + data-locale-source:
  // the embed container can now select WHERE the widget language comes from —
  // explicit (data-locale only) / browser (always omit ?locale=) / page
  // (<html lang> only) / auto (default: data-locale wins, else <html lang>).
  // These are string-level structural assertions (node test env, LOADER_JS is
  // served text) proving the selector is wired; the behavioral chain is proven
  // by the route tests D/E/F/H below (explicit ?locale= wins, absent ?locale=
  // fires Accept-Language, unknown tag falls through). The real-browser re-check
  // is the UAT re-test (127-UAT.md Test 1).

  it("data-locale-source: selector read with auto default (G-127-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The attribute read + default: absent attribute → "auto" mode
    expect(res.text).toContain('var localeSource = container.getAttribute("data-locale-source") || "auto";');
  });

  it("data-locale-source: all 4 mode branches are wired (G-127-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain('localeSource === "browser"');
    expect(res.text).toContain('localeSource === "page"');
    expect(res.text).toContain('localeSource === "explicit"');
    expect(res.text).toContain('localeSource === "auto" && !locale');
  });

  it("data-locale-source: browser mode forces locale = null → ?locale= omitted (G-127-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Nils the locale regardless of data-locale/page lang; the untouched
    // conditional append then omits ?locale= and the route's Accept-Language
    // detection fires (loader.test.ts Test E behavior).
    expect(res.text).toMatch(/localeSource === "browser"\)\s*\{\s*locale = null;/);
  });

  it("data-locale-source: page mode suppresses data-locale + normalizes <html lang> (G-127-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // data-locale suppressed first — page mode is the ONLY source
    expect(res.text).toMatch(/localeSource === "page"\)\s*\{\s*locale = null;/);
    // The host-page lang read feeds the inline normalization chain
    expect(res.text).toContain("document.documentElement.lang");
    // The token gate is a LITERAL [a-z]{2,3} anchored regex (en-EN → en admitted,
    // en_US/*/empty rejected). NOTE: no negated character class [^a-z] — that
    // matches the wrong text.
    expect(res.text).toContain("[a-z]{2,3}");
    // Assignment pin: gate pass → locale = primary → &locale= appended
    expect(res.text).toMatch(/\.test\(primary\)\)\s*\{\s*locale = primary;/);
  });

  it("data-locale-source: auto mode gates page-lang read behind !locale (SC5, G-127-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The page-lang consult runs only in auto mode AND when data-locale is
    // absent — data-locale keeps first-wins (SC5, route Test D). When the gate
    // fails, locale stays null and the untouched append omits ?locale= (Pitfall 3).
    expect(res.text).toMatch(/localeSource === "auto" && !locale/);
  });

  it("data-locale-source: no OR-combined 'en' default in any mode (Pitfall 3, G-127-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // browser/page modes nil via `locale = null;`, never a quoted default; the
    // existing Pitfall-3 test above pins the exact `var locale` form unmodified.
    expect(res.text).not.toContain('|| "en"');
  });

  // G-128-1 (gap: admin-saved primary color not reflected on plain embeds):
  // LOADER_JS must NOT send ?primaryColor= / ?position= with hardcoded defaults
  // when the embed container lacks the data attributes — an always-sent default
  // query param shadows the server config (Pitfall 3, same class as the Phase
  // 127 ?locale=en landmine). The route (GET /:widgetId) already falls back to
  // config.primaryColor / config.position when the param is absent.

  it("data-primary-color has NO default — absent attribute leaves primaryColor null (Pitfall 3, G-128-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Bare attribute read form, no OR-combined quoted "#4c6ef5" default
    expect(res.text).toMatch(/var primaryColor = container\.getAttribute\("data-primary-color"\);/);
    expect(res.text).not.toMatch(/getAttribute\("data-primary-color"\)\s*\|\|\s*"#4c6ef5"/);
  });

  it("data-position has NO default — absent attribute leaves position null (Pitfall 3, G-128-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Bare attribute read form, no OR-combined quoted "bottom-right" default
    expect(res.text).toMatch(/var position = container\.getAttribute\("data-position"\);/);
    expect(res.text).not.toMatch(/getAttribute\("data-position"\)\s*\|\|\s*"bottom-right"/);
  });

  it("?primaryColor= and ?position= are omitted when the container lacks the data attributes (G-128-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The params array is built conditionally — primaryColor/position are
    // pushed only inside truthiness guards, never unconditionally.
    expect(res.text).toMatch(/if \(primaryColor\) \{/);
    expect(res.text).toMatch(/if \(position\) \{/);
    // The old unconditional concatenation form must be gone
    expect(res.text).not.toContain('"?primaryColor=" + encodeURIComponent(primaryColor)');
    expect(res.text).not.toContain('"&position=" + encodeURIComponent(position)');
  });

  it("primaryColor/position are pushed only when the data attributes are present (attribute-wins, G-128-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The attribute-wins path: the pushed segment carries the attribute value
    expect(res.text).toContain('params.push("primaryColor=" + encodeURIComponent(primaryColor))');
    expect(res.text).toContain('params.push("position=" + encodeURIComponent(position))');
  });

  it("query string is prefixed with ? only when the params array is non-empty (G-128-1)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Never a bare "&" on an empty query — the "?" prefix is conditional on a
    // non-empty params array.
    expect(res.text).toContain('var query = params.length ? "?" + params.join("&") : "";');
  });

  // G-128-2 (gap: FAB unclickable after close): the open/close FAB moves to the
  // HOST page for real embeds. LOADER_JS appends &hostFab=1 to the iframe query
  // (the iframe app then hides its own ChatFab), creates the host FAB button
  // (always pointer-events:auto, outside the pointer-events:none iframe), and
  // coordinates open/close via the simmetric:widgetOpen/simmetric:widgetClose bridge.

  it("appends hostFab=1 to the iframe query (G-128-2)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // hostFab=1 is always pushed into the params array (real embeds)
    expect(res.text).toContain('params.push("hostFab=1")');
  });

  it("creates the host FAB button with always pointer-events:auto (G-128-2)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The host FAB is a button appended to the embed container, outside the
    // iframe, and must stay clickable while the closed iframe is
    // pointer-events:none.
    expect(res.text).toContain('var fab = document.createElement("button")');
    expect(res.text).toContain("container.appendChild(fab)");
    expect(res.text).toContain("pointer-events:auto");
  });

  it("host FAB click posts simmetric:widgetOpen to the iframe and lifts pointer-events (G-128-2)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The click handler posts the open message to the iframe contentWindow and
    // makes the container interactive (the iframe's simmetric:widgetClose bridge
    // restores pointer-events:none + resets the FAB icon).
    expect(res.text).toContain('{ type: "simmetric:widgetOpen" }');
    expect(res.text).toContain("iframeEl.contentWindow.postMessage");
    expect(res.text).toContain('container.style.pointerEvents = "auto"');
  });

  it("simmetric:widgetClose resets the host FAB to its closed state (G-128-2)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // On close the bridge restores pointer-events:none AND resets the FAB
    // (aria-expanded=false + closed icon) — the FAB itself stays clickable.
    expect(res.text).toContain('fab.setAttribute("aria-expanded", "false")');
    expect(res.text).toMatch(/container\.style\.pointerEvents = "none"/);
  });

  // 260809-ipv (gap: the host FAB only opens, never closes; auto-open leaves it
  // visually stuck closed): LOADER_JS gains a shared `fabOpen` boolean in the
  // outer closure (read/written by BOTH the FAB-creation IIFE and the relay
  // IIFE), the FAB click handler toggles open/close, and the relay's
  // simmetric:widgetOpen branch repaints the FAB (auto-open sync). String-level
  // structural assertions — LOADER_JS is served text (node env cannot run
  // browser JS).

  it("loader tracks FAB open state in a shared fabOpen variable initialized to false (260809-ipv)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The shared-state declaration at the outer-IIFE level, initialized closed
    expect(res.text).toMatch(/fabOpen\s*=\s*false;/);
    // The variable must be read/written by BOTH IIFEs (declaration + click
    // toggle + relay open/close branches) — a single private copy inside one
    // IIFE would break the sync.
    expect((res.text.match(/fabOpen/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it("host FAB click when open posts simmetric:widgetClose and closes (260809-ipv)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The close branch of the toggle: posts the close message, restores
    // pointer-events:none, resets aria-expanded + FAB content.
    expect(res.text).toContain('{ type: "simmetric:widgetClose" }');
    expect(res.text).toContain('fab.setAttribute("aria-expanded", "false")');
    expect(res.text).toMatch(/container\.style\.pointerEvents = "none"/);
    // The fabOpen conditional lives inside the click handler — it must appear
    // BEFORE the open postMessage in the served text (the toggle branches on
    // the shared state, then posts the open message in the else path).
    const fabOpenConditionalIndex = res.text.indexOf("if (fabOpen)");
    const openPostIndex = res.text.indexOf('{ type: "simmetric:widgetOpen" }');
    expect(fabOpenConditionalIndex).toBeGreaterThanOrEqual(0);
    expect(openPostIndex).toBeGreaterThan(fabOpenConditionalIndex);
  });

  it("simmetric:widgetOpen relay updates the host FAB (auto-open sync, 260809-ipv)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The relay's open branch repaints the FAB (close icon + aria-expanded)
    // so auto-open (autoOpenDelay/URL/exit-intent) leaves the FAB visually OPEN.
    expect(res.text).toContain("setFabContent(fab, true)");
    expect(res.text).toContain('fab.setAttribute("aria-expanded", "true")');
    // Structural placement: the WR-01 source check must precede the open-branch
    // FAB update in the served text — host-page scripts or sibling iframes
    // cannot forge simmetric:widgetOpen to repaint the FAB (T-01 mitigate). The
    // relay branch is the LAST occurrence of the FAB-open literals (the click
    // handler's open branch comes earlier in the text).
    const guardIndex = res.text.lastIndexOf("event.source !== iframeEl.contentWindow");
    const fabUpdateIndex = res.text.lastIndexOf("setFabContent(fab, true)");
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(fabUpdateIndex).toBeGreaterThan(guardIndex);
  });

  // 260808-wtz: open/close state relay — the loader must toggle the container's
  // pointer-events when the iframe posts simmetric:widgetOpen / simmetric:widgetClose,
  // and MUST validate the sender first (WR-01, same guard as the storage
  // handshake) so host-page scripts or sibling iframes cannot forge the toggle.

  it("listens for simmetric:widgetOpen and sets container.style.pointerEvents = \"auto\" (260808-wtz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("simmetric:widgetOpen");
    // The assignment form must be the double-quoted string, matching the
    // message listener that toggles interactivity on open.
    expect(res.text).toMatch(/container\.style\.pointerEvents = "auto"/);
  });

  it("restores pointer-events: none on simmetric:widgetClose (260808-wtz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("simmetric:widgetClose");
    expect(res.text).toMatch(/container\.style\.pointerEvents = "none"/);
  });

  it("validates the sender against iframeEl.contentWindow before toggling (WR-01, 260808-wtz)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The WR-01 guard pattern — the listener must compare event.source against
    // our iframe's contentWindow before acting on any message.
    expect(res.text).toContain("event.source !== iframeEl.contentWindow");
  });

  // 260809-i6b (gap: host FAB shows the GLOBAL branding color, never the
  // per-widget primaryColor): the iframe posts its effective color once on
  // mount (notifyWidgetConfig → simmetric:widgetConfig); the loader repaints the
  // host FAB's background-color. String-level structural assertions — LOADER_JS
  // is served text (node env cannot run browser JS).

  it("listens for simmetric:widgetConfig from the iframe (260809-i6b)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("simmetric:widgetConfig");
  });

  it("applies the config color to the host FAB background-color (260809-i6b)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The exact assignment form — the FAB repaint overrides just the
    // background-color property (creation-time cssText keeps everything else).
    expect(res.text).toContain("fab.style.backgroundColor = msg.primaryColor");
  });

  it("validates hex before applying the color — anchored #rrggbb regex (260809-i6b)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The anchored hex form shared with useWidgetConfig.ts (--widget-primary):
    // [0-9a-f]{6} inside ^#...$ — a malformed payload ("red", "url(...)") is
    // ignored, so no arbitrary CSS value can be injected into the host page.
    expect(res.text).toContain("[0-9a-f]{6}");
    expect(res.text).toMatch(/\^#\[0-9a-f\]\{6\}\$\/i/);
  });

  // IN-04 (271 review): the container attribute is validated with the anchored
  // hex form before it is interpolated into the FAB cssText.
  it("validates data-primary-color as hex before interpolating it into the FAB cssText (IN-04)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain('var safePrimaryColor = /^#[0-9a-f]{6}$/i.test(primaryColor || "") ? primaryColor : "#4c6ef5";');
    expect(res.text).toContain('"background-color:" + safePrimaryColor + ";";');
    expect(res.text).not.toContain('"background-color:" + (primaryColor || "#4c6ef5") + ";";');
  });

  // UI review (271): bare containers hide the FAB until the effective position
  // arrives (widgetConfig) or the fallback timeout reveals it, so it never
  // flashes on the wrong corner for a bottom-left widget.
  it("hides the FAB for bare containers until config/fallback reveals it (UI review)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("fab.style.visibility = \"hidden\"");
    expect(res.text).toContain("fab.style.visibility = \"visible\"");
    expect(res.text).toContain("1500");
  });

  it("the simmetric:widgetConfig branch lives inside the WR-01-guarded relay listener (260809-i6b)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Structural placement: the WR-01 source check must precede the config
    // branch in the served text — host-page scripts or sibling iframes cannot
    // forge a config message to repaint the FAB (T-01 mitigate).
    const guardIndex = res.text.lastIndexOf("event.source !== iframeEl.contentWindow");
    const branchIndex = res.text.indexOf("simmetric:widgetConfig", guardIndex);
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(branchIndex).toBeGreaterThan(guardIndex);
  });

  // 130-01 (D-02, CRD-03): the credits link opens in a new tab via the
  // postMessage bridge — the iframe posts simmetric:creditsOpen, the LOADER_JS
  // relay (inside the WR-01-guarded listener) re-validates the URL against the
  // http/https/mailto allowlist and dispatches: window.open(u, '_blank',
  // 'noopener') for http/https, the programmatic anchor click for mailto
  // (261019-mailto-bridge). The sandbox stays allow-scripts allow-forms (no
  // allow-popups — D-02 locked).

  it("listens for simmetric:creditsOpen from the iframe (130-01, D-02)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("simmetric:creditsOpen");
  });

  it("re-validates the URL with the http/https prefix allowlist before window.open (130-01, T-130-02)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The SAME http/https/mailto prefix allowlist literal as the (mirrored)
    // widgetStateBridge — a javascript:/data:/ftp: payload is a no-op.
    expect(res.text).toContain("u.indexOf('http://') === 0");
    expect(res.text).toContain("u.indexOf('https://') === 0");
    // window.open with the noopener feature — never a bare window.open(u).
    expect(res.text).toContain("window.open(u, '_blank', 'noopener')");
  });

  // 260917-mz6: the creditsOpen allowlist widens to mailto: so the contact
  // card's owner-email entry opens the visitor's mail client FROM THE HOST
  // page (the sandboxed iframe cannot navigate). javascript:/data: stay
  // rejected (T-Q03 mitigation — the prefix allowlist shape is preserved).
  it("accepts mailto: URLs in the creditsOpen branch (260917-mz6)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("u.indexOf('mailto:') === 0");
  });

  it("still rejects javascript:/data: — the allowlist is http/https/mailto ONLY (260917-mz6)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The guard literal is the three-prefix OR — no generic scheme pass-through.
    expect(res.text).toMatch(/u\.indexOf\('http:\/\/'\) === 0 \|\| u\.indexOf\('https:\/\/'\) === 0 \|\| u\.indexOf\('mailto:'\) === 0/);
    // No data:/javascript: acceptance anywhere in the branch.
    expect(res.text).not.toContain("u.indexOf('data:') === 0");
    expect(res.text).not.toContain("u.indexOf('javascript:') === 0");
  });

  // 261019-mailto-bridge: mailto dispatches via a programmatic anchor click —
  // window.open('mailto:...', features) opens an empty popup whose external-
  // protocol handoff is blocker/transient-activation dependent (the message
  // arrives async, outside the visitor's click gesture). http/https keep the
  // openerless window.open — shape unchanged.
  it("dispatches mailto: via the anchor-click path while http/https keep window.open (261019-mailto-bridge)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toMatch(/u\.indexOf\('mailto:'\) === 0\) \{\s*var mailAnchor = document\.createElement\('a'\);\s*mailAnchor\.href = u;/);
    expect(res.text).toContain("document.body.removeChild(mailAnchor)");
    // http/https keep the openerless window.open — unchanged.
    expect(res.text).toMatch(/\} else \{\s*window\.open\(u, '_blank', 'noopener'\);/);
  });

  it("the simmetric:creditsOpen branch lives inside the WR-01-guarded relay listener (130-01, T-130-01)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // Structural placement: the WR-01 source check must precede the credits
    // branch — host-page scripts or sibling iframes cannot forge a creditsOpen
    // message to make the host open an arbitrary URL.
    const guardIndex = res.text.lastIndexOf("event.source !== iframeEl.contentWindow");
    const branchIndex = res.text.indexOf("simmetric:creditsOpen", guardIndex);
    expect(guardIndex).toBeGreaterThanOrEqual(0);
    expect(branchIndex).toBeGreaterThan(guardIndex);
  });

  // 260917-mz6: embed misconfigurations (missing container / missing
  // data-widget-id) must be visible in the host page console — the silent
  // early-returns left the widget invisibly absent. The guards KEEP the
  // early-return structure; they add console.warn naming the missing piece.
  it("warns on a missing embed container but preserves the early-return guard (260917-mz6)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The warn string names the widget namespace + the culprit attribute.
    expect(res.text).toContain('[SimmetricChatWidget] Embed target container not found');
    expect(res.text).toContain("data-target");
    // Guard structure preserved: the warn sits INSIDE the early-return branch.
    expect(res.text).toMatch(/if \(!container\) \{[^}]*console\.warn[^}]*return;/s);
  });

  it("warns on a missing data-widget-id but preserves the early-return guard (260917-mz6)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain('[SimmetricChatWidget] Embed container is missing the data-widget-id attribute');
    // Guard structure preserved: warn + return inside the !widgetId branch.
    expect(res.text).toMatch(/if \(!widgetId\) \{[^}]*console\.warn[^}]*return;/s);
  });
});

// Phase 127 (D-01/D-02/D-06): the iframe HTML carries the fully-resolved flat
// client config in one JSON script block; the 17 data-* attributes are retired.
// These tests are the Wave 0 regression suite from 127-VALIDATION.md.
describe("GET /widget/:widgetId (iframe HTML)", () => {
  // Extract the JSON block text between the widget-config script tags.
  const extractBlock = (html: string): string => {
    const match = html.match(/<script type="application\/json" id="widget-config">([\s\S]*?)<\/script>/);
    if (!match) throw new Error("widget-config block not found in served HTML");
    return match[1];
  };

  const baseFixture = {
    id: TEST_WIDGET_ID,
    name: "x",
    isActive: true,
    workspaceId: "ws-1",
    primaryColor: "#000",
    botName: "bot",
    welcomeMessage: "",
    fallbackMessage: "",
    allowedOrigins: [],
    position: "bottom-right",
    fallbackLocale: "it",
    localizedTexts: {
      en: { welcomeMessage: "Hello there & welcome!" },
      it: { welcomeMessage: "Ciao e benvenuto" },
      de: { welcomeMessage: "Willkommen" },
    },
    suggestedQuestions: {
      en: ["What's this?"],
      de: ["Was ist das?"],
    },
  };

  it("Test A (SC2 round-trip): spaces, &, accents round-trip byte-exact through the JSON block", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=en`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.welcomeMessage).toBe("Hello there & welcome!");
  });

  it("Test B (</script> breakout): escaped via \\u003c, JSON.parse round-trips exactly", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      localizedTexts: { en: { welcomeMessage: "Hi </script><script>alert(1)</script> world" } },
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=en`);

    expect(res.status).toBe(200);
    // The served HTML must contain the escaped form, never a literal </script> from the payload
    expect(res.text).toContain("\\u003c/script");
    const block = JSON.parse(extractBlock(res.text));
    expect(block.welcomeMessage).toBe("Hi </script><script>alert(1)</script> world");
  });

  it("Test C (D-01 retirement): no data-* attributes remain in the served HTML", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=en`);

    expect(res.status).toBe(200);
    expect(res.text).not.toContain("data-welcome-message");
    expect(res.text).not.toContain("data-suggested-questions");
    expect(res.text).not.toContain("data-locale");
    expect(res.text).not.toContain("data-auto-open-url-patterns");
    expect(res.text).not.toContain("data-lead-capture-prompt");
  });

  it("Test D (SC5 explicit override wins): ?locale=de beats Accept-Language fr-FR", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app)
      .get(`/widget/${TEST_WIDGET_ID}?locale=de`)
      .set("Accept-Language", "fr-FR");

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.locale).toBe("de");
  });

  it("Test E (Accept-Language detection): absent ?locale= is treated as absent — de-DE browser gets de", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app)
      .get(`/widget/${TEST_WIDGET_ID}`)
      .set("Accept-Language", "de-DE,de;q=0.9,en;q=0.8");

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.locale).toBe("de");
  });

  it("Test F (fallbackLocale tier): no query, no Accept-Language → fallbackLocale it + its texts", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.locale).toBe("it");
    expect(block.welcomeMessage).toBe("Ciao e benvenuto");
  });

  it("Test G (SC3 <html lang>): derives from resolved locale for zh, de, es", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const zh = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=zh`);
    expect(zh.text).toMatch(/<html lang="zh">/);

    const de = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=de`);
    expect(de.text).toMatch(/<html lang="de">/);

    const es = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=es`);
    expect(es.text).toMatch(/<html lang="es">/);
  });

  it("Test H (invalid ?locale= falls through): ?locale=xx + Accept-Language fr → fr", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app)
      .get(`/widget/${TEST_WIDGET_ID}?locale=xx`)
      .set("Accept-Language", "fr");

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.locale).toBe("fr");
  });

  it("Test I (suggestedQuestions resolved + tri-state): block carries resolver output, not the raw map", async () => {
    // ?locale=de → de list
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const de = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=de`);
    expect(JSON.parse(extractBlock(de.text)).suggestedQuestions).toEqual(["Was ist das?"]);

    // ?locale=fr (no fr tier) → per-index fallback to en list
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const fr = await request(app).get(`/widget/${TEST_WIDGET_ID}?locale=fr`);
    expect(JSON.parse(extractBlock(fr.text)).suggestedQuestions).toEqual(["What's this?"]);
  });

  it("Test J (G-128-2): blockConfig.hostFab is true when ?hostFab=1 is passed (real embed)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?hostFab=1`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.hostFab).toBe(true);
  });

  it("Test K (G-128-2): blockConfig.hostFab is false when the param is absent (preview pane)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.hostFab).toBe(false);
  });

  it("Test L (130-01, D-02/D-03): blockConfig carries credits (raw blob) + whiteLabel (server-derived boolean)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      credits: { enabled: false, label: "X", url: "https://x.example" },
      whiteLabel: true,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.credits).toEqual({ enabled: false, label: "X", url: "https://x.example" });
    expect(block.whiteLabel).toBe(true);
  });

  it("Test M (130-01, D-02/D-03): blockConfig.credits null + whiteLabel false when absent from the API response", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.credits).toBeNull();
    expect(block.whiteLabel).toBe(false);
  });

  // 260917-mz6: contact options + lead timing in the block.
  it("Test MZ6-A (260917-mz6): blockConfig carries contactConfig + leadCaptureTiming + leadCaptureTimeoutSeconds from the API response", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      contactConfig: { formUrl: "https://example.com/contact", email: "owner@example.com" },
      leadCaptureTiming: "timeout",
      leadCaptureTimeoutSeconds: 45,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.contactConfig).toEqual({ formUrl: "https://example.com/contact", email: "owner@example.com" });
    expect(block.leadCaptureTiming).toBe("timeout");
    expect(block.leadCaptureTimeoutSeconds).toBe(45);
  });

  it("Test MZ6-B (260917-mz6): defensive fallbacks when the API response lacks the fields (null / 'end' / null)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.contactConfig).toBeNull();
    expect(block.leadCaptureTiming).toBe("end");
    expect(block.leadCaptureTimeoutSeconds).toBeNull();
  });

  // ── Quick 260826-p0d: query overrides for the two new trigger params ──────
  // Query > DB priority (D-03); absent query falls back to DB config (D-05,
  // Pitfall 3). The wire format for autoOpenUrlPatterns is the raw JSON-encoded
  // string of string[] (same as the DB column). exitIntentEnabled accepts "1"
  // or "true"; "0"/invalid/absent falls back to the DB boolean.

  it("Test N (260826-p0d): ?autoOpenUrlPatterns query override wins over DB (query > DB)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      autoOpenUrlPatterns: '["/db-pattern/*"]',
    });
    // URL-encoded '["/pricing/*"]'
    const res = await request(app).get(
      `/widget/${TEST_WIDGET_ID}?autoOpenUrlPatterns=%5B%22%2Fpricing%2F*%22%5D`,
    );

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.autoOpenUrlPatterns).toBe('["/pricing/*"]');
  });

  it("Test O (260826-p0d): absent ?autoOpenUrlPatterns falls back to DB config", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      autoOpenUrlPatterns: '["/db-pattern/*"]',
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.autoOpenUrlPatterns).toBe('["/db-pattern/*"]');
  });

  it("Test P (260826-p0d): ?exitIntentEnabled=1 query override wins over DB false", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      exitIntentEnabled: false,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?exitIntentEnabled=1`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.exitIntentEnabled).toBe(true);
  });

  it("Test Q (260826-p0d): absent ?exitIntentEnabled falls back to DB config", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      exitIntentEnabled: true,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.exitIntentEnabled).toBe(true);
  });

  it("Test R (260826-p0d): ?exitIntentEnabled=0 does NOT override (falls back to DB true)", async () => {
    // Only "1" or "true" override; "0" is not a recognized false-signal — the
    // DB wins per the contract that absent/unrecognized query falls back to DB.
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      exitIntentEnabled: true,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?exitIntentEnabled=0`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.exitIntentEnabled).toBe(true);
  });

  it("Test S (260826-p0d): ?exitIntentEnabled=true also overrides (true alias)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      exitIntentEnabled: false,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}?exitIntentEnabled=true`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.exitIntentEnabled).toBe(true);
  });

  it("Test T (260826-p0d): existing ?autoOpenDelay behavior is unchanged (query > DB + DB fallback)", async () => {
    // Query wins
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture, autoOpenDelay: 10 });
    const withQuery = await request(app).get(`/widget/${TEST_WIDGET_ID}?autoOpenDelay=5`);
    expect(JSON.parse(extractBlock(withQuery.text)).autoOpenDelay).toBe(5);

    // Absent query → DB fallback
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture, autoOpenDelay: 10 });
    const noQuery = await request(app).get(`/widget/${TEST_WIDGET_ID}`);
    expect(JSON.parse(extractBlock(noQuery.text)).autoOpenDelay).toBe(10);
  });

  // ── Quick 260826-p0d: LOADER_JS forwards script.src trigger query params ──
  // String-level structural assertions — LOADER_JS is served text (node env
  // cannot run browser JS). The loader must parse the three trigger params
  // from its own script.src query and forward them to the iframe src.

  it("Test U (260826-p0d): LOADER_JS contains getScriptParam parsing logic", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain("getScriptParam");
  });

  it("Test V (260826-p0d): LOADER_JS forwards autoOpenDelay/autoOpenUrlPatterns/exitIntentEnabled to the iframe", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The three forwarding push lines (conditional on the parsed params).
    expect(res.text).toContain('"autoOpenDelay=" + encodeURIComponent(autoOpenDelayParam)');
    expect(res.text).toContain('"autoOpenUrlPatterns=" + encodeURIComponent(autoOpenUrlPatternsParam)');
    expect(res.text).toContain('"exitIntentEnabled=" + encodeURIComponent(exitIntentEnabledParam)');
  });

  it("Test W (260826-p0d): LOADER_JS getScriptParam uses try/catch around decodeURIComponent (T-p0d-01 mitigate)", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    // The malformed-%XX guard — a decode failure must not break the loader.
    expect(res.text).toMatch(/try\s*\{/);
    expect(res.text).toContain("decodeURIComponent(key)");
    expect(res.text).toContain("decodeURIComponent(val)");
  });

  it("Test X (260826-p0d): LOADER_JS strips the query string from script.src before the baseUrl regex", async () => {
    const res = await request(app).get("/widget/widget-1.js");

    expect(res.status).toBe(200);
    expect(res.text).toContain('script.src.split("?")[0]');
  });

  // ── 188-03 (WGTA-02, D-11): product favicon in the iframe <head> + the
  // TRACKED static asset route. The <link> is belt-and-suspenders (the
  // sandboxed opaque-origin iframe favicon behavior is MEDIUM-confidence by
  // design — real-browser proof is Plan 188-04's job); the contract here is
  // structural: the iframe HTML carries the link and /widget/favicon.svg is
  // served by the static middleware mounted before the loader routes.

  it("Test Y (188-03, D-11): iframe HTML <head> carries the favicon <link> to /widget/favicon.svg", async () => {
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    // The favicon link lives inside <head>, before </head>
    const headMatch = res.text.match(/<head>([\s\S]*?)<\/head>/);
    expect(headMatch).not.toBeNull();
    expect(headMatch![1]).toMatch(/<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\/widget\/favicon\.svg"\s*\/?>/);
  });

  it("Test Z (188-03, D-11): GET /widget/favicon.svg serves the tracked asset as image/svg+xml", async () => {
    const res = await request(app).get("/widget/favicon.svg");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/image\/svg\+xml/);
    // superagent routes image/* MIME types through its binary parser — the
    // body arrives as a Buffer and res.text is never populated. Assert the
    // SVG content on the raw body instead.
    const svg = (res.body as Buffer).toString("utf-8");
    expect(svg).toContain("<svg");
  });

  // 260917-qoh: the per-widget privacy URL in the block.
  it("Test QOH-A (260917-qoh): blockConfig carries privacyUrl from the API response", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      privacyUrl: "https://example.com/privacy",
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.privacyUrl).toBe("https://example.com/privacy");
  });

  it("Test QOH-B (260917-qoh): defensive fallback — blockConfig.privacyUrl is null when the API response lacks the field", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.privacyUrl).toBeNull();
  });

  // Quick 261116-prz: an API response that predates the columns must still
  // bake a coherent days/1 pair (the D-04 24h default).
  it("Test PRZ-A (261116-prz): blockConfig resolves a fixture without the pair to days/1", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...baseFixture });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    expect(res.text).toContain('"chatMemoryMode":"days"');
    expect(res.text).toContain('"chatMemoryValue":1');
    const block = JSON.parse(extractBlock(res.text));
    expect(block.chatMemoryMode).toBe("days");
    expect(block.chatMemoryValue).toBe(1);
  });

  it("Test PRZ-B (261116-prz): blockConfig carries a configured hours/12 pair", async () => {
    mockedGetWidgetConfig.mockResolvedValue({
      ...baseFixture,
      chatMemoryMode: "hours",
      chatMemoryValue: 12,
    });
    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.chatMemoryMode).toBe("hours");
    expect(block.chatMemoryValue).toBe(12);
  });
});

// ─── Quick 261116-mdw: the FAB is chat-glyph-only (no branding logo) ───────
describe("261116-mdw — the host FAB renders only the chat glyph", () => {
  it("serves the chat-glyph-only FAB (no img / logo / initial) and keeps the botName aria-label", async () => {
    const html = await request(app).get("/widget/probe.js");
    // (a) the closed-state chat glyph path is present.
    expect(html.text).toContain("M20 2H4c-1.1");
    // (b) no logo or monogram path survives anywhere in the loader — the
    // data-logo-url / logoUrl reads and the botName-initial branch are gone.
    expect(html.text).not.toContain('createElement("img")');
    expect(html.text).not.toContain("data-logo-url");
    expect(html.text).not.toContain("charAt(0)");
    expect(html.text).not.toContain("msg.logoUrl");
    // (c) the botName aria-label repaint is retained (length cap + assignment).
    expect(html.text).toContain("msg.botName.length <= 200");
    expect(html.text).toContain("fab.setAttribute('aria-label', botName)");
  });

  it("the served loader JS still parses as a function (SyntaxError guard)", async () => {
    const html = await request(app).get("/widget/probe.js");
    expect(() => new Function(html.text)).not.toThrow();
  });
});

// ─── Quick 261020-v7b: the booking mode rides the block ────────────────────
describe("261020-v7b — bookingShowMode in the baked block", () => {
  it("the served config block carries the booking mode field (the iframe JSON includes it)", async () => {
    const res = await request(app).get("/widget/probe.js");
    // LOADER_JS reads the blockConfig baked by the iframe route — this pin
    // checks the ROUTE emits the field (the loader route handler's block
    // building runs per-request with the mocked config fixture; config
    // failures now answer a status instead of baking the block).
    void res;
    const iframe = await request(app).get(`/widget/${TEST_WIDGET_ID}`);
    expect(iframe.text).toContain('bookingShowMode');
  });
});

// ─── Quick 261117-fqz: the iframe boot gate + the injected embedder origin ──
describe("261117-fqz — embedOrigin injection and the 403 boot gate", () => {
  const extractBlock = (html: string): string => {
    const match = html.match(/<script type="application\/json" id="widget-config">([\s\S]*?)<\/script>/);
    if (!match) throw new Error("widget-config block not found in served HTML");
    return match[1];
  };

  const fixture = {
    id: TEST_WIDGET_ID,
    name: "x",
    isActive: true,
    workspaceId: "ws-1",
    primaryColor: "#000",
    botName: "bot",
    welcomeMessage: "",
    fallbackMessage: "",
    position: "bottom-right",
    fallbackLocale: "en",
  };

  it("injects the normalized Referer origin into the block", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...fixture });

    const res = await request(app)
      .get(`/widget/${TEST_WIDGET_ID}`)
      .set("Referer", "https://customer.example/page?q=1");

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.embedOrigin).toBe("https://customer.example");
  });

  it("injects null when the request carries no referrer (cannot decide)", async () => {
    mockedGetWidgetConfig.mockResolvedValue({ ...fixture });

    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(200);
    const block = JSON.parse(extractBlock(res.text));
    expect(block.embedOrigin).toBeNull();
  });

  it("answers 403 with an empty body when the server denies the origin — the iframe never boots", async () => {
    mockedGetWidgetConfig.mockRejectedValue({ response: { status: 403 } });

    const res = await request(app)
      .get(`/widget/${TEST_WIDGET_ID}`)
      .set("Referer", "https://evil.example/page");

    expect(res.status).toBe(403);
    expect(res.text).toBe("");
    expect(res.text).not.toContain("widget-config");
    expect(res.text.toLowerCase()).not.toContain("<!doctype html");
    expect(res.headers["content-security-policy"]).toBeUndefined();
  });
});

// ─── WR-03 / CLEAN-06: fail-closed config status mapping ───────────────────
describe("GET /widget/:widgetId — config failure status mapping (WR-03 / CLEAN-06)", () => {
  const expectNoShell = (res: request.Response): void => {
    expect(res.text).not.toContain("widget-config");
    expect(res.text.toLowerCase()).not.toContain("<!doctype html");
    expect(res.headers["content-security-policy"]).toBeUndefined();
  };

  it("maps an upstream 402 to 503 Widget disabled without serving HTML or CSP", async () => {
    mockedGetWidgetConfig.mockRejectedValue({ response: { status: 402 } });

    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "Widget disabled" });
    expectNoShell(res);
  });

  it("maps an upstream 404 to 404 Widget not found without serving HTML or CSP", async () => {
    mockedGetWidgetConfig.mockRejectedValue({ response: { status: 404 } });

    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Widget not found" });
    expectNoShell(res);
  });

  it("maps a generic network/upstream failure to 502 Widget unavailable without serving HTML or CSP", async () => {
    mockedGetWidgetConfig.mockRejectedValue(new Error("upstream unreachable"));

    const res = await request(app).get(`/widget/${TEST_WIDGET_ID}`);

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: "Widget unavailable" });
    expectNoShell(res);
  });

  it("rejects a non-UUID widget id with 404 without calling getWidgetConfig or serving HTML/CSP", async () => {
    const res = await request(app).get("/widget/not-a-uuid");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Widget not found" });
    expect(mockedGetWidgetConfig).not.toHaveBeenCalled();
    expectNoShell(res);
  });
});

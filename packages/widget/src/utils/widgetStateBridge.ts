// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// 260808-wtz: notify the host page when the chat opens/closes so the loader can
// toggle pointer-events on the embed container (the snippet's inline
// `pointer-events: none` keeps the host page unblocked when closed, but the
// opened panel must be interactive).
//
// Outbound iframe->parent bridge — same convention as postStorageToLoader in
// useWidgetChat.ts: target "*" is safe because the sandboxed iframe has an
// opaque origin and postMessage on window.parent delivers only to the parent
// window. Inbound validation (event.source === iframeEl.contentWindow) lives on
// the loader side.
export function notifyOpenState(isOpen: boolean): void {
  if (typeof window === "undefined" || !window.parent) return;
  window.parent.postMessage(
    { type: isOpen ? "simmetric:widgetOpen" : "simmetric:widgetClose" },
    "*"
  );
}

// 260809-i6b: tell the host page the widget's effective primaryColor so the
// loader can paint the host-page open/close FAB with the per-widget color the
// admin set in WidgetForm (the embed snippet only bakes the GLOBAL branding
// color via data-primary-color — the iframe knows the real one from the JSON
// block). Same outbound bridge convention as notifyOpenState: target "*" is
// safe (sandboxed iframe, opaque origin — postMessage on window.parent
// delivers only to the parent window); the loader re-validates inbound anyway
// (defense-in-depth across the iframe->host trust boundary).
//
// The helper owns the hex validation — the SAME regex literal as
// useWidgetConfig.ts (--widget-primary) — so App.tsx stays a one-liner and the
// contract is unit-testable. A non-hex payload is a no-op: nothing is posted.
// Quick 261020-x8b: the same post carries the widget's botName so the HOST FAB
// can repaint its aria-label from the EFFECTIVE config (data-bot-name stays the
// static tier, this is the DYNAMIC tier — no re-embed needed). Quick
// 261116-mdw: the FAB no longer renders a logo, so the post no longer carries
// logoUrl; data-logo-url remains the embed snippet's static attribute but the
// loader no longer reads it.
// Validation mirrors the color contract: botName = non-empty string (capped,
// never posted empty). Omitted/invalid fields are just ABSENT in the payload —
// the loader keeps the data-attribute/defaults tiers for anything not posted
// (backward compat with older loaders that read .primaryColor only).
// G-271-8: the additive optional `position` field ("left" | "right") lets the
// host loader place bare embed containers (WordPress plugin markup omits
// data-position) and the FAB at the configured corner. Still backward
// compatible: old loaders ignore it; absent/invalid is omitted.
export function notifyWidgetConfig(
  primaryColor: string,
  botName?: string | null,
  position?: string | null,
): void {
  if (typeof window === "undefined" || !window.parent) return;
  // WR-01: an invalid/absent primaryColor only omits that field — it must not
  // suppress the independent botName/position report.
  const payload: {
    type: string;
    primaryColor?: string;
    botName?: string;
    position?: "left" | "right";
  } = {
    type: "simmetric:widgetConfig",
  };
  if (/^#[0-9a-f]{6}$/i.test(primaryColor)) {
    payload.primaryColor = primaryColor;
  }
  if (typeof botName === "string" && botName.trim() && botName.length <= 200) {
    payload.botName = botName;
  }
  if (position === "left" || position === "right") {
    payload.position = position;
  }
  if (!payload.primaryColor && !payload.botName && !payload.position) return;
  window.parent.postMessage(payload, "*");
}

// 130-01 (D-02): the credits link opens in a new tab via a postMessage bridge
// to the host page — the sandboxed iframe (allow-scripts allow-forms, no
// allow-popups) cannot window.open itself. Same outbound-bridge convention as
// notifyOpenState/notifyWidgetConfig: target "*" is safe (opaque-origin
// sandboxed iframe — postMessage on window.parent delivers only to the parent
// window); the loader's inbound event.source check is the real authentication.
//
// The helper owns the prefix validation: http/https + mailto: — the MIRROR of
// the loader-side allowlist (260917-mz6 widened LOADER_JS; 261019-mailto-bridge
// widens the iframe side to match). Without the mailto grant the contact
// options card's owner-email entry (`mailto:${contactConfig.email}` built in
// ContactOptionsCard) was silently dropped — no post, no host window.open, the
// visitor's mail client never opened. mailto cannot execute script;
// javascript:/data:/ftp: stay rejected. The LOADER_JS relay re-validates the
// URL across the iframe→host trust boundary with the SAME http/https/mailto
// allowlist before dispatching (defense-in-depth).
export function notifyCreditsOpen(url: string): void {
  if (typeof window === "undefined" || !window.parent) return;
  // typeof guard keeps null/undefined a no-op (never throw) — same defensive
  // posture as isValidUrl's !!url short-circuit; the allowlist literal is the
  // SAME http/https/mailto prefix check as the loader's creditsOpen branch.
  if (
    typeof url !== "string" ||
    !(url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:"))
  )
    return;
  window.parent.postMessage(
    { type: "simmetric:creditsOpen", url },
    "*"
  );
}

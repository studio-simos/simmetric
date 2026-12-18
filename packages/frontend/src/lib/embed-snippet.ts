// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { WidgetSummary } from "./widgets-normalize";

export type EmbedStyle = "iframe" | "script";

export interface EmbedSnippetInput {
  style: EmbedStyle;
  widget: WidgetSummary;
  /** Already resolved and stripped of trailing slashes. */
  serviceUrl: string;
  /** The installation's name, when the settings could be read. */
  appName: string | null;
  /** The global branding colour, used only where the widget has none. */
  fallbackColor: string | null;
}

/**
 * The widget service is served same-origin behind the reverse proxy. The
 * configured override only wins when it is actually set: `WIDGET_SERVICE_URL`
 * is a server env var and never rides the settings payload, so in practice
 * this is always the page origin.
 */
export function resolveWidgetServiceUrl(
  configured: string | null | undefined,
  origin: string,
): string {
  const base =
    configured !== null && configured !== undefined && configured.trim() !== ""
      ? configured.trim()
      : origin;
  return base.replace(/\/+$/, "");
}

/** `&` first, or the ampersands introduced below would be escaped twice. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function comment(widget: WidgetSummary, appName: string | null): string {
  const owner = appName === null ? "" : `${escapeHtml(appName)} `;
  return `<!-- ${owner}widget embed: ${escapeHtml(widget.name)} -->`;
}

/** The widget's own page — the iframe's `src` and the preview share it. */
export function buildEmbedUrl(input: Omit<EmbedSnippetInput, "style" | "appName">): string {
  const color = input.widget.primaryColor ?? input.fallbackColor;
  const query = color === null ? "" : `?primaryColor=${encodeURIComponent(color)}`;
  return `${input.serviceUrl}/widget/${encodeURIComponent(input.widget.id)}${query}`;
}

function iframeSnippet(input: EmbedSnippetInput): string {
  const title =
    input.appName === null ? input.widget.name : `${input.appName} — ${input.widget.name}`;
  // The corner is the widget's own, not the reference's hardcoded right side.
  const side = input.widget.position === "bottom-left" ? "left:20px" : "right:20px";
  return `${comment(input.widget, input.appName)}
<iframe
  src="${escapeHtml(buildEmbedUrl(input))}"
  title="${escapeHtml(title)}"
  sandbox="allow-scripts allow-forms"
  style="position:fixed;bottom:20px;${side};width:min(400px,calc(100% - 40px));height:min(600px,calc(100% - 120px));border:none;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,0.15);z-index:9999;"
></iframe>`;
}

function scriptSnippet(input: EmbedSnippetInput): string {
  const { widget } = input;
  // G-271-8: restore the canonical legacy fixed-overlay container geometry
  // (lost in 153b61f43 / phase 238-02) so the iframe is a viewport-anchored box
  // instead of a normal-flow 300x157 element inside any positioned block. The
  // side is derived from the normalized position union with fixed literals —
  // never the raw widget.position value interpolated into the style.
  const side = widget.position === "bottom-left" ? "left: 0" : "right: 0";
  // The global colour is deliberately absent here: it is a page default, not
  // the widget's own branding, and stamping it as the widget's would lie.
  const attributes = [
    `data-widget-id="${escapeHtml(widget.id)}"`,
    widget.primaryColor === null ? null : `data-primary-color="${escapeHtml(widget.primaryColor)}"`,
    widget.logoUrl === null ? null : `data-logo-url="${escapeHtml(widget.logoUrl)}"`,
    widget.botName === null ? null : `data-bot-name="${escapeHtml(widget.botName)}"`,
    `data-position="${widget.position}"`,
  ]
    .filter((part): part is string => part !== null)
    .join(" ");
  const src = `${input.serviceUrl}/widget/${encodeURIComponent(widget.id)}.js`;
  return `${comment(widget, input.appName)}
<div id="sc-widget" ${attributes} style="position: fixed; bottom: 0; ${side}; width: min(400px, calc(100% - 40px)); height: min(600px, calc(100% - 96px)); z-index: 9999; border: none; pointer-events: none;"></div>
<script src="${escapeHtml(src)}" data-target="sc-widget"></script>`;
}

export function buildEmbedSnippet(input: EmbedSnippetInput): string {
  return input.style === "iframe" ? iframeSnippet(input) : scriptSnippet(input);
}

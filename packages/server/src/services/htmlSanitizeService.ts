// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * htmlSanitizeService — Phase 212 (WIDGET-05/06, D-05): the two-class trust
 * model for the widget's HTML booking lane.
 *
 * Two profiles, ONE trust boundary each:
 *
 * - `sanitizeFreeWidgetHtml` — the OPERATOR lane (Widget.contactHtml). The
 *   widget operator is NOT trusted with active content: `<script>` is
 *   forbidden, iframes survive ONLY with an https src, event-handler
 *   attributes and data:/javascript: URIs are stripped.
 * - `sanitizeApprovedWidgetHtml` — the ADMIN-CURATED class (HtmlSnippet
 *   content, SC-6 "Area admin"). `<script>` is KEPT (the admin-approved
 *   booking widget class may need active content); the same attribute and
 *   URI vectors stay stripped.
 *
 * Both lanes are stripped AGAIN at config-payload serve time (internalWidget
 * config route) — store-clean is belt-and-braces, never the only layer: a
 * row written by a future profile change still gets serve-time protection.
 * The client-side sandboxed iframe (212-04) is the SECOND layer, never the
 * first.
 *
 * jsdom singleton (Pitfall 5): DOMPurify needs a DOM window; archiveExport
 * constructs one per call, which is quadratic on bulk paths. Here ONE lazy
 * module-scope window is created on first use and reused for every call —
 * the sanitizer is never constructed per call (prohibition pin).
 *
 * No new npm dependency: dompurify + jsdom are existing server deps
 * (archiveExportService precedent).
 */

import DOMPurify from "dompurify";
import { JSDOM } from "jsdom";

type PurifyInstance = ReturnType<typeof DOMPurify>;

/**
 * Module-scope lazy singleton — ONE jsdom window + ONE DOMPurify instance,
 * created on first use and reused (Pitfall 5 / prohibition: never per call).
 */
let purifySingleton: PurifyInstance | null = null;

function getPurify(): PurifyInstance {
  if (!purifySingleton) {
    // Same construction shape as archiveExportService's DOMPurify block,
    // hoisted to a module singleton instead of per-call construction.
    const window = new JSDOM("").window;
    const purify = DOMPurify(window);
    // iframe is NOT in DOMPurify's default tag allowlist — both profiles add
    // it explicitly, and the hook below polices its src.
    purify.addHook("afterSanitizeAttributes", (node) => {
      const el = node as Element;
      // data:-URI strip (BOTH profiles): DOMPurify's DATA_URI_TAGS special-
      // case keeps data: on media tags regardless of ALLOWED_URI_REGEXP, so
      // the strip is pinned here (the must-have "data: URIs stripped" arm).
      for (const attr of ["src", "href", "poster"] as const) {
        const value = el.getAttribute?.(attr);
        if (value && /^data:/i.test(value)) {
          el.removeAttribute(attr);
        }
      }
      // iframe policy (BOTH profiles): an iframe survives ONLY with an
      // https src. DOMPurify's URI policy already strips javascript:/http:
      // src attributes; this hook removes the now-srcless iframe element
      // entirely, so the payload never carries a dead frame.
      if (el.tagName === "IFRAME" && !/^https:/i.test(el.getAttribute("src") ?? "")) {
        el.remove();
      }
    });
    purifySingleton = purify;
  }
  return purifySingleton;
}

/**
 * URI policy shared by both profiles — the DOMPurify default regexp minus
 * every non-https scheme: https kept, mailto/tel kept (booking HTML may
 * carry contact anchors), relative URLs kept (the `[^a-z]` /
 * scheme-without-colon arms mirror the default), while http:, data:,
 * javascript:, ftp:, cid: are all rejected (the must-have "data: URIs
 * stripped" pin — DOMPurify's default still allows data: on media tags).
 */
const HTTPS_ONLY_URI_REGEXP =
  /^(?:https:|mailto:|tel:)|^[^a-z]|^[a-z+.-]+(?:[^a-z+.-:]|$)/i;

/**
 * FREE profile — the operator lane. Script forbidden; iframes https-src-only;
 * event handlers and data:/javascript: URIs stripped (DOMPurify strips on*
 * attributes by default — pinned explicitly via the XSS matrix in
 * htmlSanitizeService.test.ts).
 */
export function sanitizeFreeWidgetHtml(html: string): string {
  return getPurify().sanitize(html, {
    FORBID_TAGS: ["script"],
    ADD_TAGS: ["iframe"],
    ALLOWED_URI_REGEXP: HTTPS_ONLY_URI_REGEXP,
  });
}

/**
 * APPROVED profile — the admin-curated snippet class (HtmlSnippet.html).
 * `<script>` KEPT (the whole point of the admin-curated class); the same
 * attribute/URI/iframe-src policies as the FREE profile.
 */
export function sanitizeApprovedWidgetHtml(html: string): string {
  return getPurify().sanitize(html, {
    ADD_TAGS: ["script", "iframe"],
    FORBID_TAGS: [],
    ALLOWED_URI_REGEXP: HTTPS_ONLY_URI_REGEXP,
  });
}
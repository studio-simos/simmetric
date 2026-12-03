// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * htmlSanitizeService matrix runner — Phase 212 (WIDGET-05/06, D-05).
 *
 * NOT a jest test file: the server jest environment cannot load jsdom 29
 * (ESM-only; the "^jsdom$" moduleNameMapper stub exists precisely because of
 * this — src/__mocks__/jsdom.ts), so the XSS matrix must run against the REAL
 * jsdom + REAL dompurify in a plain Node child process (Node 24 loads the ESM
 * package natively via require(esm)). htmlSanitizeService.test.ts spawns this
 * runner via `node --import tsx`, reads the printed JSON, and asserts the
 * output-byte predicates — the assertions stay in jest for reporting.
 */

import { sanitizeFreeWidgetHtml, sanitizeApprovedWidgetHtml } from "../services/htmlSanitizeService";

interface Vector {
  name: string;
  input: string;
  free: string;
  approved: string;
}

const vectors: Vector[] = [
  {
    name: "script element",
    input: `<p>before</p><script>alert(1)</script><p>after</p>`,
    free: sanitizeFreeWidgetHtml(`<p>before</p><script>alert(1)</script><p>after</p>`),
    approved: sanitizeApprovedWidgetHtml(`<p>before</p><script>alert(1)</script><p>after</p>`),
  },
  {
    name: "javascript:-src iframe",
    input: `<iframe src="javascript:alert(1)"></iframe>`,
    free: sanitizeFreeWidgetHtml(`<iframe src="javascript:alert(1)"></iframe>`),
    approved: sanitizeApprovedWidgetHtml(`<iframe src="javascript:alert(1)"></iframe>`),
  },
  {
    name: "http:-src iframe",
    input: `<iframe src="http://booking.example.com/embed"></iframe>`,
    free: sanitizeFreeWidgetHtml(`<iframe src="http://booking.example.com/embed"></iframe>`),
    approved: sanitizeApprovedWidgetHtml(`<iframe src="http://booking.example.com/embed"></iframe>`),
  },
  {
    name: "https-src iframe",
    input: `<iframe src="https://booking.example.com/embed"></iframe>`,
    free: sanitizeFreeWidgetHtml(`<iframe src="https://booking.example.com/embed"></iframe>`),
    approved: sanitizeApprovedWidgetHtml(`<iframe src="https://booking.example.com/embed"></iframe>`),
  },
  {
    name: "onerror attribute",
    input: `<img src="https://example.com/x.png" onerror="alert(1)">`,
    free: sanitizeFreeWidgetHtml(`<img src="https://example.com/x.png" onerror="alert(1)">`),
    approved: sanitizeApprovedWidgetHtml(`<img src="https://example.com/x.png" onerror="alert(1)">`),
  },
  {
    name: "onload attribute",
    input: `<body onload="alert(1)"><p>x</p></body>`,
    free: sanitizeFreeWidgetHtml(`<body onload="alert(1)"><p>x</p></body>`),
    approved: sanitizeApprovedWidgetHtml(`<body onload="alert(1)"><p>x</p></body>`),
  },
  {
    name: "data: URI",
    input: `<img src="data:image/png;base64,AAAA">`,
    free: sanitizeFreeWidgetHtml(`<img src="data:image/png;base64,AAAA">`),
    approved: sanitizeApprovedWidgetHtml(`<img src="data:image/png;base64,AAAA">`),
  },
  {
    name: "plain passthrough",
    input: `<p>hello</p>`,
    free: sanitizeFreeWidgetHtml(`<p>hello</p>`),
    approved: sanitizeApprovedWidgetHtml(`<p>hello</p>`),
  },
];

process.stdout.write(JSON.stringify({ vectors }));
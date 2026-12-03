// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import axios from "axios";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import TurndownService from "turndown";
import { logger } from "../utils/logger";
import { assertSafeProbeUrl, createPinnedLookup } from "../utils/ssrfGuard";

// D-09 constraints: 30s timeout, 10MB response limit, 2 retries with exponential backoff
const URL_FETCH_TIMEOUT = 30_000;
const URL_MAX_CONTENT_LENGTH = 10 * 1024 * 1024;
const URL_RETRY_COUNT = 2;
const URL_RETRY_BACKOFF = [1000, 4000]; // 1s, 4s

// One generic message for every SSRF-guard failure. `OcrJob.error` is persisted
// by `failOcrJob` in urlPipeline.ts and returned verbatim by
// GET /api/archives/:id/jobs/:jobId, so the guard's reason — blocked range,
// metadata literal, resolved IP or DNS failure — must be replaced before it
// leaves this module.
const URL_BLOCKED_MESSAGE = "The URL cannot be fetched by this server.";

// D-09 / AI-SPEC 4b.4: max markdown before truncation
const MAX_MARKDOWN_LENGTH = 50_000;

export interface UrlFetchResult {
  markdown: string;
  title: string;
  siteName: string | null;
  byline: string | null;
  length: number;
  excerpt: string;
}

/**
 * Fetch an HTTPS URL, extract main content via Readability,
 * and convert to Markdown via Turndown.
 *
 * Constraints: HTTPS only, 30s timeout, 10MB max, 2 retries.
 * Truncates markdown output at 50,000 characters.
 *
 * SSRF posture: the HTTPS prefix check is retained, and the URL is
 * additionally validated once by `assertSafeProbeUrl` with loopback/private/
 * link-local/metadata blocked. The connection targets the validated pinned IP
 * (via the agent's `lookup`) while Host, SNI and certificate verification use
 * the original hostname. Timeout, size cap, `maxRedirects: 0`, the 2 retries
 * and the 50 k markdown truncation are unchanged.
 */
export async function fetchUrlToMarkdown(
  url: string,
  signal?: AbortSignal
): Promise<UrlFetchResult> {
  // 1. Validate URL scheme: HTTPS only (SSRF prevention per T-29-08). The
  //    guard also accepts http, but the ingestion policy must not.
  if (!url.startsWith("https://")) {
    throw new Error(
      "Only HTTPS URLs are supported for security reasons."
    );
  }

  // 2. SSRF validation (T-261117-H1P-01/02): run the pinned-IP guard exactly
  //    once, before the retry loop. A rejection is terminal by construction —
  //    it is outside the loop, so it is never retried — and validating once
  //    also removes the DNS lookup from every retry and closes the
  //    re-resolution window.
  let validated: URL;
  try {
    validated = await assertSafeProbeUrl(url, { allowLoopback: false });
  } catch {
    throw new Error(URL_BLOCKED_MESSAGE);
  }

  // 3. Derive the pinned address from the guard's rebuilt URL (IPv6 literals
  //    come back bracket-wrapped) and build the agent once so the pinned
  //    address cannot change between attempts.
  const validatedHostname = validated.hostname;
  const pinnedIp =
    validatedHostname.startsWith("[") && validatedHostname.endsWith("]")
      ? validatedHostname.slice(1, -1)
      : validatedHostname;
  const pinnedFamily = isIP(pinnedIp);
  if (pinnedFamily === 0) {
    // The guard always pins an IP; this arm is unreachable unless its
    // contract changes — reject rather than connect to an unvalidated name.
    throw new Error(URL_BLOCKED_MESSAGE);
  }

  // The agent overrides ONLY name resolution. Because the request URL stays
  // the original one, Node sends the original Host header, uses the original
  // hostname for SNI, and verifies the certificate against it — so pinning
  // does not produce a certificate mismatch.
  // `createPinnedLookup` answers Node's `{ all: true }` lookup contract with
  // an array (the bare-address form throws `Invalid IP address: undefined`).
  const httpsAgent = new HttpsAgent({
    lookup: createPinnedLookup(pinnedIp),
  });

  let lastError: unknown;

  // 4. Retry loop: URL_RETRY_COUNT attempts with exponential backoff
  for (let attempt = 0; attempt < URL_RETRY_COUNT; attempt++) {
    try {
      // Wait for backoff before retry (skip on first attempt)
      if (attempt > 0) {
        const delay = URL_RETRY_BACKOFF[attempt - 1] || 1000;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      // 5. axios GET with constraints. The URL is the ORIGINAL one (not the
      //    guard's pinned rebuild) so Host/SNI stay on the real hostname;
      //    `httpsAgent` supplies the validated address. `proxy: false` forces
      //    a direct connection — an environment HTTP(S)_PROXY would otherwise
      //    route around the pinned lookup.
      const response = await axios.get<string>(url, {
        timeout: URL_FETCH_TIMEOUT,
        maxContentLength: URL_MAX_CONTENT_LENGTH,
        maxRedirects: 0,
        responseType: "text",
        headers: {
          "User-Agent": "SimmetricChat/1.0 (URL Ingestion Bot)",
          "Accept": "text/html,application/xhtml+xml",
        },
        signal,
        httpsAgent,
        proxy: false,
      });

      // 6. JSDOM + Readability extraction
      const dom = new JSDOM(response.data, { url });
      const reader = new Readability(dom.window.document);
      const article = reader.parse();

      // 7. Validate extraction — require at least 100 chars of content
      if (!article?.content || article.content.length < 100) {
        throw new Error(
          `Could not extract meaningful content from ${url}. The page may require JavaScript to render. Try pasting the text manually.`
        );
      }

      // 8. Turndown HTML → Markdown conversion
      const turndown = new TurndownService({
        headingStyle: "atx",
        codeBlockStyle: "fenced",
        bulletListMarker: "-",
      });

      let markdown = turndown.turndown(article.content);

      // 9. Truncate if needed (paragraph-boundary for readability)
      if (markdown.length > MAX_MARKDOWN_LENGTH) {
        const truncationMarker = `\n\n[TRUNCATED: Content exceeds 50,000 characters. Original length: ${markdown.length}]`;

        // Find the last paragraph boundary before the limit
        const cutoff = markdown.lastIndexOf("\n\n", MAX_MARKDOWN_LENGTH);
        if (cutoff > 0) {
          markdown = markdown.slice(0, cutoff) + truncationMarker;
        } else {
          // No paragraph boundary found, just hard truncate
          markdown = markdown.slice(0, MAX_MARKDOWN_LENGTH) + truncationMarker;
        }
      }

      // 10. Build and return result
      const result: UrlFetchResult = {
        markdown,
        title: article.title || "Untitled",
        siteName: article.siteName ?? null,
        byline: article.byline ?? null,
        length: markdown.length,
        excerpt: markdown.slice(0, 200),
      };

      // 11. Log success
      logger.debug("[urlFetcher] Successfully fetched URL", {
        url,
        title: result.title,
        length: result.length,
      });

      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      lastError = err;

      // Don't retry if it was a validation error (bad URL scheme, empty content)
      if (
        message.includes("Only HTTPS URLs are supported") ||
        message.includes("Could not extract meaningful content")
      ) {
        throw err;
      }

      // Continue to next retry if attempts remain
    }
  }

  // All retries exhausted
  throw new Error(
    `Could not fetch URL: ${url} after ${URL_RETRY_COUNT} attempts${
      lastError ? `. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}` : ""
    }`
  );
}

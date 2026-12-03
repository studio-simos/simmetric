// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Worker entry for untrusted document parsing (S-251-16, Phase 252).
 *
 * The collector main thread never imports the third-party parsers through the
 * public facade anymore: `parser.ts` delegates to `parserWorkerPool.ts`, which
 * runs this module on a `worker_threads` Worker with a bounded heap and a
 * wall-clock timeout. That Worker — not the advisory ZIP guard — is the real
 * resource boundary for a hostile document.
 *
 * The listener is registered ONLY off the main thread, so importing this module
 * from a unit test on the main thread has no side effects.
 */

import { isMainThread, parentPort, workerData } from "worker_threads";
import {
  parseFileCapped,
  ParserLimitExceededError,
  UnsupportedFileTypeError,
  type OcrMode,
  type ParsedDocument,
} from "./parserCore";

export interface ParseRequest {
  filePath: string;
  originalName: string;
  ocrModel?: string;
  ocrMode?: OcrMode;
}

export type ParseResponse =
  | { ok: true; parsed: ParsedDocument }
  | { ok: false; kind: "limit" | "unsupported" | "failure"; message: string };

/**
 * Run one capped parse and reduce its outcome to a structured, sanitised
 * response. Every error class is mapped: a cap or unsupported-type rejection
 * keeps its (content-free) message; anything else becomes a generic failure
 * with no stack and no path.
 */
export async function handleParseRequest(
  request: ParseRequest,
): Promise<ParseResponse> {
  try {
    const parsed = await parseFileCapped(
      request.filePath,
      request.originalName,
      request.ocrModel,
      request.ocrMode ?? "auto",
    );
    return { ok: true, parsed };
  } catch (err) {
    // Fixed strings only. A cap/unsupported message embeds the document's
    // original name and the measured value — both attacker-controlled — so
    // echoing it across the Worker boundary (and into any log or response) is
    // a log-injection surface. The detailed message stays in parserCore's own
    // log; the main thread only ever sees the class of failure.
    if (err instanceof ParserLimitExceededError) {
      return {
        ok: false,
        kind: "limit",
        message: "document exceeds parser limits",
      };
    }
    if (err instanceof UnsupportedFileTypeError) {
      return { ok: false, kind: "unsupported", message: "unsupported file type" };
    }
    // Generic: never echo an unknown parser's message or stack back to the
    // main thread — it can carry document content or internal paths.
    return {
      ok: false,
      kind: "failure",
      message: "document parsing failed",
    };
  }
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  // Only strings cross the boundary: the request travels via `workerData`, and
  // the pool triggers one parse with a small control message.
  port.on("message", () => {
    const data = (workerData ?? {}) as { request?: ParseRequest };
    const request = data.request;
    if (!request) {
      const failure: ParseResponse = {
        ok: false,
        kind: "failure",
        message: "document parsing failed",
      };
      port.postMessage(failure);
      return;
    }
    void handleParseRequest(request).then((response) => {
      port.postMessage(response);
    });
  });
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 (DLP-01, D-05): crash-safe wrapper around the pattern-aware
 * streaming secret scanner (services/chatMaskingService.ts).
 *
 * A construction, push or flush failure degrades the scanner to `[REDACTED]`
 * output and marks it degraded for the rest of the turn — the degraded scanner
 * NEVER returns raw text and never persists vault entries for placeholders it
 * could not reliably allocate. `onError` receives the failing phase and the
 * raw error so the route can log a metadata-only `stage: "dlp.scanner"` warn.
 */

import {
  createStreamingSecretScanner,
  type ChatSecretEntry,
  type StreamingSecretScanner,
  type StreamingSecretScannerOptions,
} from "./chatMaskingService";

export type SafeStreamingScannerErrorPhase = "create" | "push" | "flush";

type PushResult = ReturnType<StreamingSecretScanner["push"]>;
type FlushResult = ReturnType<StreamingSecretScanner["flush"]>;

export function createSafeStreamingScanner(
  options: StreamingSecretScannerOptions,
  onError: (phase: SafeStreamingScannerErrorPhase, err: unknown) => void,
): StreamingSecretScanner {
  let inner: StreamingSecretScanner | null = null;
  let degraded = false;
  let sawInput = false;
  let pushErrorReported = false;
  let flushErrorReported = false;

  const report = (phase: SafeStreamingScannerErrorPhase, err: unknown): void => {
    try {
      onError(phase, err);
    } catch {
      // A failing error callback must never break the turn.
    }
  };

  const degradedPush = (): PushResult => ({
    safePrefix: "[REDACTED]",
    remaining: "",
    matches: [],
  });

  const degradedFlush = (): FlushResult => ({
    text: sawInput ? "[REDACTED]" : "",
    entries: [],
    matches: [],
  });

  try {
    inner = createStreamingSecretScanner(options);
  } catch (err: unknown) {
    degraded = true;
    report("create", err);
  }

  return {
    push(chunk: string): PushResult {
      if (chunk.length > 0) sawInput = true;
      if (degraded || !inner) return degradedPush();
      try {
        return inner.push(chunk);
      } catch (err: unknown) {
        degraded = true;
        if (!pushErrorReported) {
          pushErrorReported = true;
          report("push", err);
        }
        return degradedPush();
      }
    },
    flush(): FlushResult {
      if (degraded || !inner) return degradedFlush();
      try {
        return inner.flush();
      } catch (err: unknown) {
        degraded = true;
        if (!flushErrorReported) {
          flushErrorReported = true;
          report("flush", err);
        }
        return degradedFlush();
      }
    },
    entries(): ChatSecretEntry[] {
      if (degraded || !inner) return [];
      try {
        return inner.entries();
      } catch {
        return [];
      }
    },
  };
}

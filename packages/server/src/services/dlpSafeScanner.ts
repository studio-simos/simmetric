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
  /**
   * CR-01: entries whose placeholders were reliably emitted by a successful
   * push/flush BEFORE any degradation. Once the scanner degrades, `entries()`
   * returns this snapshot (never `[]`) so the route can still persist the
   * matching vault rows: the already-emitted placeholders stay revealable and
   * never become an unrevealable `[SECRET_N]` without a row. Entries allocated
   * inside the failing operation are excluded (its output is `[REDACTED]`).
   */
  let retainedEntries: ChatSecretEntry[] = [];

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

  /** Read the inner entries, keeping the last reliably-known snapshot on error. */
  const readInnerEntries = (): ChatSecretEntry[] => {
    if (!inner) return retainedEntries;
    try {
      retainedEntries = inner.entries();
    } catch {
      // Keep the previous snapshot — never drop already-emitted placeholders.
    }
    return retainedEntries;
  };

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
      const entriesBefore = readInnerEntries();
      try {
        const result = inner.push(chunk);
        readInnerEntries();
        return result;
      } catch (err: unknown) {
        degraded = true;
        retainedEntries = entriesBefore;
        if (!pushErrorReported) {
          pushErrorReported = true;
          report("push", err);
        }
        return degradedPush();
      }
    },
    flush(): FlushResult {
      if (degraded || !inner) return degradedFlush();
      const entriesBefore = readInnerEntries();
      try {
        const result = inner.flush();
        retainedEntries =
          Array.isArray(result.entries) && result.entries.length > 0
            ? result.entries
            : readInnerEntries();
        return result;
      } catch (err: unknown) {
        degraded = true;
        retainedEntries = entriesBefore;
        if (!flushErrorReported) {
          flushErrorReported = true;
          report("flush", err);
        }
        return degradedFlush();
      }
    },
    entries(): ChatSecretEntry[] {
      if (degraded || !inner) return retainedEntries;
      try {
        retainedEntries = inner.entries();
      } catch {
        degraded = true;
      }
      return retainedEntries;
    },
  };
}

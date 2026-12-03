// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Bounded Worker pool for untrusted document parsing (S-251-16, Phase 252).
 *
 * `parser.ts` delegates every `parseFile` call here. Each job runs on its own
 * `worker_threads` Worker with a bounded heap and a wall-clock timeout, and at
 * most {@link MAX_CONCURRENT_PARSE_WORKERS} Workers exist at once — so N
 * simultaneous uploads cannot multiply the memory ceiling. A Worker failure is
 * always a rejection: there is NO in-process fallback, because a silent
 * degradation would run the hostile parser on the main thread, exactly what the
 * boundary exists to prevent.
 *
 * This module must not import `parserCore.ts` (the in-process implementation):
 * only the facade and the Worker entry may reach it.
 */

import path from "path";
import { Worker, type WorkerOptions, type ResourceLimits } from "worker_threads";
import type { ParseRequest, ParseResponse } from "./parserWorker";

/** Heap ceiling for one parse Worker (old generation). */
export const PARSE_WORKER_MAX_OLD_GENERATION_MB = 1024;
/** Heap ceiling for one parse Worker (young generation). */
export const PARSE_WORKER_MAX_YOUNG_GENERATION_MB = 64;
/** Wall-clock ceiling for one parse job. */
export const PARSE_WORKER_TIMEOUT_MS = 180_000;
/** Maximum number of parse Workers alive at once. */
export const MAX_CONCURRENT_PARSE_WORKERS = 2;
/**
 * Grace period after `worker.terminate()` before the slot is reclaimed
 * anyway. Termination is normally immediate; this cap keeps a never-settling
 * terminate from pinning the semaphore (review finding — availability).
 */
export const PARSE_WORKER_TERMINATE_GRACE_MS = 5_000;
/**
 * Maximum number of jobs that may WAIT for a slot. The queue is bounded so a
 * burst of uploads cannot grow an unbounded waiter list (review finding): a
 * caller over the cap is rejected immediately instead of queuing forever.
 */
export const MAX_QUEUED_PARSE_JOBS = 8;

type ParsedResult = Extract<ParseResponse, { ok: true }>["parsed"];

/**
 * A parse job failed for an isolation reason (timeout, OOM, crash, or the
 * Worker could not be created). The message names a limit, never document
 * content or the Worker's stderr.
 */
export class ParseIsolationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ParseIsolationError";
  }
}

export interface RunParseInWorkerOptions {
  /** Override the Worker script (tests inject synthetic Workers here). */
  workerScript?: string;
  /** Override the Worker execArgv (paired with `workerScript`). */
  execArgv?: string[];
  /** Override the data handed to the Worker (defaults to `{ request }`). */
  workerData?: unknown;
  /** Override the Worker resource limits. */
  resourceLimits?: ResourceLimits;
  /** Override the wall-clock timeout. */
  timeoutMs?: number;
}

/**
 * Choose the Worker entry for the calling module, purely from its filename:
 * `parserWorkerPool.ts` (running under tsx / the test transform) uses the
 * sibling `.ts` entry under tsx; a compiled `parserWorkerPool.js` uses the
 * sibling `.js` entry with no loader. Never branches on `NODE_ENV`.
 */
export function resolveWorkerEntry(callerFilename: string): {
  script: string;
  execArgv: string[];
} {
  const dir = path.dirname(callerFilename);
  if (path.extname(callerFilename) === ".ts") {
    return {
      script: path.join(dir, "parserWorker.ts"),
      execArgv: ["--import", "tsx"],
    };
  }
  return { script: path.join(dir, "parserWorker.js"), execArgv: [] };
}

// ─── Concurrency semaphore ─────────────────────────────────────
//
// `activeWorkers` counts held slots. When a slot is released and a waiter is
// queued, ownership transfers to that waiter and the count is unchanged; that
// way a fresh caller cannot steal the slot in the gap.

let activeWorkers = 0;
const waiters: Array<() => void> = [];

async function acquireSlot(timeoutMs: number): Promise<void> {
  if (activeWorkers < MAX_CONCURRENT_PARSE_WORKERS) {
    activeWorkers += 1;
    return;
  }
  if (waiters.length >= MAX_QUEUED_PARSE_JOBS) {
    throw new ParseIsolationError("parse worker queue is full");
  }
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const onSlot = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    // The acquisition itself has a deadline: a queued request may not wait
    // longer than the parse timeout (review finding).
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      const index = waiters.indexOf(onSlot);
      if (index !== -1) waiters.splice(index, 1);
      reject(
        new ParseIsolationError(
          `parse worker slot not acquired within ${timeoutMs} ms (PARSE_WORKER_TIMEOUT_MS)`,
        ),
      );
    }, timeoutMs);
    waiters.push(onSlot);
  });
}

function releaseSlot(): void {
  const next = waiters.shift();
  if (next) {
    next(); // slot ownership transferred; the count stays the same
    return;
  }
  activeWorkers -= 1;
}

/**
 * Parse one document on a bounded Worker. Resolves with the parsed document or
 * rejects — always, on every failure path — with either the cap/unsupported
 * `Error` (original, content-free message) or a {@link ParseIsolationError}.
 */
export async function runParseInWorker(
  request: ParseRequest,
  options: RunParseInWorkerOptions = {},
): Promise<ParsedResult> {
  const timeoutMs = options.timeoutMs ?? PARSE_WORKER_TIMEOUT_MS;
  // The deadline starts BEFORE the queue: time spent waiting for a slot is
  // part of the caller's budget (review finding).
  const startedAt = Date.now();

  await acquireSlot(timeoutMs);
  return await new Promise<ParsedResult>((resolve, reject) => {
      const entry = options.workerScript
        ? { script: options.workerScript, execArgv: options.execArgv ?? [] }
        : resolveWorkerEntry(__filename);

      const workerOptions: WorkerOptions = {
        workerData: options.workerData ?? { request },
        resourceLimits: options.resourceLimits ?? {
          maxOldGenerationSizeMb: PARSE_WORKER_MAX_OLD_GENERATION_MB,
          maxYoungGenerationSizeMb: PARSE_WORKER_MAX_YOUNG_GENERATION_MB,
        },
      };
      if (entry.execArgv.length > 0) workerOptions.execArgv = entry.execArgv;

      let worker: Worker | undefined;
      let settled = false;
      // The slot is tied to the Worker's LIFETIME, not to settlement: the
      // Worker's own `exit` releases it. `releaseOnce` keeps the normal path
      // and the exit path idempotent (review finding — a Worker that outlives
      // the termination grace keeps its slot, so live memory stays bounded at
      // MAX_CONCURRENT_PARSE_WORKERS × heap).
      let slotReleased = false;
      const releaseOnce = () => {
        if (slotReleased) return;
        slotReleased = true;
        releaseSlot();
      };

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!worker) {
          // Worker could not be created: nothing was ever alive.
          releaseOnce();
          fn();
          return;
        }
        // Terminate, then settle. The wait is BOUNDED: if termination is still
        // pending after the grace, the caller is answered anyway but the slot
        // stays charged until the Worker's 'exit' fires (see releaseOnce above).
        const terminated = worker.terminate().then(
          () => "terminated" as const,
          () => "terminated" as const,
        );
        const grace = new Promise<"grace">((graceResolve) => {
          const graceTimer = setTimeout(
            () => graceResolve("grace"),
            PARSE_WORKER_TERMINATE_GRACE_MS,
          );
          // Do not keep the process alive just to wait out the grace period.
          graceTimer.unref?.();
        });
        void Promise.race([terminated, grace]).then((winner) => {
          if (winner === "terminated") releaseOnce();
          fn();
        });
      };

      try {
        worker = new Worker(entry.script, workerOptions);
      } catch (err) {
        // Fail closed: a Worker we cannot create is a rejection, never a
        // silent in-process parse. No Worker ever existed, so the slot is
        // returned at once.
        settled = true;
        releaseOnce();
        reject(
          new ParseIsolationError("parse worker could not be created", {
            cause: err,
          }),
        );
        return;
      }

      // Lifetime tie: the Worker's exit releases the slot, whichever path
      // settled the caller (normal completion, crash, or a grace expiry that
      // left the Worker still running).
      worker.once("exit", releaseOnce);

      const remainingMs = Math.max(0, timeoutMs - (Date.now() - startedAt));
      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new ParseIsolationError(
              `parse worker timed out after ${timeoutMs} ms (PARSE_WORKER_TIMEOUT_MS)`,
            ),
          ),
        );
      }, remainingMs);

      worker.on("message", (message: ParseResponse) => {
        finish(() => {
          if (!message || typeof message !== "object") {
            reject(
              new ParseIsolationError("parse worker returned an invalid response"),
            );
            return;
          }
          if (message.ok) {
            resolve(message.parsed);
            return;
          }
          // limit / unsupported keep their cap-only message; a generic failure
          // is reduced to a fixed string (the Worker already sanitised it).
          reject(new Error(message.message));
        });
      });

      worker.on("error", (err: Error & { code?: string }) => {
        const outOfMemory =
          err.code === "ERR_WORKER_OUT_OF_MEMORY" ||
          /out of memory/i.test(err.message ?? "");
        finish(() =>
          reject(
            new ParseIsolationError(
              outOfMemory
                ? "parse worker exhausted its memory limit (ERR_WORKER_OUT_OF_MEMORY)"
                : "parse worker failed to run",
              { cause: err },
            ),
          ),
        );
      });

      worker.on("exit", (code: number) => {
        finish(() =>
          reject(
            new ParseIsolationError(
              `parse worker exited without a result (code ${code})`,
            ),
          ),
        );
      });

      // Trigger the parse. The request itself crossed via `workerData`.
      worker.postMessage({ type: "parse" });
  });
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Bounded parse Worker — S-251-16 (Phase 252).
 *
 * Three blocks, no network:
 *   1. the pool, with synthetic Workers written as plain JS in a temp dir and
 *      injected via `options.workerScript` — round-trip, timeout, OOM and the
 *      concurrency ceiling;
 *   2. `handleParseRequest`, imported in-process with pdf-parse mocked — it
 *      reduces a cap rejection to a fixed string and sanitises an unknown
 *      error;
 *   3. the `parseFile` facade, with the pool mocked — it delegates every
 *      argument and returns the pool's result.
 */

import fs from "fs";
import os from "os";
import path from "path";

// Mock env so the transitive logger import does not hit process.exit.
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_PORT: 3210,
    COLLECTOR_URL: "http://localhost:3210",
    SERVER_URL: "http://localhost:3000",
    EMBEDDING_PROVIDER: "ollama",
    EMBEDDING_MODEL: "nomic-embed-text-v2-moe:latest",
    OLLAMA_BASE_URL: "http://localhost:11434",
    VECTOR_DB_PROVIDER: "lancedb",
    STORAGE_PATH: "./storage",
    COLLECTOR_SECRET: "test-secret-for-unit-tests",
  })),
  clearEnvCache: jest.fn(),
}));

// pdf-parse: each test declares the page count / error the parser produces.
const mockPdfParse = jest.fn();
jest.mock("pdf-parse", () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockPdfParse(...args),
}));

jest.mock("officeparser", () => ({
  parseOfficeFileAsync: jest.fn(),
}));

// Wrap the real pool so block 3 can stub a single call while block 1 still
// exercises the real implementation.
jest.mock("../services/parserWorkerPool", () => {
  const actual = jest.requireActual("../services/parserWorkerPool");
  return {
    ...actual,
    runParseInWorker: jest.fn((...args: unknown[]) =>
      (actual.runParseInWorker as (...a: unknown[]) => unknown)(...args),
    ),
  };
});

import {
  runParseInWorker,
  ParseIsolationError,
  MAX_CONCURRENT_PARSE_WORKERS,
  MAX_QUEUED_PARSE_JOBS,
} from "../services/parserWorkerPool";
import { handleParseRequest } from "../services/parserWorker";
import { parseFile } from "../services/parser";
import { MAX_PDF_PAGES } from "../services/parserCore";

// ─── Synthetic Worker sources ──────────────────────────────────

const ROUNDTRIP_WORKER = `
const { parentPort, workerData } = require("worker_threads");
parentPort.on("message", () => {
  const req = (workerData && workerData.request) || {};
  parentPort.postMessage({
    ok: true,
    parsed: { text: String(req.originalName), metadata: { source: String(req.originalName) } },
  });
});
`;

const SPIN_WORKER = `
const { parentPort } = require("worker_threads");
parentPort.on("message", () => {
  for (;;) {}
});
`;

const SLOW_WORKER = `
const { parentPort } = require("worker_threads");
parentPort.on("message", () => {
  // Never answers: the job is ended by its timeout.
});
`;

const OOM_WORKER = `
const { parentPort } = require("worker_threads");
parentPort.on("message", () => {
  const hog = [];
  for (;;) hog.push("x".repeat(1024 * 1024));
});
`;

const CONCURRENCY_WORKER = `
const { parentPort, workerData } = require("worker_threads");
const flags = new Int32Array(workerData.sab);
function bumpMax(active) {
  let current;
  do {
    current = Atomics.load(flags, 1);
  } while (
    active > current &&
    Atomics.compareExchange(flags, 1, current, active) !== current
  );
}
parentPort.on("message", () => {
  const active = Atomics.add(flags, 0, 1) + 1;
  bumpMax(active);
  setTimeout(() => {
    Atomics.sub(flags, 0, 1);
    parentPort.postMessage({ ok: true, parsed: { text: "done", metadata: { source: "done" } } });
  }, 400);
});
`;

describe("parse worker pool (S-251-16)", () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parse-worker-"));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  function writeWorker(name: string, source: string): string {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, source);
    return file;
  }

  it("round-trips a parsed payload from a synthetic worker", async () => {
    const script = writeWorker("roundtrip.js", ROUNDTRIP_WORKER);

    const result = await runParseInWorker(
      { filePath: "/does/not/matter", originalName: "hello.txt" },
      { workerScript: script },
    );

    expect(result.text).toBe("hello.txt");
    expect(result.metadata.source).toBe("hello.txt");
  });

  it("times out an unresponsive worker and rejects", async () => {
    const script = writeWorker("spin.js", SPIN_WORKER);

    await expect(
      runParseInWorker(
        { filePath: "/x", originalName: "x.pdf" },
        { workerScript: script, timeoutMs: 300 },
      ),
    ).rejects.toThrow(/timed out|PARSE_WORKER_TIMEOUT_MS/);
  }, 20000);

  it("maps an out-of-memory crash to a ParseIsolationError before the timeout", async () => {
    const script = writeWorker("oom.js", OOM_WORKER);

    let caught: unknown;
    try {
      await runParseInWorker(
        { filePath: "/x", originalName: "x.pdf" },
        {
          workerScript: script,
          resourceLimits: { maxOldGenerationSizeMb: 8, maxYoungGenerationSizeMb: 4 },
          // CI exports NODE_OPTIONS=--max-old-space-size=4096, and that flag is
          // inherited by workers and wins over resourceLimits: the worker then
          // allocates against 4GB, never OOMs, and the pool reports a timeout.
          // A command-line V8 flag (execArgv) outranks NODE_OPTIONS, so the
          // heap is genuinely 8MB here whatever the ambient environment says.
          execArgv: ["--max-old-space-size=8"],
          timeoutMs: 15000,
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ParseIsolationError);
    // OOM is reported as a memory/exit failure, not as a timeout.
    expect((caught as Error).message).not.toMatch(/timed out/);
  }, 30000);

  it("never runs more than MAX_CONCURRENT_PARSE_WORKERS at once", async () => {
    const script = writeWorker("concurrency.js", CONCURRENCY_WORKER);
    const sab = new SharedArrayBuffer(8);
    const flags = new Int32Array(sab);
    const request = { filePath: "/x", originalName: "x.pdf" };

    await Promise.all(
      [0, 1, 2].map(() =>
        runParseInWorker(request, {
          workerScript: script,
          workerData: { request, sab },
          timeoutMs: 20000,
        }),
      ),
    );

    expect(Atomics.load(flags, 1)).toBe(MAX_CONCURRENT_PARSE_WORKERS);
  }, 30000);

  it("rejects immediately once the waiter queue is full", async () => {
    const script = writeWorker("slow-queue.js", SLOW_WORKER);
    const request = { filePath: "/x", originalName: "x.pdf" };
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < MAX_CONCURRENT_PARSE_WORKERS; i++) {
      pending.push(
        runParseInWorker(request, { workerScript: script, timeoutMs: 500 }),
      );
    }
    for (let i = 0; i < MAX_QUEUED_PARSE_JOBS; i++) {
      pending.push(
        runParseInWorker(request, { workerScript: script, timeoutMs: 500 }),
      );
    }

    await expect(
      runParseInWorker(request, { workerScript: script, timeoutMs: 500 }),
    ).rejects.toThrow(/queue is full/);

    await Promise.allSettled(pending);
  }, 30000);

  it("bounds the wait for a slot by the parse timeout", async () => {
    const script = writeWorker("slow-wait.js", SLOW_WORKER);
    const request = { filePath: "/x", originalName: "x.pdf" };
    const occupiers = [0, 1].map(() =>
      runParseInWorker(request, { workerScript: script, timeoutMs: 400 }),
    );

    // The queued job's own deadline is 100 ms; it may not wait for the
    // occupiers' 400 ms budget.
    await expect(
      runParseInWorker(request, { workerScript: script, timeoutMs: 100 }),
    ).rejects.toThrow(/slot not acquired/);

    await Promise.allSettled(occupiers);
  }, 30000);
});

describe("handleParseRequest (in-process entry)", () => {
  let tmpDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parse-entry-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writePdf(name: string): string {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, "%PDF-1.7 truncated fixture");
    return file;
  }

  it("reduces a cap rejection to a fixed string, never echoing the file name or cap value", async () => {
    mockPdfParse.mockResolvedValue({ numpages: MAX_PDF_PAGES + 1, text: "body" });
    const file = writePdf("too-long.pdf");

    const response = await handleParseRequest({
      filePath: file,
      originalName: "too-long.pdf",
    });

    expect(response.ok).toBe(false);
    if (response.ok) throw new Error("expected a rejection");
    expect(response.kind).toBe("limit");
    expect(response.message).toBe("document exceeds parser limits");
    expect(response.message).not.toMatch(/MAX_PDF_PAGES|too-long/);
  });

  it("sanitises an unknown parser error to a generic message", async () => {
    mockPdfParse.mockRejectedValue(
      new Error("secret internal /srv/path: raw document content"),
    );
    const file = writePdf("broken.pdf");

    const response = await handleParseRequest({
      filePath: file,
      originalName: "broken.pdf",
    });

    expect(response).toEqual({
      ok: false,
      kind: "failure",
      message: "document parsing failed",
    });
    expect(JSON.stringify(response)).not.toContain("secret");
  });
});

describe("parseFile facade", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("delegates every argument to the worker pool and returns its result", async () => {
    const parsed = { text: "hi", metadata: { source: "a.pdf" } };
    (runParseInWorker as jest.Mock).mockResolvedValueOnce(parsed);

    const result = await parseFile("/tmp/a.pdf", "a.pdf", "model", "vision");

    expect(runParseInWorker).toHaveBeenCalledWith({
      filePath: "/tmp/a.pdf",
      originalName: "a.pdf",
      ocrModel: "model",
      ocrMode: "vision",
    });
    expect(result).toBe(parsed);
  });
});

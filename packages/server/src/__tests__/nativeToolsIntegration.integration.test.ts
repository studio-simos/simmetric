// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * RUNBOOK (Phase 204-03 D-05, revised by quick 261027-l19) — how to actually
 * run this suite locally:
 *
 *   # DEFAULT (no external backend): 3 skipped / 3 total, exits 0.
 *   npx jest --config jest.config.integration.js --forceExit \
 *     src/__tests__/nativeToolsIntegration.integration.test.ts
 *
 *   # OPT-IN ollama arm: reachable daemon + the model already pulled.
 *   RUN_OLLAMA_INTEGRATION=1 OLLAMA_BASE_URL=http://localhost:11434 \
 *   npx jest --config jest.config.integration.js --forceExit \
 *     src/__tests__/nativeToolsIntegration.integration.test.ts
 *
 * - The ollama gate is the EXPLICIT opt-in `RUN_OLLAMA_INTEGRATION=1` AND
 *   `OLLAMA_BASE_URL`. Bare presence of `OLLAMA_BASE_URL` is NOT an opt-in:
 *   the root `.env` (loaded by `config/env.ts`) sets it on every developer
 *   box, while `.env.test` intentionally does not — a presence-only gate
 *   silently turned this suite into a real external call locally.
 * - Opted in without a daemon or without the model → FAST FAILURE inside the
 *   bounded 30s `client.list()` probe, with the `ollama pull qwen2.5:3b`
 *   remediation. The suite cannot occupy a worker past ~50s.
 * - Do NOT "fix" the `env.ts` OLLAMA_BASE_URL default (`http://ollama:11434`):
 *   it is compose-shaped by design and dead-DNS only for host-side processes,
 *   so pass the override at the command line.
 */

/**
 * External-backend audit (quick 261027-l19, 2026-10-27) — this is the only
 * server integration suite that reaches a real external backend:
 *  - `ocrReliability.integration.test.ts` is the compliant reference: a bounded
 *    `client.list()` probe (`PROBE_TIMEOUT_MS` = 30s) plus `pending(reason)`
 *    per fixture test, so its skips are explicit and it never hangs a worker.
 *  - `archiveLocalLLMOnlyPropagation`, `system` and `crossTenant` only use
 *    Ollama URLs/`providerType` as stored config or probe inputs — they make
 *    no real LLM call.
 *  - No `src/__tests__/*.integration.test.ts` constructs an S3/MinIO client or
 *    performs another outbound fetch (grep for `S3Client`/`MinIO`/`@aws-sdk`
 *    and for a bare `fetch(` returns no match).
 *  - The OpenAI/Anthropic arms below stay key-gated (explicit API keys that
 *    neither `.env.test` nor CI supplies) and are out of this increment.
 */

/**
 * Phase 95-04 (D-06) — Native function calling integration tests per reliable
 * model.
 *
 * These tests call REAL provider wire formats (not mocked) with skip-conditional
 * strategy for CI-friendliness. Each suite skips unless explicitly enabled:
 *  - Ollama qwen2.5  → requires RUN_OLLAMA_INTEGRATION=1 AND OLLAMA_BASE_URL
 *  - OpenAI          → requires OPENAI_API_KEY
 *  - Anthropic       → requires ANTHROPIC_API_KEY
 *
 * Assertions per D-06: (a) `streamResult.toolCall` is not null, (b)
 * `toolCall.toolName === "rag_search"`, (c) `toolCall.toolInput.query`
 * contains the sent query substring. The tests do NOT assert the RAG result
 * (that is covered by existing RAG tests) — focus is on the native function
 * calling dispatch path.
 *
 * This file matches the `*.integration.test.ts` pattern in
 * `jest.config.integration.js` (real PostgreSQL + per-file worker DB). The
 * provider API keys and OLLAMA_BASE_URL are read from `process.env` directly
 * — they may be in `.env.test` OR the test environment. If absent, the suite
 * skips.
 */
import "./helpers/setupEnv";
import { streamLLM, buildProviderTools, type ChatMessageEntry } from "../agent/llmStreaming";
import { getOllamaClient } from "../services/ollamaClient";
import { clearEnvCache } from "../config/env";
import type { ProviderConfig } from "@simmetric-chat/shared";

const OLLAMA_MODEL = "qwen2.5:3b";
/** Bounds the pre-flight `client.list()` probe — never a real generate call. */
const OLLAMA_PROBE_TIMEOUT_MS = 30000;
/**
 * Bounds ONE real chat request. ollama-js has no timeout of its own and
 * `getEnv().LLM_TIMEOUT` defaults to 0 (no timeout), so both the client's
 * fetch (`timeoutMs`) and the caller signal are pinned to this budget.
 */
const OLLAMA_CALL_TIMEOUT_MS = 45000;

const ollamaBaseUrl = process.env.OLLAMA_BASE_URL ?? "";
// Explicit opt-in: bare OLLAMA_BASE_URL presence is not a request for a real
// external call (the root `.env` sets it on every developer box, and this file
// imports `./helpers/setupEnv` while `env.ts` loads the root `.env`).
const ollamaAvailable =
  process.env.RUN_OLLAMA_INTEGRATION === "1" && ollamaBaseUrl !== "";
const openaiAvailable = !!process.env.OPENAI_API_KEY;
const anthropicAvailable = !!process.env.ANTHROPIC_API_KEY;

const SKILLS = [
  {
    name: "rag_search",
    description: "Search the knowledge base for relevant documents by query.",
    // Phase 95-05 (G-95-7/G-95-8 closure): declare the query property in the
    // inputSchema so buildProviderTools emits a parameters/input_schema that
    // OpenAI gpt-4o-mini and Anthropic claude-sonnet-4-5 can populate against
    // (instead of emitting empty {} arguments).
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The search query" },
      },
      required: ["query"],
    },
  },
];

const MESSAGES: ChatMessageEntry[] = [
  { role: "system", content: "You are a helpful assistant. Use the rag_search tool to find documents when asked to search." },
  { role: "user", content: "Search the knowledge base for information about quantum computing." },
];

const QUERY_SUBSTRING = "quantum";

const TIMEOUT_MS = 60000;

function assertToolCall(
  result: { toolCall: { toolName: string; toolInput: Record<string, unknown> } | null },
): void {
  expect(result.toolCall).not.toBeNull();
  expect(result.toolCall!.toolName).toBe("rag_search");
  const query = result.toolCall!.toolInput.query;
  expect(typeof query).toBe("string");
  expect(query as string).toEqual(expect.stringContaining(QUERY_SUBSTRING));
}

(ollamaAvailable ? describe : describe.skip)("nativeTools integration — Ollama qwen2.5", () => {
  // Bounded availability probe (ocrReliability.integration.test.ts pattern —
  // explicit reason, never a silent `return`). `client.list()` is not
  // privacy-ledger instrumented (only chat/generate/embed are), and the 30s
  // timeout bounds the connect/read, so an unreachable host fails inside the
  // hook instead of hanging the worker.
  beforeAll(async () => {
    // The suite is opt-in, i.e. asked for a REAL call: pin the client-side
    // timeout (the cached env still carries LLM_TIMEOUT=0 → timeoutMs 0, i.e.
    // no bound at all). `clearEnvCache()` makes the next getEnv() re-parse it.
    process.env.LLM_TIMEOUT = String(OLLAMA_CALL_TIMEOUT_MS);
    clearEnvCache();

    const remediation =
      `\`ollama pull ${OLLAMA_MODEL}\` and make sure the daemon is running at ` +
      `${ollamaBaseUrl} (unset RUN_OLLAMA_INTEGRATION to skip this arm instead).`;
    try {
      const client = getOllamaClient(ollamaBaseUrl, { timeoutMs: OLLAMA_PROBE_TIMEOUT_MS });
      const listed = await client.list();
      const names = (listed.models ?? []).map((m) => m.name ?? m.model ?? "");
      if (!names.includes(OLLAMA_MODEL)) {
        throw new Error(
          `[nativeToolsIntegration] model "${OLLAMA_MODEL}" is not available on ` +
            `${ollamaBaseUrl} (${names.length} models listed) — ${remediation}`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[nativeToolsIntegration] ollama availability probe FAILED for base URL ` +
          `${ollamaBaseUrl} and model "${OLLAMA_MODEL}" — ${message}. ` +
          `Remediation: ${remediation} Setting RUN_OLLAMA_INTEGRATION=1 is what asks for this check.`,
        { cause: err },
      );
    }
  }, OLLAMA_PROBE_TIMEOUT_MS + 5000);

  it("emits valid native tool_calls for rag_search query", async () => {
    const config: ProviderConfig = {
      type: "ollama",
      baseUrl: ollamaBaseUrl,
      apiKey: null,
      model: OLLAMA_MODEL,
      temperature: 0.7,
      nativeToolsReliable: true,
    };
    const tools = buildProviderTools("ollama", SKILLS);
    // The signal alone cannot bound the initial `client.chat()`: the ollama
    // parser attaches the caller signal only AFTER that promise resolves. The
    // bounded client built above (timeoutMs = OLLAMA_CALL_TIMEOUT_MS) is what
    // caps the request; the signal bounds stream consumption.
    const result = await streamLLM(
      MESSAGES,
      config,
      () => {},
      AbortSignal.timeout(OLLAMA_CALL_TIMEOUT_MS),
      tools,
    );
    assertToolCall(result);
  }, OLLAMA_CALL_TIMEOUT_MS + 5000);
});

(openaiAvailable ? describe : describe.skip)("nativeTools integration — OpenAI gpt-4o-mini", () => {
  it("emits valid native tool_calls for rag_search query", async () => {
    const config: ProviderConfig = {
      type: "openai",
      baseUrl: "https://api.openai.com",
      apiKey: process.env.OPENAI_API_KEY!,
      model: "gpt-4o-mini",
      temperature: 0.7,
      nativeToolsReliable: true,
    };
    const tools = buildProviderTools("openai", SKILLS);
    const result = await streamLLM(MESSAGES, config, () => {}, undefined, tools);
    assertToolCall(result);
  }, TIMEOUT_MS);
});

(anthropicAvailable ? describe : describe.skip)("nativeTools integration — Anthropic claude-sonnet-4-5", () => {
  it("emits valid native tool_calls for rag_search query", async () => {
    const config: ProviderConfig = {
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: process.env.ANTHROPIC_API_KEY!,
      // Phase 95-05 (G-95-8 secondary defect): replace the retired
      // claude-3-5-sonnet model id (Anthropic 404 not_found_error) with the
      // current available model on the test key. Configurable via
      // ANTHROPIC_MODEL env var so operators can target a different model
      // without code changes.
      model: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5-20250929",
      temperature: 0.7,
      nativeToolsReliable: true,
    };
    const tools = buildProviderTools("anthropic", SKILLS);
    const result = await streamLLM(MESSAGES, config, () => {}, undefined, tools);
    assertToolCall(result);
  }, TIMEOUT_MS);
});
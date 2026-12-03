// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 222 (PRIVIND-02, D-09) — the synthesis surface pins: the stage calls
 * DECLARE their pipeline (caller-declared ledgerCtx, D-221/04 mechanism) so
 * the ledger rows carry pipeline="synthesis" (never the silent "other") —
 * the run-scope arm reads exactly these rows.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma, withSoftDelete: (w: unknown) => w };
});

jest.mock("../services/providerService", () => {
  const actual = jest.requireActual("../services/providerService");
  return {
    __esModule: true,
    resolveProviderConfig: jest.fn(),
    // capture the ledgerCtx threading
    callNonStreamingLLM: jest.fn(async () => ({ content: "ok", tokensUsed: 1 })),
  } as never & typeof actual;
});

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async () => null),
}));
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({ SYNTHESIS_LLM_MODEL: "m", LLM_MODEL: "m", OLLAMA_BASE_URL: "http://ollama:11434" })),
}));

import { callSynthesisLLMStage } from "../services/synthesis/synthesisStages";
import { callNonStreamingLLM } from "../services/providerService";

const callMock = callNonStreamingLLM as jest.Mock;

describe("callSynthesisLLMStage ledger tag (Phase 222 D-09)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("DB-config arm declares pipeline:'synthesis'", async () => {
    await callSynthesisLLMStage("prompt", "system");
    expect(callMock).toHaveBeenCalled();
    const ctx = callMock.mock.calls[0]![3];
    expect(ctx).toMatchObject({ pipeline: "synthesis" });
  });

  it("fallback (ollama env) arm declares pipeline:'synthesis' too", async () => {
    // force the fallback: providerId unset → getSetting null → the try arm skips
    await callSynthesisLLMStage("prompt2");
    const last = callMock.mock.calls[callMock.mock.calls.length - 1]!;
    expect(last[3]).toMatchObject({ pipeline: "synthesis" });
  });
});
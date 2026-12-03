// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 218 — provider preset catalog contract pins.
 *
 * Pins the LM Studio preset in its container-first shape (Phase 218, D-03):
 * the seed upserts these fields into ProviderPreset on the next seed run, so
 * the CONSTANT is the source of truth for the catalog contract.
 */
import { PROVIDER_PRESETS } from "../constants/providerPresets";

describe("PROVIDER_PRESETS — lm-studio container-first preset (Phase 218)", () => {
  const lmStudio = PROVIDER_PRESETS.find((p) => p.id === "lm-studio")!;

  it("exists exactly once in the catalog (in-place update — no duplicate preset)", () => {
    expect(PROVIDER_PRESETS.filter((p) => p.id === "lm-studio")).toHaveLength(1);
  });

  it("carries the container-first baseUrl and locked D-04 fields", () => {
    expect(lmStudio.baseUrl).toBe("http://llmster:1234/v1");
    expect(lmStudio.authMethod).toBe("none");
    expect(lmStudio.defaultModel).toBeNull();
    expect(lmStudio.category).toBe("Local");
    expect(lmStudio.type).toBe("openai");
    expect(lmStudio.requiresOAuth).toBe(false);
    expect(lmStudio.nativeToolsReliable).toBe(false);
    expect(lmStudio.docsUrl).toBe("https://lmstudio.ai/docs/developer/openai-compat");
  });

  it("names the container + lms model flow (PROV-02 pointer)", () => {
    expect(lmStudio.description).toContain("llmster");
    expect(lmStudio.description).toContain("lms");
    expect(lmStudio.description).toContain("http://llmster:1234/v1");
  });

  it("keeps the local/no-auth classification distinct from the bearer cloud presets", () => {
    const bearerPresets = PROVIDER_PRESETS.filter(
      (p) => p.type === "openai" && p.authMethod === "bearer",
    );
    expect(bearerPresets.length).toBeGreaterThan(0);
    expect(bearerPresets.some((p) => p.id === "lm-studio")).toBe(false);
  });
});

/**
 * Phase 257 (PROV-01, D-01/D-02) — the verification contract on the constant.
 *
 * The per-entry fields are asserted as an INVARIANT SHAPE, never as literal
 * values: 257-02 may legitimately promote `deepseek` to `method: "probe"` with
 * the endpoint it probed and the run date, and this contract must stay green
 * in both legitimate outcomes (D-03).
 */
describe("Phase 257 — verification contract", () => {
  it("declares `supported` and `verification` on every preset", () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(typeof preset.supported).toBe("boolean");
      expect(Object.prototype.hasOwnProperty.call(preset, "verification")).toBe(true);
    }
  });

  it("deepseek carries a dated, sourced verification of the documented shape", () => {
    const deepseek = PROVIDER_PRESETS.find((p) => p.id === "deepseek")!;
    const verification = deepseek.verification;
    expect(verification).not.toBeNull();
    if (verification === null) return;
    expect(verification.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(verification.date))).toBe(false);
    expect(verification.source.startsWith("https://")).toBe(true);
    expect(["probe", "doc"]).toContain(verification.method);
  });
});

/**
 * Phase 257 (PROV-01/02/06) — the catalog truth contract.
 *
 * The constant is `as const`, so its element type is a union of literal object
 * types; this test reads it through a widened view instead of narrowing every
 * branch. The entries are the DATA contract: these assertions are allowed to be
 * RED until the catalog is corrected, and they pin only values that RESEARCH
 * verified (no credential-dependent `method` beyond the two keyless presets).
 */
type CatalogPreset = {
  id: string;
  name: string;
  type: string;
  baseUrl: string | null;
  defaultModel: string | null;
  authMethod: string;
  docsUrl: string;
  requiresOAuth: boolean;
  category: string;
  description: string;
  supported: boolean;
  verification: { date: string; source: string; method: "probe" | "doc" } | null;
};

const CATALOG: readonly CatalogPreset[] = PROVIDER_PRESETS;

function presetById(id: string): CatalogPreset {
  const preset = CATALOG.find((p) => p.id === id);
  if (!preset) throw new Error(`missing provider preset: ${id}`);
  return preset;
}

describe("Phase 257 — catalog truth (PROV-01/02/06)", () => {
  it("gives every preset a first-party dated verification and a boolean supported flag", () => {
    for (const preset of CATALOG) {
      expect(typeof preset.supported).toBe("boolean");
      expect(preset.verification).not.toBeNull();
      if (preset.verification === null) continue;
      expect(preset.verification.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(preset.verification.date))).toBe(false);
      expect(preset.verification.source.startsWith("https://")).toBe(true);
      expect(["probe", "doc"]).toContain(preset.verification.method);
    }
  });

  it("exposes exactly one OpenCode preset with the verified shape", () => {
    expect(CATALOG.filter((p) => p.id === "opencode")).toHaveLength(1);
    const opencode = presetById("opencode");
    expect(opencode.name).toBe("OpenCode");
    expect(opencode.type).toBe("openai");
    expect(opencode.baseUrl).toBe("https://opencode.ai/inference/openai/v1");
    expect(opencode.docsUrl).toBe("https://opencode.ai/docs/console/api/inference/");
    expect(opencode.defaultModel).toBe("deepseek-v4.1-flash");
    expect(opencode.requiresOAuth).toBe(false);
    expect(opencode.description).toContain("only inside the OpenCode client");
    expect(opencode.description).toContain("not covered");
  });

  it("pins the deterministic keyless probes to the endpoint their type actually calls", () => {
    expect(presetById("opencode").verification).toEqual({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      source: "https://opencode.ai/inference/openai/v1/models",
      method: "probe",
    });
    expect(presetById("nvidia-nim").verification).toEqual({
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      source: "https://integrate.api.nvidia.com/v1/models",
      method: "probe",
    });
  });

  it("retires the four superseded slugs and keeps eighteen presets", () => {
    const ids = CATALOG.map((p) => p.id);
    for (const retired of ["opencode-go", "opencode-zen", "qwen-oauth", "xai-grok-oauth"]) {
      expect(ids).not.toContain(retired);
    }
    expect(CATALOG).toHaveLength(18);
  });

  it("marks only the three declared presets unsupported", () => {
    expect(presetById("openai-codex").supported).toBe(false);
    expect(presetById("nous-portal").supported).toBe(false);
    expect(presetById("copilot-acp").supported).toBe(false);
    expect(presetById("github-copilot").supported).toBe(true);
  });

  it("pins the targeted correctness fixes", () => {
    const gemini = presetById("gemini");
    expect(gemini.authMethod).toBe("x-api-key");
    expect(gemini.baseUrl).not.toContain("v1beta");
    expect(gemini.defaultModel).toBe("gemini-3.8-flash");

    const xiaomi = presetById("xiaomi-mimo");
    expect(xiaomi.type).toBe("openai");
    expect(xiaomi.baseUrl).toBe("https://api.xiaomimimo.com/v1");
    expect(xiaomi.defaultModel?.startsWith("mimo-v2.6")).toBe(true);

    expect(presetById("minimax").baseUrl).toBe("https://api.minimax.io/v1");
    expect(presetById("minimax-china").baseUrl).toBe("https://api.minimax.cn/v1");
    expect(presetById("minimax").baseUrl).not.toBe(presetById("minimax-china").baseUrl);

    expect(presetById("zai-glm").baseUrl).toBe("https://open.bigmodel.cn/api/paas/v4");
    expect(presetById("zai-glm").defaultModel).toBe("glm-5.3");
  });

  it("never uses a free-tier model as a default", () => {
    for (const preset of CATALOG) {
      expect(preset.defaultModel?.endsWith("-free") ?? false).toBe(false);
    }
  });
});

/**
 * Phase 258 (PROV-04, D-11) — the `uncensuredai` preset contract.
 *
 * The verification is asserted as a SHAPE, never as the literal `method`:
 * the phase closes with `method: "doc"` because no live discovery ran without
 * a key, but promoting it to `"probe"` after a real `UNCENSURED_API_KEY` run is
 * a legitimate end-of-phase outcome (258-06 `<human-check>`). Pinning `doc`
 * would make the promotion look like a regression.
 */
describe("Phase 258 — uncensuredai preset (PROV-04, D-11)", () => {
  it("exists exactly once in the catalog", () => {
    expect(CATALOG.filter((p) => p.id === "uncensuredai")).toHaveLength(1);
  });

  it("carries the verified OpenAI-compatible shape", () => {
    const preset = presetById("uncensuredai");
    expect(preset.name).toBe("UncensuredAI");
    expect(preset.type).toBe("openai");
    expect(preset.baseUrl).toBe("https://uncensuredai.com/v1");
    expect(preset.defaultModel).toBeNull();
    expect(preset.authMethod).toBe("bearer");
    expect(preset.docsUrl).toBe("https://uncensuredai.com/en/api");
    expect(preset.requiresOAuth).toBe(false);
    expect(preset.category).toBe("OpenAI-compatible");
    expect(preset.supported).toBe(true);
    expect(preset.description).toContain("OpenAI-compatible");
    expect(preset.description).toContain("https://uncensuredai.com/en/api");
  });

  it("declares a dated, sourced verification of the documented shape", () => {
    const verification = presetById("uncensuredai").verification;
    expect(verification).not.toBeNull();
    if (verification === null) return;
    expect(verification.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(verification.date))).toBe(false);
    expect(verification.source.startsWith("https://")).toBe(true);
    expect(["probe", "doc"]).toContain(verification.method);
  });
});
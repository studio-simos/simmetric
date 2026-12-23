// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 280 (DLP-01, D-01/D-02/D-03) — dedicated DLP analysis model service
 * battery.
 *
 * Pins the single cloud/local predicate, the fail-safe global setting parser
 * and reader, the automatic local Ollama resolver, the exact explicit resolver
 * (with fail-closed cloud opt-in), the deterministic provider ordering, the
 * option listing and the admin read state.
 */
import "./helpers/setupEnv";

const mockGetSetting = jest.fn();
const mockFindMany = jest.fn();
const mockDecrypt = jest.fn((value: string) => `decrypted:${value}`);
const mockIsImageEgressBlocked = jest.fn(() => false);
const mockLoggerWarn = jest.fn();

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    provider: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
    },
  },
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
}));

jest.mock("../services/encryptionService", () => ({
  encrypt: jest.fn((value: string) => `encrypted:${value}`),
  decrypt: (...args: unknown[]) => mockDecrypt(...(args as [string])),
}));

jest.mock("../services/images/egressGuard", () => ({
  isImageEgressBlocked: (...args: unknown[]) => mockIsImageEgressBlocked(...args),
}));

import {
  DLP_MODEL_KEY,
  classifyDlpModelCloud,
  parseDlpModelSetting,
  readStoredDlpModelSetting,
} from "../services/dlpModelService";

const AUTO_SETTING = { providerId: "", model: "", allowCloud: false };

describe("classifyDlpModelCloud (D-03 single predicate)", () => {
  it("classifies a local ollama model on a local URL as local", () => {
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://localhost:11434")).toBe(false);
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://ollama:11434")).toBe(false);
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://192.168.1.10:11434")).toBe(false);
  });

  it("classifies an ollama :cloud model as cloud even on a local URL", () => {
    expect(classifyDlpModelCloud("ollama", "qwen3:cloud", "http://localhost:11434")).toBe(true);
  });

  it("classifies an ollama model with a non-local baseUrl as cloud", () => {
    expect(classifyDlpModelCloud("ollama", "llama3.2", "https://ollama.example.com:11434")).toBe(true);
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://8.8.8.8:11434")).toBe(true);
  });

  it("classifies openai/anthropic/gemini providers as cloud even with a local URL", () => {
    expect(classifyDlpModelCloud("openai", "gpt-4o", "http://localhost:8080")).toBe(true);
    expect(classifyDlpModelCloud("anthropic", "claude-sonnet", "http://127.0.0.1:8080")).toBe(true);
    expect(classifyDlpModelCloud("gemini", "gemini-pro", "http://ollama:11434")).toBe(true);
  });

  it("treats a generic provider type as cloud (callers pass its effective concrete type)", () => {
    expect(classifyDlpModelCloud("generic", "local-model", "http://localhost:11434")).toBe(true);
  });
});

describe("parseDlpModelSetting", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsImageEgressBlocked.mockReturnValue(false);
  });

  it("maps undefined, null, empty and whitespace to the automatic sentinel without warning", () => {
    expect(parseDlpModelSetting(undefined)).toEqual(AUTO_SETTING);
    expect(parseDlpModelSetting(null)).toEqual(AUTO_SETTING);
    expect(parseDlpModelSetting("")).toEqual(AUTO_SETTING);
    expect(parseDlpModelSetting("   ")).toEqual(AUTO_SETTING);
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it("maps malformed JSON to the automatic sentinel and warns with the key name only", () => {
    expect(parseDlpModelSetting('{"providerId":')).toEqual(AUTO_SETTING);
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    expect(mockLoggerWarn.mock.calls[0]?.[1]).toEqual({ key: DLP_MODEL_KEY });
    expect(JSON.stringify(mockLoggerWarn.mock.calls[0])).not.toContain("providerId");
  });

  it("maps schema-invalid values to the automatic sentinel and warns with the key name only", () => {
    const missingAllowCloud = JSON.stringify({ providerId: "p1", model: "m1" });
    const unknownKey = JSON.stringify({ providerId: "", model: "", allowCloud: false, extra: 1 });
    const partial = JSON.stringify({ providerId: "p1", model: "", allowCloud: false });
    const autoWithAllow = JSON.stringify({ providerId: "", model: "", allowCloud: true });

    expect(parseDlpModelSetting(missingAllowCloud)).toEqual(AUTO_SETTING);
    expect(parseDlpModelSetting(unknownKey)).toEqual(AUTO_SETTING);
    expect(parseDlpModelSetting(partial)).toEqual(AUTO_SETTING);
    expect(parseDlpModelSetting(autoWithAllow)).toEqual(AUTO_SETTING);
    expect(mockLoggerWarn).toHaveBeenCalledTimes(4);
    for (const call of mockLoggerWarn.mock.calls) {
      expect(call[1]).toEqual({ key: DLP_MODEL_KEY });
    }
  });

  it("parses a valid explicit setting", () => {
    const raw = JSON.stringify({ providerId: "prov-1", model: "gpt-4o", allowCloud: true });
    expect(parseDlpModelSetting(raw)).toEqual({
      providerId: "prov-1",
      model: "gpt-4o",
      allowCloud: true,
    });
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it("treats a stored automatic object as the automatic sentinel", () => {
    const raw = JSON.stringify(AUTO_SETTING);
    expect(parseDlpModelSetting(raw)).toEqual(AUTO_SETTING);
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });
});

describe("readStoredDlpModelSetting", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsImageEgressBlocked.mockReturnValue(false);
  });

  it("reads through getSetting(DLP_MODEL) and maps the empty value to automatic", async () => {
    mockGetSetting.mockResolvedValue({ key: DLP_MODEL_KEY, value: "", readOnly: false });
    await expect(readStoredDlpModelSetting()).resolves.toEqual(AUTO_SETTING);
    expect(mockGetSetting).toHaveBeenCalledWith(DLP_MODEL_KEY);
  });

  it("returns an explicit stored setting", async () => {
    mockGetSetting.mockResolvedValue({
      key: DLP_MODEL_KEY,
      value: JSON.stringify({ providerId: "prov-1", model: "llama3.2", allowCloud: false }),
      readOnly: false,
    });
    await expect(readStoredDlpModelSetting()).resolves.toEqual({
      providerId: "prov-1",
      model: "llama3.2",
      allowCloud: false,
    });
  });

  it("resolves to automatic and warns with the key name when the read throws", async () => {
    mockGetSetting.mockRejectedValue(new Error("db down"));
    await expect(readStoredDlpModelSetting()).resolves.toEqual(AUTO_SETTING);
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.any(String),
      { key: DLP_MODEL_KEY },
    );
  });
});

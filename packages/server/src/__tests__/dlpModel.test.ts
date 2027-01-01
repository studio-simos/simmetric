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
const mockResolveProviderConfig = jest.fn();

jest.mock("../services/providerService", () => {
  const actual = jest.requireActual<typeof import("../services/providerService")>(
    "../services/providerService",
  );
  return {
    effectiveProviderType: actual.effectiveProviderType,
    resolveOllamaUrl: actual.resolveOllamaUrl,
    resolveProviderConfig: (...args: unknown[]) => mockResolveProviderConfig(...args),
  };
});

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
  isImageEgressBlocked: () => mockIsImageEgressBlocked(),
}));

import {
  DLP_MODEL_KEY,
  classifyDlpModelCloud,
  parseDlpModelSetting,
  readStoredDlpModelSetting,
  resolveAutoDlpModel,
  resolveDlpModelConfig,
  resolveDlpModelSelection,
  listDlpModelOptions,
  resolveDlpModelState,
} from "../services/dlpModelService";

const AUTO_SETTING = { providerId: "", model: "", allowCloud: false };

describe("classifyDlpModelCloud (D-03 single predicate)", () => {
  it("classifies a local ollama model on a local URL as local", () => {
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://localhost:11434")).toBe(false);
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://ollama:11434")).toBe(false);
    expect(classifyDlpModelCloud("ollama", "llama3.2", "http://192.168.1.10:11434")).toBe(false);
  });

  it("classifies an ollama :cloud/-cloud model as cloud even on a local URL", () => {
    expect(classifyDlpModelCloud("ollama", "qwen3:cloud", "http://localhost:11434")).toBe(true);
    expect(classifyDlpModelCloud("ollama", "deepseek-v4.1-flash:1017-cloud", "http://localhost:11434")).toBe(true);
    expect(classifyDlpModelCloud("ollama", "gpt-oss:120b-cloud", "http://ollama:11434")).toBe(true);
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

const DEFAULT_ORG = "00000000-0000-0000-0000-000000000000";

function makeModel(overrides: Record<string, unknown> = {}) {
  return {
    name: "llama3.2",
    displayName: null,
    isEnabled: true,
    isAvailable: true,
    isImage: false,
    isOcr: false,
    isEmbedding: false,
    isDefault: false,
    temperature: null,
    maxTokens: null,
    ...overrides,
  };
}

function makeProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: "prov-ollama-local",
    name: "Ollama Local",
    type: "ollama",
    endpointType: null,
    kind: "text",
    baseUrl: "http://localhost:11434",
    apiKey: null,
    organizationId: DEFAULT_ORG,
    isEnabled: true,
    isDefault: false,
    models: [makeModel()],
    ...overrides,
  };
}

function storedSetting(setting: { providerId: string; model: string; allowCloud: boolean }) {
  mockGetSetting.mockResolvedValue({
    key: DLP_MODEL_KEY,
    value: JSON.stringify(setting),
    readOnly: false,
  });
}

describe("resolveAutoDlpModel (D-02 automatic local Ollama)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDecrypt.mockImplementation((value: string) => `decrypted:${value}`);
    mockGetSetting.mockResolvedValue({ key: DLP_MODEL_KEY, value: "", readOnly: false });
  });

  it("loads enabled text providers inside the tenant bypass with deterministic query ordering", async () => {
    mockFindMany.mockResolvedValue([makeProvider()]);
    await resolveAutoDlpModel();

    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { isEnabled: true, kind: { not: "image" } },
      include: {
        models: {
          where: {
            isEnabled: true,
            isAvailable: true,
            isImage: false,
            isOcr: false,
            isEmbedding: false,
          },
          orderBy: [{ isDefault: "desc" }, { name: "asc" }],
        },
      },
      orderBy: [
        { isDefault: "desc" },
        { organizationId: "asc" },
        { name: "asc" },
      ],
    });
  });

  it("picks the deterministic local Ollama model (provider isDefault desc, organizationId asc, name asc; model isDefault desc, name asc)", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "ollama-default",
        name: "Zed",
        organizationId: "zzz",
        isDefault: true,
        models: [
          makeModel({ name: "qwen3:cloud", isDefault: true }),
          makeModel({ name: "zeta" }),
          makeModel({ name: "alpha", isDefault: true }),
        ],
      }),
      makeProvider({
        id: "openai-default",
        name: "OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        isDefault: true,
        models: [makeModel({ name: "gpt-4o", isDefault: true })],
      }),
      makeProvider({
        id: "ollama-org-b",
        name: "B",
        organizationId: "bbb",
        models: [makeModel({ name: "m-b" })],
      }),
    ]);

    const resolved = await resolveAutoDlpModel();

    expect(resolved).not.toBeNull();
    expect(resolved?.providerId).toBe("ollama-default");
    expect(resolved?.model).toBe("alpha");
    expect(resolved?.cloud).toBe(false);
    expect(resolved?.providerConfig).toMatchObject({
      providerId: "ollama-default",
      type: "ollama",
      baseUrl: "http://localhost:11434",
      apiKey: null,
      model: "alpha",
      displayName: null,
      temperature: 0,
      isLocal: true,
    });
    expect(resolved?.providerConfig.maxTokens).toBeUndefined();
  });

  it("breaks ties by organizationId asc then name asc when no provider is default", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({ id: "org-a-name-b", name: "B", organizationId: "aaa" }),
      makeProvider({ id: "org-b-name-a", name: "A", organizationId: "bbb" }),
      makeProvider({ id: "org-a-name-a", name: "A", organizationId: "aaa" }),
    ]);

    const resolved = await resolveAutoDlpModel();
    expect(resolved?.providerId).toBe("org-a-name-a");
  });

  it("resolves an empty stored setting through resolveDlpModelConfig to the local default", async () => {
    mockFindMany.mockResolvedValue([makeProvider()]);
    const resolved = await resolveDlpModelConfig();
    expect(resolved?.providerId).toBe("prov-ollama-local");
    expect(resolved?.model).toBe("llama3.2");
    expect(resolved?.cloud).toBe(false);
  });

  it("never picks a :cloud model, a remote Ollama baseUrl, or a non-Ollama provider and warns once", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "cloud-only",
        models: [makeModel({ name: "qwen3:cloud" })],
      }),
      makeProvider({
        id: "remote-ollama",
        baseUrl: "https://ollama.example.com",
        models: [makeModel({ name: "llama3.2" })],
      }),
      makeProvider({
        id: "openai",
        type: "openai",
        baseUrl: "https://api.openai.com",
        isDefault: true,
        models: [makeModel({ name: "gpt-4o" })],
      }),
    ]);

    await expect(resolveDlpModelConfig()).resolves.toBeNull();
    await expect(resolveDlpModelConfig()).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), { key: DLP_MODEL_KEY });
  });

  it.each([null, 4])(
    "leaves providerConfig.maxTokens undefined for an automatic model row with maxTokens %p",
    async (cap) => {
      mockFindMany.mockResolvedValue([makeProvider({ models: [makeModel({ maxTokens: cap })] })]);
      const resolved = await resolveAutoDlpModel();
      expect(resolved?.providerConfig.maxTokens).toBeUndefined();
    },
  );
});

describe("resolveDlpModelSelection / resolveDlpModelConfig (D-02/D-03/D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDecrypt.mockImplementation((value: string) => `decrypted:${value}`);
    mockGetSetting.mockResolvedValue({ key: DLP_MODEL_KEY, value: "", readOnly: false });
  });

  it("resolves an explicit local Ollama target exactly with a decrypted apiKey", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-ollama",
        apiKey: "enc-key",
        models: [
          makeModel({
            name: "llama3.2",
            displayName: "Llama 3.2",
            temperature: 0.2,
          }),
        ],
      }),
    ]);
    storedSetting({ providerId: "prov-ollama", model: "llama3.2", allowCloud: false });

    const resolved = await resolveDlpModelConfig();
    expect(resolved).toMatchObject({
      providerId: "prov-ollama",
      model: "llama3.2",
      cloud: false,
    });
    expect(resolved?.providerConfig).toMatchObject({
      providerId: "prov-ollama",
      type: "ollama",
      baseUrl: "http://localhost:11434",
      apiKey: "decrypted:enc-key",
      model: "llama3.2",
      displayName: "Llama 3.2",
      temperature: 0.2,
      isLocal: true,
    });
    expect(resolved?.providerConfig.maxTokens).toBeUndefined();
  });

  it("fails closed when a stored cloud target has allowCloud false", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-openai",
        type: "openai",
        baseUrl: "https://api.openai.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
    ]);
    storedSetting({ providerId: "prov-openai", model: "gpt-4o", allowCloud: false });

    await expect(resolveDlpModelConfig()).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.stringContaining("not opted in"),
      { key: DLP_MODEL_KEY },
    );
  });

  it("resolves a cloud target with allowCloud true, classifying it cloud and non-local", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-openai",
        type: "openai",
        baseUrl: "https://api.openai.com",
        apiKey: "enc-openai",
        models: [makeModel({ name: "gpt-4o", maxTokens: 4 })],
      }),
    ]);
    storedSetting({ providerId: "prov-openai", model: "gpt-4o", allowCloud: true });

    const resolved = await resolveDlpModelConfig();
    expect(resolved).toMatchObject({
      providerId: "prov-openai",
      model: "gpt-4o",
      cloud: true,
    });
    expect(resolved?.providerConfig).toMatchObject({
      providerId: "prov-openai",
      type: "openai",
      baseUrl: "https://api.openai.com",
      apiKey: "decrypted:enc-openai",
      model: "gpt-4o",
      isLocal: false,
    });
    expect(resolved?.providerConfig.maxTokens).toBeUndefined();
  });

  it("resolveDlpModelSelection ignores allowCloud (write-route classification)", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-openai",
        type: "openai",
        baseUrl: "https://api.openai.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
    ]);

    const resolved = await resolveDlpModelSelection("prov-openai", "gpt-4o");
    expect(resolved).not.toBeNull();
    expect(resolved?.cloud).toBe(true);
  });

  it("returns null and warns when the provider is unknown or disabled or image-kind", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({ id: "disabled-provider", isEnabled: false }),
      makeProvider({ id: "image-provider", kind: "image" }),
      makeProvider({ id: "enabled-provider" }),
    ]);

    await expect(resolveDlpModelSelection("unknown", "llama3.2")).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
      providerId: "unknown",
    });

    mockLoggerWarn.mockClear();
    await expect(resolveDlpModelSelection("disabled-provider", "llama3.2")).resolves.toBeNull();
    await expect(resolveDlpModelSelection("image-provider", "llama3.2")).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
      providerId: "disabled-provider",
    });
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
      providerId: "image-provider",
    });
  });

  it("returns null and warns when the model is unknown, disabled, unavailable, image, OCR or embedding", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-1",
        models: [
          makeModel({ name: "disabled", isEnabled: false }),
          makeModel({ name: "unavailable", isAvailable: false }),
          makeModel({ name: "image", isImage: true }),
          makeModel({ name: "ocr", isOcr: true }),
          makeModel({ name: "embedding", isEmbedding: true }),
        ],
      }),
    ]);

    for (const model of ["missing", "disabled", "unavailable", "image", "ocr", "embedding"]) {
      await expect(resolveDlpModelSelection("prov-1", model)).resolves.toBeNull();
    }
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
      providerId: "prov-1",
      model: "missing",
    });
  });

  it("returns null and warns for a generic provider without endpointType, and resolves its concrete type when set", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({ id: "generic-missing", type: "generic", endpointType: null }),
      makeProvider({
        id: "generic-openai",
        type: "generic",
        endpointType: "openai",
        baseUrl: "https://api.example.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
    ]);

    await expect(resolveDlpModelSelection("generic-missing", "llama3.2")).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
      providerId: "generic-missing",
    });

    const resolved = await resolveDlpModelSelection("generic-openai", "gpt-4o");
    expect(resolved?.cloud).toBe(true);
    expect(resolved?.providerConfig.type).toBe("openai");
    expect(resolved?.providerConfig.isLocal).toBe(false);
  });

  it("returns null and warns when decrypting the provider apiKey throws", async () => {
    mockDecrypt.mockImplementationOnce(() => {
      throw new Error("bad ciphertext");
    });
    mockFindMany.mockResolvedValue([
      makeProvider({ id: "prov-1", apiKey: "broken" }),
    ]);

    await expect(resolveDlpModelSelection("prov-1", "llama3.2")).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
      providerId: "prov-1",
    });
  });

  it.each([null, 4])(
    "leaves providerConfig.maxTokens undefined for an explicit non-Ollama model row with maxTokens %p",
    async (cap) => {
      mockFindMany.mockResolvedValue([
        makeProvider({
          id: "prov-openai",
          type: "openai",
          baseUrl: "https://api.openai.com",
          models: [makeModel({ name: "gpt-4o", maxTokens: cap })],
        }),
      ]);
      storedSetting({ providerId: "prov-openai", model: "gpt-4o", allowCloud: true });
      const resolved = await resolveDlpModelConfig();
      expect(resolved?.providerConfig.maxTokens).toBeUndefined();
    },
  );

  it("never selects the chat-default non-Ollama provider for an empty setting and never calls resolveProviderConfig", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "openai-chat-default",
        type: "openai",
        baseUrl: "https://api.openai.com",
        isDefault: true,
        models: [makeModel({ name: "gpt-4o", isDefault: true })],
      }),
    ]);

    await expect(resolveDlpModelConfig()).resolves.toBeNull();
    expect(mockResolveProviderConfig).not.toHaveBeenCalled();
  });

  it("resolveDlpModelConfig catches a failing provider read and warns with the key name", async () => {
    mockFindMany.mockRejectedValue(new Error("db down"));

    await expect(resolveDlpModelConfig()).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
    });
  });
});

describe("listDlpModelOptions and resolveDlpModelState (D-03/D-05)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDecrypt.mockImplementation((value: string) => `decrypted:${value}`);
    mockIsImageEgressBlocked.mockReturnValue(false);
    mockGetSetting.mockResolvedValue({ key: DLP_MODEL_KEY, value: "", readOnly: false });
  });

  it("classifies every option server-side in deterministic provider/model order", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "p-openai",
        name: "D OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
      makeProvider({
        id: "p-cloud",
        name: "B Cloud",
        models: [makeModel({ name: "qwen3:cloud" })],
      }),
      makeProvider({
        id: "p-remote",
        name: "C Remote",
        baseUrl: "https://ollama.example.com",
        models: [makeModel({ name: "llama3.2" })],
      }),
      makeProvider({
        id: "p-local",
        name: "A Local",
        models: [makeModel({ name: "llama3.2" })],
      }),
    ]);

    const options = await listDlpModelOptions();

    expect(options).toEqual([
      {
        providerId: "p-local",
        providerName: "A Local",
        providerType: "ollama",
        model: "llama3.2",
        displayName: null,
        cloud: false,
      },
      {
        providerId: "p-cloud",
        providerName: "B Cloud",
        providerType: "ollama",
        model: "qwen3:cloud",
        displayName: null,
        cloud: true,
      },
      {
        providerId: "p-remote",
        providerName: "C Remote",
        providerType: "ollama",
        model: "llama3.2",
        displayName: null,
        cloud: true,
      },
      {
        providerId: "p-openai",
        providerName: "D OpenAI",
        providerType: "openai",
        model: "gpt-4o",
        displayName: null,
        cloud: true,
      },
    ]);
  });

  it("orders models within a provider by isDefault desc then name asc", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({
        models: [
          makeModel({ name: "zeta" }),
          makeModel({ name: "beta", isDefault: true }),
          makeModel({ name: "alpha", isDefault: true }),
        ],
      }),
    ]);

    const options = await listDlpModelOptions();
    expect(options.map((option) => option.model)).toEqual(["alpha", "beta", "zeta"]);
  });

  it("skips a generic provider without endpointType without failing the listing", async () => {
    mockFindMany.mockResolvedValue([
      makeProvider({ id: "p-generic-broken", name: "0 Broken Generic", type: "generic", endpointType: null }),
      makeProvider({
        id: "p-generic-openai",
        name: "1 Generic OpenAI",
        type: "generic",
        endpointType: "openai",
        baseUrl: "https://api.example.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
      makeProvider({ id: "p-ollama", name: "2 Local", models: [makeModel({ name: "llama3.2" })] }),
    ]);

    const options = await listDlpModelOptions();
    expect(options.map((option) => option.providerId)).toEqual([
      "p-generic-openai",
      "p-ollama",
    ]);
    expect(options[0]).toMatchObject({ providerType: "openai", cloud: true });
    expect(options[1]).toMatchObject({ providerType: "ollama", cloud: false });
  });

  it("returns the automatic setting, resolved local target, egress flag and options for an empty row", async () => {
    mockFindMany.mockResolvedValue([makeProvider()]);

    const state = await resolveDlpModelState();

    expect(state).toEqual({
      setting: AUTO_SETTING,
      resolved: {
        providerId: "prov-ollama-local",
        model: "llama3.2",
        cloud: false,
      },
      egressBlocked: false,
      models: [
        {
          providerId: "prov-ollama-local",
          providerName: "Ollama Local",
          providerType: "ollama",
          model: "llama3.2",
          displayName: null,
          cloud: false,
        },
      ],
    });
  });

  it("drives egressBlocked through isImageEgressBlocked for an explicit cloud target", async () => {
    mockIsImageEgressBlocked.mockReturnValue(true);
    storedSetting({ providerId: "prov-openai", model: "gpt-4o", allowCloud: true });
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-openai",
        name: "OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
    ]);

    const state = await resolveDlpModelState();

    expect(state.setting).toEqual({
      providerId: "prov-openai",
      model: "gpt-4o",
      allowCloud: true,
    });
    expect(state.resolved).toEqual({
      providerId: "prov-openai",
      model: "gpt-4o",
      cloud: true,
    });
    expect(state.egressBlocked).toBe(true);
    expect(state.models).toHaveLength(1);
    expect(state.models[0]?.cloud).toBe(true);
    expect(mockIsImageEgressBlocked).toHaveBeenCalled();
  });

  it("reports resolved null for a stored cloud target without opt-in while still listing options", async () => {
    storedSetting({ providerId: "prov-openai", model: "gpt-4o", allowCloud: false });
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-openai",
        name: "OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        models: [makeModel({ name: "gpt-4o" })],
      }),
    ]);

    const state = await resolveDlpModelState();
    expect(state.resolved).toBeNull();
    expect(state.models).toHaveLength(1);
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.stringContaining("not opted in"),
      { key: DLP_MODEL_KEY },
    );
  });

  it("rejects resolveDlpModelState on a failing provider read while resolveDlpModelConfig returns null and warns", async () => {
    mockFindMany.mockRejectedValue(new Error("db down"));

    await expect(resolveDlpModelState()).rejects.toThrow("db down");

    mockLoggerWarn.mockClear();
    await expect(resolveDlpModelConfig()).resolves.toBeNull();
    expect(mockLoggerWarn).toHaveBeenCalledWith(expect.any(String), {
      key: DLP_MODEL_KEY,
    });
  });
});

describe("CR-01 — effective destination classification", () => {
  const ORIGINAL_OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDecrypt.mockImplementation((value: string) => `decrypted:${value}`);
    mockIsImageEgressBlocked.mockReturnValue(false);
    mockGetSetting.mockResolvedValue({ key: DLP_MODEL_KEY, value: "", readOnly: false });
    mockFindMany.mockResolvedValue([
      makeProvider({
        id: "prov-placeholder",
        baseUrl: "http://ollama:11434",
        models: [makeModel({ name: "llama3.2" })],
      }),
    ]);
  });

  afterEach(() => {
    if (ORIGINAL_OLLAMA_BASE_URL === undefined) {
      delete process.env.OLLAMA_BASE_URL;
    } else {
      process.env.OLLAMA_BASE_URL = ORIGINAL_OLLAMA_BASE_URL;
    }
  });

  it("classifies a placeholder resolving to a remote OLLAMA_BASE_URL as cloud", async () => {
    process.env.OLLAMA_BASE_URL = "https://ollama.example.com:11434";

    await expect(resolveAutoDlpModel()).resolves.toBeNull();

    const selection = await resolveDlpModelSelection("prov-placeholder", "llama3.2");
    expect(selection).toMatchObject({ cloud: true });
    expect(selection?.providerConfig).toMatchObject({
      type: "ollama",
      baseUrl: "https://ollama.example.com:11434",
      isLocal: false,
    });

    const options = await listDlpModelOptions();
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      providerId: "prov-placeholder",
      model: "llama3.2",
      cloud: true,
    });

    storedSetting({ providerId: "prov-placeholder", model: "llama3.2", allowCloud: false });
    await expect(resolveDlpModelConfig()).resolves.toBeNull();
  });

  it("keeps local classification when the resolved placeholder destination is local", async () => {
    process.env.OLLAMA_BASE_URL = "http://localhost:11434";

    const selection = await resolveDlpModelSelection("prov-placeholder", "llama3.2");
    expect(selection).toMatchObject({ cloud: false });
    expect(selection?.providerConfig).toMatchObject({
      type: "ollama",
      baseUrl: "http://localhost:11434",
      isLocal: true,
    });

    const options = await listDlpModelOptions();
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({ cloud: false });

    const auto = await resolveAutoDlpModel();
    expect(auto?.cloud).toBe(false);
    expect(auto?.providerConfig.isLocal).toBe(true);
  });
});

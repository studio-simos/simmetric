// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  dlpModelSettingValue,
  normalizeDlpModelEcho,
  normalizeDlpModelOption,
  normalizeDlpModelSetting,
  normalizeDlpModelState,
  normalizeDlpModelTarget,
  parseStoredDlpModel,
} from "@/lib/dlp-model-normalize";

const AUTO = { providerId: "", model: "", allowCloud: false } as const;
const EXPLICIT = { providerId: "p1", model: "llama3", allowCloud: false } as const;
const CLOUD_SETTING = { providerId: "p2", model: "gpt-4o", allowCloud: true } as const;
const LOCAL_TARGET = { providerId: "p1", model: "llama3", cloud: false } as const;
const CLOUD_TARGET = { providerId: "p2", model: "gpt-4o", cloud: true } as const;
const OPTION = {
  providerId: "p1",
  providerName: "Local Ollama",
  providerType: "ollama",
  model: "llama3",
  displayName: "Llama 3",
  cloud: false,
} as const;

describe("parseStoredDlpModel", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
    ["whitespace", "   "],
    ["malformed JSON", "{not json"],
    ["unknown key", JSON.stringify({ ...AUTO, extra: true })],
    ["partial", JSON.stringify({ providerId: "p1" })],
    ["mixed empty/non-empty", JSON.stringify({ providerId: "", model: "llama3", allowCloud: false })],
    ["auto with allowCloud", JSON.stringify({ ...AUTO, allowCloud: true })],
    ["non-object", JSON.stringify("llama3")],
  ])("falls back to the automatic sentinel (%s)", (_label, input) => {
    expect(parseStoredDlpModel(input)).toEqual(AUTO);
  });

  it("accepts a valid explicit JSON value", () => {
    expect(parseStoredDlpModel(JSON.stringify(EXPLICIT))).toEqual(EXPLICIT);
    expect(parseStoredDlpModel(JSON.stringify(CLOUD_SETTING))).toEqual(CLOUD_SETTING);
  });

  it("accepts an auto setting serialized as JSON", () => {
    expect(parseStoredDlpModel(JSON.stringify(AUTO))).toEqual(AUTO);
  });
});

describe("normalizeDlpModelSetting", () => {
  it("accepts the automatic sentinel", () => {
    expect(normalizeDlpModelSetting(AUTO)).toEqual(AUTO);
  });

  it("accepts explicit local and cloud settings", () => {
    expect(normalizeDlpModelSetting(EXPLICIT)).toEqual(EXPLICIT);
    expect(normalizeDlpModelSetting(CLOUD_SETTING)).toEqual(CLOUD_SETTING);
  });

  it.each([
    ["mixed empty providerId", { providerId: "", model: "llama3", allowCloud: false }],
    ["mixed empty model", { providerId: "p1", model: "", allowCloud: false }],
    ["auto with allowCloud true", { providerId: "", model: "", allowCloud: true }],
    ["unknown key", { ...EXPLICIT, extra: true }],
    ["missing key", { providerId: "p1", model: "llama3" }],
    ["non-string providerId", { providerId: 1, model: "llama3", allowCloud: false }],
    ["non-boolean allowCloud", { providerId: "p1", model: "llama3", allowCloud: "false" }],
    ["null", null],
    ["array", []],
  ])("rejects %s", (_label, input) => {
    expect(normalizeDlpModelSetting(input)).toBeNull();
  });
});

describe("normalizeDlpModelTarget", () => {
  it("accepts local and cloud targets", () => {
    expect(normalizeDlpModelTarget(LOCAL_TARGET)).toEqual(LOCAL_TARGET);
    expect(normalizeDlpModelTarget(CLOUD_TARGET)).toEqual(CLOUD_TARGET);
  });

  it.each([
    ["empty providerId", { providerId: "", model: "llama3", cloud: false }],
    ["empty model", { providerId: "p1", model: "", cloud: false }],
    ["non-boolean cloud", { providerId: "p1", model: "llama3", cloud: "false" }],
    ["unknown key", { ...LOCAL_TARGET, extra: true }],
    ["missing cloud", { providerId: "p1", model: "llama3" }],
    ["null", null],
  ])("rejects %s", (_label, input) => {
    expect(normalizeDlpModelTarget(input)).toBeNull();
  });
});

describe("normalizeDlpModelOption", () => {
  it("accepts an option with a string displayName", () => {
    expect(normalizeDlpModelOption(OPTION)).toEqual(OPTION);
  });

  it("accepts a null displayName and a cloud option", () => {
    const cloudOption = {
      ...OPTION,
      providerId: "p2",
      providerName: "OpenAI",
      providerType: "openai",
      model: "gpt-4o",
      displayName: null,
      cloud: true,
    };
    expect(normalizeDlpModelOption(cloudOption)).toEqual(cloudOption);
  });

  it.each([
    ["empty providerId", { ...OPTION, providerId: "" }],
    ["empty model", { ...OPTION, model: "" }],
    ["non-string providerName", { ...OPTION, providerName: 1 }],
    ["non-string providerType", { ...OPTION, providerType: 1 }],
    ["number displayName", { ...OPTION, displayName: 1 }],
    ["non-boolean cloud", { ...OPTION, cloud: "no" }],
    ["unknown key", { ...OPTION, extra: true }],
    ["missing key", { providerId: "p1", model: "llama3", cloud: false }],
    ["null", null],
  ])("rejects %s", (_label, input) => {
    expect(normalizeDlpModelOption(input)).toBeNull();
  });
});

describe("normalizeDlpModelEcho", () => {
  const echo = {
    setting: EXPLICIT,
    resolved: LOCAL_TARGET,
    egressBlocked: false,
  };

  it("accepts a valid echo with a resolved target", () => {
    expect(normalizeDlpModelEcho(echo)).toEqual(echo);
  });

  it("accepts a null resolved target", () => {
    expect(normalizeDlpModelEcho({ ...echo, resolved: null })).toEqual({
      ...echo,
      resolved: null,
    });
  });

  it.each([
    ["extra key", { ...echo, extra: true }],
    ["missing field", { setting: EXPLICIT, resolved: LOCAL_TARGET }],
    ["null setting", { setting: null, resolved: LOCAL_TARGET, egressBlocked: false }],
    ["malformed setting", { ...echo, setting: { providerId: "p1", model: "", allowCloud: false } }],
    ["malformed resolved", { ...echo, resolved: { providerId: "p1", model: "llama3" } }],
    ["non-boolean egressBlocked", { ...echo, egressBlocked: "false" }],
    ["null", null],
  ])("rejects %s", (_label, input) => {
    expect(normalizeDlpModelEcho(input)).toBeNull();
  });
});

describe("normalizeDlpModelState", () => {
  const cloudOption = {
    ...OPTION,
    providerId: "p2",
    providerName: "OpenAI",
    providerType: "openai",
    model: "gpt-4o",
    displayName: null,
    cloud: true,
  };
  const state = {
    setting: AUTO,
    resolved: LOCAL_TARGET,
    egressBlocked: false,
    models: [OPTION, cloudOption],
  };

  it("accepts a valid state with mixed local and cloud options", () => {
    expect(normalizeDlpModelState(state)).toEqual(state);
  });

  it("accepts an empty options list", () => {
    expect(normalizeDlpModelState({ ...state, models: [] })).toEqual({ ...state, models: [] });
  });

  it.each([
    ["extra key", { ...state, extra: true }],
    ["missing models", { setting: AUTO, resolved: LOCAL_TARGET, egressBlocked: false }],
    ["non-array models", { ...state, models: "none" }],
    ["null option entry", { ...state, models: [OPTION, null] }],
    ["malformed option entry", { ...state, models: [{ providerId: "p1" }] }],
    ["malformed setting", { ...state, setting: { providerId: "p1", model: "", allowCloud: false } }],
    ["non-boolean egressBlocked", { ...state, egressBlocked: 1 }],
    ["null", null],
  ])("rejects %s", (_label, input) => {
    expect(normalizeDlpModelState(input)).toBeNull();
  });
});

describe("dlpModelSettingValue", () => {
  it("serializes the automatic sentinel as the empty string", () => {
    expect(dlpModelSettingValue(AUTO)).toBe("");
  });

  it("serializes an explicit setting as JSON", () => {
    expect(dlpModelSettingValue(EXPLICIT)).toBe(JSON.stringify(EXPLICIT));
    expect(dlpModelSettingValue(CLOUD_SETTING)).toBe(JSON.stringify(CLOUD_SETTING));
  });
});

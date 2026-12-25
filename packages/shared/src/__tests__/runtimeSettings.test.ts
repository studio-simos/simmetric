// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-03, D-04) — pins the 12 promoted runtime keys:
 * configKeySchema membership, CONFIG_DEFAULTS "" sentinel, shared validators
 * and the typed resolvers' defaults / floors / fallbacks.
 */
import { configKeySchema } from "../schemas/config.schema";
import {
  RUNTIME_SETTING_DEFAULTS,
  RUNTIME_SETTING_KEYS,
  RUNTIME_SETTING_VALIDATORS,
  isRuntimeSettingKey,
  resolveAllowWebSearch,
  resolveChatMaxConcurrentPerUser,
  resolveCollectorIngestTimeoutMs,
  resolveConnectorPollIntervalMs,
  resolveLlmTimeout,
  resolveOcrNumCtx,
  resolveOcrNumPredict,
  resolveOcrTimeout,
  resolveOpenrouterBaseUrl,
  resolveOpenrouterModel,
  resolvePrivacyLedgerRetentionDays,
  resolveWikiEmbedTimeoutMs,
  validateRuntimeSettingValue,
  type RuntimeSettingKey,
} from "../schemas/runtimeSettings.schema";
import { CONFIG_DEFAULTS } from "../constants/permissions";

describe("Phase 282 runtimeSettings — promoted key contract", () => {
  it("exposes exactly the 12 promoted keys", () => {
    expect([...RUNTIME_SETTING_KEYS]).toEqual([
      "LLM_TIMEOUT",
      "CHAT_MAX_CONCURRENT_PER_USER",
      "OCR_TIMEOUT",
      "OCR_NUM_PREDICT",
      "OCR_NUM_CTX",
      "PRIVACY_LEDGER_RETENTION_DAYS",
      "COLLECTOR_INGEST_TIMEOUT_MS",
      "WIKI_EMBED_TIMEOUT_MS",
      "CONNECTOR_POLL_INTERVAL_MS",
      "ALLOW_WEB_SEARCH",
      "OPENROUTER_BASE_URL",
      "OPENROUTER_MODEL",
    ]);
    expect(RUNTIME_SETTING_KEYS.length).toBe(12);
  });

  it("accepts every promoted key in configKeySchema", () => {
    for (const key of RUNTIME_SETTING_KEYS) {
      expect(configKeySchema.safeParse(key).success).toBe(true);
    }
  });

  it("seeds CONFIG_DEFAULTS with the empty-string sentinel for every promoted key", () => {
    for (const key of RUNTIME_SETTING_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(CONFIG_DEFAULTS, key)).toBe(
        true,
      );
      expect(CONFIG_DEFAULTS[key]).toBe("");
    }
  });

  it("isRuntimeSettingKey narrows only the promoted set", () => {
    for (const key of RUNTIME_SETTING_KEYS) {
      expect(isRuntimeSettingKey(key)).toBe(true);
    }
    expect(isRuntimeSettingKey("NOT_A_RUNTIME_KEY")).toBe(false);
    expect(isRuntimeSettingKey("llm_timeout")).toBe(false);
  });

  it("every promoted key has a validator and publishes its default string", () => {
    for (const key of RUNTIME_SETTING_KEYS) {
      expect(RUNTIME_SETTING_VALIDATORS[key]).toBeDefined();
      expect(typeof RUNTIME_SETTING_DEFAULTS[key]).toBe("string");
    }
    expect(RUNTIME_SETTING_DEFAULTS).toEqual({
      LLM_TIMEOUT: "0",
      CHAT_MAX_CONCURRENT_PER_USER: "5",
      OCR_TIMEOUT: "600000",
      OCR_NUM_PREDICT: "8192",
      OCR_NUM_CTX: "0",
      PRIVACY_LEDGER_RETENTION_DAYS: "30",
      COLLECTOR_INGEST_TIMEOUT_MS: "",
      WIKI_EMBED_TIMEOUT_MS: "1800000",
      CONNECTOR_POLL_INTERVAL_MS: "3000",
      ALLOW_WEB_SEARCH: "false",
      OPENROUTER_BASE_URL: "https://openrouter.ai/api",
      OPENROUTER_MODEL: "",
    });
  });

  it("validateRuntimeSettingValue accepts the empty sentinel and valid values", () => {
    expect(validateRuntimeSettingValue("LLM_TIMEOUT", "")).toBe(true);
    expect(validateRuntimeSettingValue("LLM_TIMEOUT", "0.5")).toBe(true);
    expect(validateRuntimeSettingValue("LLM_TIMEOUT", "5000")).toBe(true);
    expect(validateRuntimeSettingValue("CHAT_MAX_CONCURRENT_PER_USER", "1")).toBe(
      true,
    );
    expect(validateRuntimeSettingValue("OCR_NUM_PREDICT", "256")).toBe(true);
    expect(validateRuntimeSettingValue("OCR_NUM_CTX", "0")).toBe(true);
    expect(
      validateRuntimeSettingValue("PRIVACY_LEDGER_RETENTION_DAYS", "0"),
    ).toBe(true);
    expect(validateRuntimeSettingValue("COLLECTOR_INGEST_TIMEOUT_MS", "50")).toBe(
      true,
    );
    expect(validateRuntimeSettingValue("WIKI_EMBED_TIMEOUT_MS", "0")).toBe(true);
    expect(validateRuntimeSettingValue("CONNECTOR_POLL_INTERVAL_MS", "100")).toBe(
      true,
    );
    expect(validateRuntimeSettingValue("ALLOW_WEB_SEARCH", "YES")).toBe(true);
    expect(
      validateRuntimeSettingValue(
        "OPENROUTER_BASE_URL",
        "https://openrouter.ai/api",
      ),
    ).toBe(true);
    expect(validateRuntimeSettingValue("OPENROUTER_MODEL", "any model")).toBe(
      true,
    );
  });

  it("validateRuntimeSettingValue rejects invalid samples for every key", () => {
    const invalid: Record<RuntimeSettingKey, string[]> = {
      LLM_TIMEOUT: ["-1", "abc", "Infinity", "NaN"],
      CHAT_MAX_CONCURRENT_PER_USER: ["0", "1.5", "-2", "many"],
      OCR_TIMEOUT: ["-1", "abc", "Infinity"],
      OCR_NUM_PREDICT: ["255", "256.5", "-1", "abc"],
      OCR_NUM_CTX: ["-1", "1.2", "abc"],
      PRIVACY_LEDGER_RETENTION_DAYS: ["-1", "2.5", "abc"],
      COLLECTOR_INGEST_TIMEOUT_MS: ["-1", "1.5", "abc"],
      WIKI_EMBED_TIMEOUT_MS: ["-1", "1.5", "abc"],
      CONNECTOR_POLL_INTERVAL_MS: ["99", "100.5", "-1", "abc"],
      ALLOW_WEB_SEARCH: ["maybe", "2", "enabled"],
      OPENROUTER_BASE_URL: ["not a url", "ftp:", "://missing"],
      // OPENROUTER_MODEL is any string — there is no invalid non-empty sample.
      OPENROUTER_MODEL: [],
    };
    for (const key of RUNTIME_SETTING_KEYS) {
      expect(validateRuntimeSettingValue(key, "")).toBe(true);
      for (const sample of invalid[key]) {
        expect(validateRuntimeSettingValue(key, sample)).toBe(false);
      }
    }
  });

  it("validateRuntimeSettingValue bounds numeric keys at Node/Date-safe maxima (WR-03)", () => {
    // 2147483648 is 2^31: Node clamps setTimeout/setInterval to 1 ms.
    const bounds: Partial<Record<RuntimeSettingKey, [string, string]>> = {
      LLM_TIMEOUT: ["2147483647", "2147483648"],
      OCR_TIMEOUT: ["2147483647", "2147483648"],
      COLLECTOR_INGEST_TIMEOUT_MS: ["2147483647", "2147483648"],
      WIKI_EMBED_TIMEOUT_MS: ["2147483647", "2147483648"],
      CONNECTOR_POLL_INTERVAL_MS: ["3600000", "3600001"],
      PRIVACY_LEDGER_RETENTION_DAYS: ["36500", "36501"],
      OCR_NUM_PREDICT: ["1048576", "1048577"],
      OCR_NUM_CTX: ["1048576", "1048577"],
      CHAT_MAX_CONCURRENT_PER_USER: ["1000", "1001"],
    };
    for (const [key, [atMax, aboveMax]] of Object.entries(bounds) as Array<
      [RuntimeSettingKey, [string, string]]
    >) {
      expect(validateRuntimeSettingValue(key, atMax)).toBe(true);
      expect(validateRuntimeSettingValue(key, aboveMax)).toBe(false);
    }
  });

  it("resolves LLM_TIMEOUT with 0 default, decimals preserved, overflow clamped (WR-03)", () => {
    expect(resolveLlmTimeout("")).toBe(0);
    expect(resolveLlmTimeout("0")).toBe(0);
    expect(resolveLlmTimeout("0.5")).toBe(0.5);
    expect(resolveLlmTimeout("5000")).toBe(5000);
    expect(resolveLlmTimeout("-1")).toBe(0);
    expect(resolveLlmTimeout("abc")).toBe(0);
    expect(resolveLlmTimeout("Infinity")).toBe(0);
    expect(resolveLlmTimeout("2147483648")).toBe(2147483647);
    expect(resolveLlmTimeout("3000000000")).toBe(2147483647);
  });

  it("resolves CHAT_MAX_CONCURRENT_PER_USER with 5 default, >=1 floor, 1000 cap", () => {
    expect(resolveChatMaxConcurrentPerUser("")).toBe(5);
    expect(resolveChatMaxConcurrentPerUser("5")).toBe(5);
    expect(resolveChatMaxConcurrentPerUser("2")).toBe(2);
    expect(resolveChatMaxConcurrentPerUser("0")).toBe(5);
    expect(resolveChatMaxConcurrentPerUser("-1")).toBe(5);
    expect(resolveChatMaxConcurrentPerUser("1.5")).toBe(5);
    expect(resolveChatMaxConcurrentPerUser("1000")).toBe(1000);
    expect(resolveChatMaxConcurrentPerUser("5000")).toBe(1000);
  });

  it("resolves OCR defaults and floors with upper clamps (WR-03)", () => {
    expect(resolveOcrTimeout("")).toBe(600000);
    expect(resolveOcrTimeout("1000")).toBe(1000);
    expect(resolveOcrTimeout("-1")).toBe(600000);
    expect(resolveOcrTimeout("3000000000")).toBe(2147483647);

    expect(resolveOcrNumPredict("")).toBe(8192);
    expect(resolveOcrNumPredict("256")).toBe(256);
    expect(resolveOcrNumPredict("255")).toBe(8192);
    expect(resolveOcrNumPredict("8192")).toBe(8192);
    expect(resolveOcrNumPredict("2000000")).toBe(1048576);

    expect(resolveOcrNumCtx("")).toBe(0);
    expect(resolveOcrNumCtx("0")).toBe(0);
    expect(resolveOcrNumCtx("4096")).toBe(4096);
    expect(resolveOcrNumCtx("-1")).toBe(0);
    expect(resolveOcrNumCtx("9999999")).toBe(1048576);
  });

  it("resolves PRIVACY_LEDGER_RETENTION_DAYS with 0 = never prune, 30 fallback, 36500 cap", () => {
    expect(resolvePrivacyLedgerRetentionDays("")).toBe(30);
    expect(resolvePrivacyLedgerRetentionDays("0")).toBe(0);
    expect(resolvePrivacyLedgerRetentionDays("7")).toBe(7);
    expect(resolvePrivacyLedgerRetentionDays("-1")).toBe(30);
    expect(resolvePrivacyLedgerRetentionDays("abc")).toBe(30);
    expect(resolvePrivacyLedgerRetentionDays("99999")).toBe(36500);
  });

  it("resolves COLLECTOR_INGEST_TIMEOUT_MS with empty/0/invalid = no cap (undefined), overflow clamped", () => {
    expect(resolveCollectorIngestTimeoutMs("")).toBeUndefined();
    expect(resolveCollectorIngestTimeoutMs("0")).toBeUndefined();
    expect(resolveCollectorIngestTimeoutMs("50")).toBe(50);
    expect(resolveCollectorIngestTimeoutMs("-5")).toBeUndefined();
    expect(resolveCollectorIngestTimeoutMs("abc")).toBeUndefined();
    expect(resolveCollectorIngestTimeoutMs("3000000000")).toBe(2147483647);
  });

  it("resolves WIKI_EMBED_TIMEOUT_MS with 1800000 default, 0 = no cap, overflow clamped", () => {
    expect(resolveWikiEmbedTimeoutMs("")).toBe(1800000);
    expect(resolveWikiEmbedTimeoutMs("0")).toBe(0);
    expect(resolveWikiEmbedTimeoutMs("500")).toBe(500);
    expect(resolveWikiEmbedTimeoutMs("-1")).toBe(1800000);
    expect(resolveWikiEmbedTimeoutMs("3000000000")).toBe(2147483647);
  });

  it("resolves CONNECTOR_POLL_INTERVAL_MS with 3000 default, 100 ms floor, 1 h cap", () => {
    expect(resolveConnectorPollIntervalMs("")).toBe(3000);
    expect(resolveConnectorPollIntervalMs("3000")).toBe(3000);
    expect(resolveConnectorPollIntervalMs("100")).toBe(100);
    expect(resolveConnectorPollIntervalMs("99")).toBe(3000);
    expect(resolveConnectorPollIntervalMs("1500")).toBe(1500);
    expect(resolveConnectorPollIntervalMs("3000000000")).toBe(3600000);
  });

  it("resolves ALLOW_WEB_SEARCH mirroring the server envBoolean truth table", () => {
    for (const raw of ["", "false", "FALSE", "0", "no", "off", "  Off  "]) {
      expect(resolveAllowWebSearch(raw)).toBe(false);
    }
    for (const raw of ["true", "1", "yes", "on", "garbage"]) {
      expect(resolveAllowWebSearch(raw)).toBe(true);
    }
  });

  it("resolves OPENROUTER_BASE_URL with default and trimmed valid URL", () => {
    expect(resolveOpenrouterBaseUrl("")).toBe("https://openrouter.ai/api");
    expect(resolveOpenrouterBaseUrl("https://example.com/api")).toBe(
      "https://example.com/api",
    );
    expect(resolveOpenrouterBaseUrl("  https://example.com/api  ")).toBe(
      "https://example.com/api",
    );
    expect(resolveOpenrouterBaseUrl("not a url")).toBe(
      "https://openrouter.ai/api",
    );
  });

  it("resolves OPENROUTER_MODEL trimmed with empty default", () => {
    expect(resolveOpenrouterModel("")).toBe("");
    expect(resolveOpenrouterModel("model-x")).toBe("model-x");
    expect(resolveOpenrouterModel("  model-y  ")).toBe("model-y");
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01/CFG-03, D-03/D-04) — parity tripwire between the root
 * `.env.example` and the single shared classification contract.
 *
 * Pins: 162 documented keys, 26/59/77 class counts, editable allowlist
 * disjointness (configKeySchema + ALWAYS_READONLY + no secret shape), the
 * always-readonly set as the only readonly keys inside configKeySchema,
 * per-key validators accepting the documented default, forbidden-character
 * rejection for every editable key, and the 12 promoted runtime keys.
 */
import { readFileSync } from "fs";
import path from "path";
import { configKeySchema } from "../schemas/config.schema";
import {
  EDITABLE_ENV_KEYS,
  ENV_ALWAYS_READONLY_KEYS,
  ENV_EDITOR_CLASSIFICATION,
  ENV_EDITOR_ERROR_CODES,
  ENV_EDITOR_KEYS,
  ENV_KEY_VALIDATORS,
  ENV_MASK,
  envUpdateBodySchema,
  isEditableEnvKey,
  isEditorUnavailableReason,
  validateEditableEnvValue,
  validateEnvUpdateMap,
} from "../schemas/envEditor.schema";
import { RUNTIME_SETTING_KEYS } from "../schemas/runtimeSettings.schema";
import { CONFIG_DEFAULTS } from "../constants/permissions";

const EXAMPLE_PATH = path.resolve(__dirname, "../../../../.env.example");
const example = readFileSync(EXAMPLE_PATH, "utf-8");

function parseExampleKeys(): string[] {
  const re = /^\s*#?\s*([A-Z][A-Z0-9_]*)=/gm;
  const keys: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(example))) keys.push(match[1]);
  return [...new Set(keys)].sort();
}

function documentedValue(key: string): string | null {
  const re = new RegExp(`^\\s*#?\\s*${key}\\s*=(.*)$`, "m");
  const match = re.exec(example);
  if (!match) return null;
  const rawValue = match[1].trim();
  return (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'"))
    ? rawValue.slice(1, -1)
    : rawValue;
}

function isSecretShaped(key: string): boolean {
  // Endpoint overrides are not credentials: OAUTH_*_TOKEN_URL stays editable.
  if (key.endsWith("_URL") || key.endsWith("_URI")) return false;
  return /_(SECRET|PASSWORD|TOKEN|KEY)$/.test(key) || /SECRET|PASSWORD/.test(key);
}

const classification = ENV_EDITOR_CLASSIFICATION as Record<string, string>;

describe("Phase 282 envEditor — .env.example classification parity", () => {
  const exampleKeys = parseExampleKeys();

  it("parses exactly 162 unique documented keys", () => {
    expect(exampleKeys.length).toBe(162);
    expect(ENV_EDITOR_KEYS.length).toBe(162);
  });

  it("classifies every documented key and invents no unknown keys", () => {
    const unclassified = exampleKeys.filter(
      (key) => !Object.prototype.hasOwnProperty.call(classification, key),
    );
    const unknown = ENV_EDITOR_KEYS.filter((key) => !exampleKeys.includes(key));
    expect(unclassified).toEqual([]);
    expect(unknown).toEqual([]);
  });

  it("pins the class counts: 26 editable / 59 system-config / 77 readonly", () => {
    const counts: Record<string, number> = {};
    for (const key of ENV_EDITOR_KEYS) {
      const cls = classification[key];
      counts[cls] = (counts[cls] ?? 0) + 1;
    }
    expect(counts).toEqual({
      editable: 26,
      "system-config": 59,
      readonly: 77,
    });
    expect(EDITABLE_ENV_KEYS.length).toBe(26);
    expect(ENV_ALWAYS_READONLY_KEYS.length).toBe(6);
  });

  it("keeps the editable allowlist an exact disjoint set", () => {
    const configKeys = configKeySchema.options as readonly string[];
    const editable = [...EDITABLE_ENV_KEYS];
    expect(new Set(editable).size).toBe(26);
    for (const key of editable) {
      expect(configKeys).not.toContain(key);
      expect(ENV_ALWAYS_READONLY_KEYS as readonly string[]).not.toContain(key);
      expect(classification[key]).toBe("editable");
    }
  });

  it("classifies every editable key as editable and nothing else", () => {
    const classifiedEditable = ENV_EDITOR_KEYS.filter(
      (key) => classification[key] === "editable",
    ).sort();
    expect(classifiedEditable).toEqual([...EDITABLE_ENV_KEYS].sort());
  });

  it("the only readonly keys inside configKeySchema are the six always-readonly ones", () => {
    const configKeys = configKeySchema.options as readonly string[];
    const readonlyInConfig = ENV_EDITOR_KEYS.filter(
      (key) => classification[key] === "readonly" && configKeys.includes(key),
    ).sort();
    expect(readonlyInConfig).toEqual([...ENV_ALWAYS_READONLY_KEYS].sort());
  });

  it("every system-config key is a member of configKeySchema", () => {
    const systemConfig = ENV_EDITOR_KEYS.filter(
      (key) => classification[key] === "system-config",
    );
    const offenders = systemConfig.filter(
      (key) => !configKeySchema.safeParse(key).success,
    );
    expect(offenders).toEqual([]);
    expect(systemConfig.length).toBe(59);
  });

  it("no editable key has a secret-shaped name (URL/URI suffixes exempt)", () => {
    const offenders = EDITABLE_ENV_KEYS.filter(isSecretShaped);
    expect(offenders).toEqual([]);
  });

  it("every editable key has a validator and accepts its documented value", () => {
    expect(Object.keys(ENV_KEY_VALIDATORS).sort()).toEqual(
      [...EDITABLE_ENV_KEYS].sort(),
    );
    for (const key of EDITABLE_ENV_KEYS) {
      const value = documentedValue(key);
      if (value !== null) {
        expect(validateEditableEnvValue(key, value)).toBe(true);
      }
    }
  });

  it("rejects newline, CR, NUL and dollar-brace for every editable key", () => {
    for (const key of EDITABLE_ENV_KEYS) {
      expect(validateEditableEnvValue(key, "line1\nline2")).toBe(false);
      expect(validateEditableEnvValue(key, "value\r")).toBe(false);
      expect(validateEditableEnvValue(key, "value\0tail")).toBe(false);
      expect(validateEditableEnvValue(key, "value${VAR}")).toBe(false);
    }
  });

  it("enforces the per-key constraints", () => {
    expect(validateEditableEnvValue("LOG_LEVEL", "verbose")).toBe(false);
    expect(validateEditableEnvValue("LOG_LEVEL", "warn")).toBe(true);
    expect(
      validateEditableEnvValue("WEBSTUDIO_PREVIEW_PORT_RANGE", "not-a-range"),
    ).toBe(false);
    expect(
      validateEditableEnvValue(
        "WEBSTUDIO_PREVIEW_PORT_RANGE",
        "41000-41999",
      ),
    ).toBe(true);
    expect(
      validateEditableEnvValue("WEBSTUDIO_MAX_CONCURRENT_PREVIEWS", "0"),
    ).toBe(false);
    expect(
      validateEditableEnvValue("WEBSTUDIO_CHAT_LOCALE", "fr"),
    ).toBe(false);
    expect(
      validateEditableEnvValue("OAUTH_MICROSOFT_AUTH_URL", "not-a-url"),
    ).toBe(false);
    expect(
      validateEditableEnvValue("MCP_OAUTH_REDIRECT_URI", "ftp://example.com"),
    ).toBe(false);
    expect(
      validateEditableEnvValue(
        "MCP_OAUTH_REDIRECT_URI",
        "http://127.0.0.1:17421/api/mcp-connections/oauth/callback",
      ),
    ).toBe(true);
    expect(validateEditableEnvValue("OCR_MODEL", "")).toBe(false);
  });

  it("every promoted runtime key is in configKeySchema/CONFIG_DEFAULTS and never editable", () => {
    for (const key of RUNTIME_SETTING_KEYS) {
      expect(configKeySchema.safeParse(key).success).toBe(true);
      expect(CONFIG_DEFAULTS[key]).toBe("");
      expect(classification[key]).toBe("system-config");
      expect(isEditableEnvKey(key)).toBe(false);
    }
  });

  it("exposes the write/response contract constants and helpers", () => {
    expect(ENV_MASK).toBe("********");
    expect(ENV_EDITOR_ERROR_CODES).toEqual({
      unavailable: "env_editor_unavailable",
      keyNotEditable: "env_key_not_editable",
      valueInvalid: "env_value_invalid",
      duplicateKey: "env_duplicate_key",
    });
    expect(envUpdateBodySchema.safeParse({ updates: { LOG_LEVEL: "info" } }).success).toBe(true);
    expect(envUpdateBodySchema.safeParse({ updates: {} }).success).toBe(false);
    expect(
      envUpdateBodySchema.safeParse({
        updates: { LOG_LEVEL: "info" },
        organizationId: "x",
      }).success,
    ).toBe(false);
    expect(
      validateEnvUpdateMap({
        JWT_SECRET: "x",
        LOG_LEVEL: "verbose",
        A_UNKNOWN: "1",
        OCR_MODEL: "glm-ocr:latest",
      }),
    ).toEqual({
      nonEditableKeys: ["A_UNKNOWN", "JWT_SECRET"],
      invalidValueKeys: ["LOG_LEVEL"],
    });
    expect(isEditorUnavailableReason("desktop_packaged")).toBe(true);
    expect(isEditorUnavailableReason("bogus")).toBe(false);
  });
});

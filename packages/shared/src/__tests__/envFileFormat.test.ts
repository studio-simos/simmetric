// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-06) — loader-grammar round-trip pins and safe-value
 * rejection for the pure `.env` formatter.
 */
import {
  EnvValueSerializationError,
  formatEnvAssignment,
  parseEnvContent,
  parseEnvLine,
  serializeEnvValue,
} from "../config/envFileFormat";

describe("Phase 282 envFileFormat — serialize/parse round-trip", () => {
  const roundTripValues = [
    "",
    "  padded  ",
    '"',
    '""',
    "'",
    "''",
    '"abc"',
    "'abc'",
    "a=b",
    "#hash",
    "export x",
    "back\\slash",
    "caffè",
    `a'b"c`,
  ];

  it.each(roundTripValues)(
    "serialize → parse round-trips %j",
    (value) => {
      const line = `K=${serializeEnvValue(value)}`;
      expect(parseEnvContent(line)["K"]).toBe(value);
    },
  );

  it("rejects newline, CR, NUL and dollar-brace without echoing the value", () => {
    const marker = "SENSITIVE_MARKER_42";
    const samples = [
      `${marker}\nNEXT=1`,
      `${marker}\rNEXT`,
      `${marker}\0tail`,
      `${marker}\${VAR}`,
    ];
    for (const sample of samples) {
      let caught: unknown;
      try {
        serializeEnvValue(sample);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(EnvValueSerializationError);
      const error = caught as EnvValueSerializationError;
      expect(error.code).toBe("env_value_serialization_failed");
      expect(error.message).not.toContain(marker);
    }
  });

  it("rejects values that require quoting and contain both quote characters", () => {
    const sample = ` 'both' "quoted" `;
    let caught: unknown;
    try {
      serializeEnvValue(sample);
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EnvValueSerializationError);
    expect((caught as EnvValueSerializationError).message).not.toContain(
      "both",
    );
  });

  it("formats assignments with and without the export prefix", () => {
    expect(formatEnvAssignment("KEY", "value")).toBe("KEY=value");
    expect(formatEnvAssignment("KEY", "")).toBe("KEY=");
    expect(formatEnvAssignment("KEY", " padded ", true)).toBe(
      'export KEY=" padded "',
    );
    expect(formatEnvAssignment("KEY", "a=b")).toBe("KEY=a=b");
    expect(() => formatEnvAssignment("KEY", "a\nb")).toThrow(
      EnvValueSerializationError,
    );
  });
});

describe("Phase 282 envFileFormat — parseEnvContent grammar", () => {
  const content = [
    "# whole-line comment",
    "",
    "KEY1=one",
    "export KEY2=two",
    'KEY3="quoted value"',
    "KEY4='single'",
    "KEY5=dup",
    "KEY5=last",
    "KEY6=",
    "no-equals-line",
    "=nokey",
    "# export KEY7=ignored",
  ].join("\r\n");

  const parsed = parseEnvContent(content);

  it("strips one matching outer quote pair and trims unquoted values", () => {
    expect(parsed["KEY1"]).toBe("one");
    expect(parsed["KEY3"]).toBe("quoted value");
    expect(parsed["KEY4"]).toBe("single");
  });

  it("handles CRLF, export prefix, empty values and last-duplicate-wins", () => {
    expect(parsed["KEY2"]).toBe("two");
    expect(parsed["KEY5"]).toBe("last");
    expect(parsed["KEY6"]).toBe("");
  });

  it("ignores comments, blank lines, keyless lines and commented assignments", () => {
    expect(parsed["KEY7"]).toBeUndefined();
    expect(parsed["no-equals-line"]).toBeUndefined();
    expect(parsed[""]).toBeUndefined();
    expect(Object.keys(parsed).sort()).toEqual([
      "KEY1",
      "KEY2",
      "KEY3",
      "KEY4",
      "KEY5",
      "KEY6",
    ]);
  });
});

describe("Phase 282 envFileFormat — parseEnvLine detection", () => {
  it("returns null for blank lines, comments and lines without KEY=", () => {
    expect(parseEnvLine("")).toBeNull();
    expect(parseEnvLine("   ")).toBeNull();
    expect(parseEnvLine("# KEY=value")).toBeNull();
    expect(parseEnvLine("# comment")).toBeNull();
    expect(parseEnvLine("no-equals")).toBeNull();
    expect(parseEnvLine("=nokey")).toBeNull();
  });

  it("returns the key and export prefix for active assignments", () => {
    expect(parseEnvLine("KEY=value")).toEqual({
      key: "KEY",
      exportPrefix: false,
    });
    expect(parseEnvLine("  KEY = value  ")).toEqual({
      key: "KEY",
      exportPrefix: false,
    });
    expect(parseEnvLine("KEY=")).toEqual({ key: "KEY", exportPrefix: false });
    expect(parseEnvLine("export KEY=value")).toEqual({
      key: "KEY",
      exportPrefix: true,
    });
    expect(parseEnvLine("  export KEY = value ")).toEqual({
      key: "KEY",
      exportPrefix: true,
    });
  });
});

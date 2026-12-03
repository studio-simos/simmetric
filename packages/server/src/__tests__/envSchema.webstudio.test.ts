// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 2 (CORE-03) — WEBSTUDIO_* surface of the core env schema.
 *
 * The two properties this suite protects:
 *   1. The eight keys are DECLARED in `envSchema` (D-01: Zod 4 strips
 *      undeclared keys, so `ctx.env` would hide any key missing here).
 *   2. Security keys stay boot-safe (absent AND empty/whitespace-only both
 *      parse to `undefined`): unset is fine for every community install and
 *      an operator's `WEBSTUDIO_ROOT_DIR=` does not take the core boot down
 *      (WR-01) — the plugin's `requireSecurityEnv` is the barrier that names
 *      the key. No fallback is derived from JWT_SECRET (D-03). Tuning keys
 *      carry their defaults.
 *
 * Every `safeParse` case starts from BASE_ENV: the live schema has exactly two
 * required keys with no default — JWT_SECRET (env.ts:103) and
 * COLLECTOR_SECRET (env.ts:271-273). Omitting either makes the case fail for
 * the wrong reason and measures nothing about WEBSTUDIO_*.
 */

import { envSchema } from "../config/env";

const BASE_ENV = {
  JWT_SECRET: "x".repeat(32),
  COLLECTOR_SECRET: "y".repeat(32),
};

const WEBSTUDIO_KEYS = [
  "WEBSTUDIO_ROOT_DIR",
  "WEBSTUDIO_PREVIEW_TOKEN_SECRET",
  "WEBSTUDIO_AGENT_CLAIM_SECRET",
  "WEBSTUDIO_PREVIEW_PORT_RANGE",
  "WEBSTUDIO_MAX_CONCURRENT_PREVIEWS",
  "WEBSTUDIO_PREVIEW_IDLE_TTL_MS",
  "WEBSTUDIO_CHAT_LOCALE",
  "WEBSTUDIO_LICENSE_KEY",
];

describe("envSchema — WEBSTUDIO_* surface (Phase 2, CORE-03)", () => {
  it("(a) declares exactly the eight WEBSTUDIO_ keys, in the documented order", () => {
    const declared = Object.keys(envSchema.shape).filter((key) =>
      key.startsWith("WEBSTUDIO_"),
    );
    expect(declared).toEqual(WEBSTUDIO_KEYS);
  });

  it("(b) an invalid tuning value fails AND the diagnostic names the key", () => {
    const result = envSchema.safeParse({
      ...BASE_ENV,
      WEBSTUDIO_PREVIEW_PORT_RANGE: "nope",
    });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected a parse failure");
    const fieldErrors = result.error.flatten().fieldErrors;
    expect(fieldErrors.WEBSTUDIO_PREVIEW_PORT_RANGE).toBeDefined();
  });

  it("(c) tuning defaults resolve without any WEBSTUDIO_ key being set", () => {
    const result = envSchema.safeParse({ ...BASE_ENV });
    expect(result.success).toBe(true);
    if (!result.success) throw new Error("base fixture must parse");
    expect(result.data.WEBSTUDIO_MAX_CONCURRENT_PREVIEWS).toBe(4);
    expect(result.data.WEBSTUDIO_PREVIEW_IDLE_TTL_MS).toBe(1800000);
    expect(result.data.WEBSTUDIO_CHAT_LOCALE).toBe("it");
    expect(result.data.WEBSTUDIO_PREVIEW_PORT_RANGE).toBe("41000-41999");
  });

  it("(d) security keys accept undefined, treat empty/whitespace as unset, and are omitted when absent", () => {
    // Absent → omitted from parsed data (Zod 4 drops undefined optionals) and
    // the parse still succeeds: a community install boots without the plugin.
    const absent = envSchema.safeParse({ ...BASE_ENV });
    expect(absent.success).toBe(true);
    if (!absent.success) throw new Error("base fixture must parse");
    expect(
      Object.prototype.hasOwnProperty.call(absent.data, "WEBSTUDIO_ROOT_DIR"),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(
        absent.data,
        "WEBSTUDIO_PREVIEW_TOKEN_SECRET",
      ),
    ).toBe(false);

    // WR-01: present but EMPTY (or whitespace-only) is treated as UNSET, not
    // as an invalid value. `WEBSTUDIO_ROOT_DIR=` in `.env` is the most likely
    // operator slip and MUST NOT make `getEnv()` exit the community core: the
    // plugin names the key on the fail-loud path instead.
    for (const emptyValue of ["", "   ", "\t\n"]) {
      const emptyRoot = envSchema.safeParse({
        ...BASE_ENV,
        WEBSTUDIO_ROOT_DIR: emptyValue,
      });
      expect(emptyRoot.success).toBe(true);
      if (!emptyRoot.success) throw new Error("empty root dir must parse");
      // Zod keeps the key in the output object here (the input DID carry it),
      // but its value is `undefined` — the same state as "absent".
      expect(emptyRoot.data.WEBSTUDIO_ROOT_DIR).toBeUndefined();

      const emptySecret = envSchema.safeParse({
        ...BASE_ENV,
        WEBSTUDIO_PREVIEW_TOKEN_SECRET: emptyValue,
      });
      expect(emptySecret.success).toBe(true);
      if (!emptySecret.success) throw new Error("empty token secret must parse");
      expect(
        emptySecret.data.WEBSTUDIO_PREVIEW_TOKEN_SECRET,
      ).toBeUndefined();

      // Phase 10 (D-135.a): the agent claim secret is optional in the same
      // way — absent/empty/whitespace all mean "seam off", never a boot
      // failure. A community core without the plugin keeps booting.
      const emptyClaim = envSchema.safeParse({
        ...BASE_ENV,
        WEBSTUDIO_AGENT_CLAIM_SECRET: emptyValue,
      });
      expect(emptyClaim.success).toBe(true);
      if (!emptyClaim.success) throw new Error("empty claim secret must parse");
      expect(emptyClaim.data.WEBSTUDIO_AGENT_CLAIM_SECRET).toBeUndefined();
    }

    // A non-empty value is preserved verbatim, so the plugin can apply its own
    // (stricter) rules — absolute path, minimum secret length (WR-08).
    const present = envSchema.safeParse({
      ...BASE_ENV,
      WEBSTUDIO_ROOT_DIR: "/srv/webstudio",
      WEBSTUDIO_PREVIEW_TOKEN_SECRET: "s".repeat(32),
      WEBSTUDIO_AGENT_CLAIM_SECRET: "c".repeat(32),
    });
    expect(present.success).toBe(true);
    if (!present.success) throw new Error("present fixture must parse");
    expect(present.data.WEBSTUDIO_ROOT_DIR).toBe("/srv/webstudio");
    expect(present.data.WEBSTUDIO_PREVIEW_TOKEN_SECRET).toBe("s".repeat(32));
    expect(present.data.WEBSTUDIO_AGENT_CLAIM_SECRET).toBe("c".repeat(32));
  });

  it("(e) an unsupported chat locale fails AND the diagnostic names the key", () => {
    const result = envSchema.safeParse({
      ...BASE_ENV,
      WEBSTUDIO_CHAT_LOCALE: "de",
    });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("expected a parse failure");
    expect(
      result.error.flatten().fieldErrors.WEBSTUDIO_CHAT_LOCALE,
    ).toBeDefined();
  });
});

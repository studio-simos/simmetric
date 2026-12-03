// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Code review 249 CR-03 — an environment boolean must be parsed EXPLICITLY.
 *
 * `z.coerce.boolean()` calls `Boolean()`, and every value that reaches the
 * schema from the environment is a string, so `Boolean("false") === true`.
 * The literal `ALLOW_REGISTRATION=false` that `.env.example` ships therefore
 * left public self-registration OPEN, and `ALLOW_WEB_SEARCH=false` enabled
 * outbound search past its air-gap gate. The tests below pin the parse for
 * EVERY boolean toggle, so a new one cannot quietly pick the broken spelling.
 */

import { envSchema } from "../config/env";

const shape = envSchema.shape as unknown as Record<
  string,
  { parse: (v: unknown) => unknown }
>;

/** Toggles with a default: key → the value parsing `undefined` must yield. */
const DEFAULTS: ReadonlyArray<[string, boolean]> = [
  ["ALLOW_REGISTRATION", false],
  ["ALLOW_WEB_SEARCH", false],
  ["DISABLE_TELEMETRY", true],
  ["SEED_BOOTSTRAP_ADMIN", true],
  ["MCP_PROBE_ALLOW_PRIVATE", false],
];

/** Toggles that are optional — absent must stay `undefined`, not default to true. */
const OPTIONAL = ["OIDC_ENABLED", "LDAP_USE_TLS", "LDAP_FALLBACK_TO_LOCAL"];

const FALSEY = ["false", "FALSE", "  false  ", "0", "no", "off", ""];
const TRUTHY = ["true", "TRUE", "1", "yes", "on", "anything-else"];

describe.each(DEFAULTS)("env boolean %s (default %s)", (key, fallback) => {
  it.each(FALSEY)("parses %j as false", (raw) => {
    expect(shape[key]!.parse(raw)).toBe(false);
  });

  it.each(TRUTHY)("parses %j as true", (raw) => {
    expect(shape[key]!.parse(raw)).toBe(true);
  });

  it("accepts a real boolean unchanged", () => {
    expect(shape[key]!.parse(false)).toBe(false);
    expect(shape[key]!.parse(true)).toBe(true);
  });

  it(`defaults to ${fallback} when unset`, () => {
    expect(shape[key]!.parse(undefined)).toBe(fallback);
  });
});

describe.each(OPTIONAL)("optional env boolean %s", (key) => {
  it("stays undefined when unset", () => {
    expect(shape[key]!.parse(undefined)).toBeUndefined();
  });

  it.each(FALSEY)("parses %j as false", (raw) => {
    expect(shape[key]!.parse(raw)).toBe(false);
  });
});

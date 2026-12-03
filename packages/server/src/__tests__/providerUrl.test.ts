// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 258 (PROV-05, D-04) — the single URL-building rule.
 *
 * `buildProviderUrl` is the only place that composes an outbound provider
 * URL. These cases pin the contract end-to-end: a trailing version segment
 * means "append only the endpoint", any other base means "append the type's
 * default version and then the endpoint", and non-version prefixes such as
 * `/api/paas/v4` or `/inference/openai/v1` survive intact.
 */
import "./helpers/setupEnv";

import { PROVIDER_PRESETS, type EndpointType } from "@simmetric-chat/shared";

import { buildProviderUrl } from "../services/providerUrl";

const ENDPOINT_TYPES: readonly string[] = ["openai", "anthropic", "gemini"];

// Source: 258-RESEARCH §Code Examples (D-04 + the shapes named by criterion 3).
const CASES = [
  // No version in the base → the type's default version is added.
  ["https://api.openai.com", "openai", "/models", "https://api.openai.com/v1/models"],
  ["https://api.deepseek.com", "openai", "/models", "https://api.deepseek.com/v1/models"],
  ["https://api.anthropic.com", "anthropic", "/messages", "https://api.anthropic.com/v1/messages"],
  [
    "https://generativelanguage.googleapis.com",
    "gemini",
    "/models",
    "https://generativelanguage.googleapis.com/v1beta/models",
  ],
  // …/v1 and …/v1/ → exactly one /v1, never a doubled segment.
  [
    "https://api.openai.com/v1",
    "openai",
    "/chat/completions",
    "https://api.openai.com/v1/chat/completions",
  ],
  [
    "https://api.openai.com/v1/",
    "openai",
    "/chat/completions",
    "https://api.openai.com/v1/chat/completions",
  ],
  ["http://llmster:1234/v1", "openai", "/models", "http://llmster:1234/v1/models"],
  [
    "https://opencode.ai/inference/openai/v1",
    "openai",
    "/chat/completions",
    "https://opencode.ai/inference/openai/v1/chat/completions",
  ],
  // …/v1beta/ → no doubling; the non-version prefix stays.
  [
    "https://generativelanguage.googleapis.com/v1beta/",
    "gemini",
    "/models",
    "https://generativelanguage.googleapis.com/v1beta/models",
  ],
  [
    "https://open.bigmodel.cn/api/paas/v4",
    "openai",
    "/chat/completions",
    "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  ],
  // More than one version segment → only the LAST one counts (D-04 discretion).
  ["https://x.example/v1/api/v2", "openai", "/models", "https://x.example/v1/api/v2/models"],
] as const;

describe("buildProviderUrl (D-04)", () => {
  it.each(CASES)("composes %s (%s) + %s", (baseUrl, endpointType, endpointPath, expected) => {
    expect(buildProviderUrl(baseUrl, endpointType, endpointPath)).toBe(expected);
  });

  it("counts only the last version segment when the path contains several", () => {
    expect(buildProviderUrl("https://x.example/v1/api/v2", "openai", "/models")).toBe(
      "https://x.example/v1/api/v2/models",
    );
  });

  it("strips a query string and fragment before composing", () => {
    expect(
      buildProviderUrl("https://api.openai.com/v1/?key=1#frag", "openai", "/models"),
    ).toBe("https://api.openai.com/v1/models");
  });

  it("normalizes an endpoint path without a leading slash", () => {
    expect(buildProviderUrl("https://api.openai.com/v1", "openai", "models")).toBe(
      "https://api.openai.com/v1/models",
    );
  });
});

describe("buildProviderUrl over every catalog preset", () => {
  it("keeps the version segment single and the non-version prefix intact", () => {
    let checked = 0;

    for (const preset of PROVIDER_PRESETS) {
      if (preset.baseUrl === null) continue;
      // The catalog currently carries openai and gemini entries only; the
      // guard keeps this loop honest if an anthropic (or non-HTTP) preset is
      // added later.
      if (!ENDPOINT_TYPES.includes(preset.type)) continue;
      const endpointType = preset.type as EndpointType;

      checked += 1;
      const base = preset.baseUrl.replace(/\/+$/, "");
      const defaultVersion = endpointType === "gemini" ? "v1beta" : "v1";
      const url = buildProviderUrl(preset.baseUrl, endpointType, "/models");

      // The catalog base URL is always a prefix: no non-version segment is lost.
      expect(url.startsWith(base)).toBe(true);

      const appended = url.slice(base.length);
      if (/\/v\d+(?:beta|alpha)?$/i.test(base)) {
        // The base already carries the version — append only the endpoint.
        expect(appended).toBe("/models");
      } else {
        expect(appended).toBe(`/${defaultVersion}/models`);
      }
    }

    expect(checked).toBeGreaterThanOrEqual(3);
  });
});

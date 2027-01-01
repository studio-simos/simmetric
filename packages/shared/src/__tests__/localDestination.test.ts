// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 — the privacy ledger's online/local classification must not be
 * fooled by a hostname that merely STARTS with private octets. The previous
 * prefix match classified `127.0.0.1.evil.com` and `10.example.com` as local,
 * which logs a real outbound call as local (the exact provenance IMG-05/PRIVLOG
 * promise must be true). Ambiguous spellings fail toward ONLINE.
 */
import { isCloudModelName, isLocalDestination } from "../utils/localDestination";

describe("isLocalDestination", () => {
  it.each([
    "http://localhost:11434",
    "http://127.0.0.1:3000",
    "http://10.0.0.5/v1",
    "http://172.16.3.4",
    "http://172.31.0.1",
    "http://192.168.1.20:8080",
    "http://169.254.1.1",
    "http://ollama:11434",
    "http://printer.local",
    "http://router.home.arpa",
    // Numeric shorthand reaches the classifier canonicalized by the URL parser.
    "http://127.1",
    "http://2130706433",
    "redis://cache:6379",
  ])("classifies %s as local", (url) => {
    expect(isLocalDestination(url)).toBe(true);
  });

  it.each([
    "https://api.openai.com/v1",
    "https://generativelanguage.googleapis.com",
    "http://127.0.0.1.evil.com",
    "https://10.example.com/v1",
    "https://192.168.0.1.evil.com",
    // Ambiguous octal spelling: refused as local, so the ledger over-reports
    // egress rather than under-reporting it.
    "http://010.0.0.1",
    "https://172.16.0.1.evil.com",
    // Suffixes that are NOT a locality guarantee: a deployment can point one at
    // a public resolver, so they must not under-report egress to the ledger.
    "http://host.docker.internal:11434",
    "https://nas.lan",
    // Scheme-less spelling of a public FQDN: must agree with its http form.
    "api.example.com:11434",
    "api.openai.com/v1",
    // A single colon marks a scheme; these must not be prefixed with http://.
    "http:api.openai.com/v1",
    "http:/api.openai.com/v1",
    "https:/api.openai.com/v1",
  ])("classifies %s as online", (url) => {
    expect(isLocalDestination(url)).toBe(false);
  });

  it("treats a non-http(s) transport as local (it cannot leave the machine)", () => {
    expect(isLocalDestination("/var/run/ollama.sock")).toBe(true);
  });
});

describe("isCloudModelName", () => {
  it.each([
    "glm-5.3:cloud",
    "deepseek-v4:pro:cloud",
    "gpt-oss:120b-cloud",
    "deepseek-v4.1-flash:1017-cloud",
    "Qwen3:480B-CLOUD",
    "tagless-cloud",
  ])("classifies %s as cloud", (model) => {
    expect(isCloudModelName(model)).toBe(true);
  });

  it.each([
    "gemma",
    "qwen2.5:7b",
    "llama3.2:latest",
    "my-cloud:latest",
    "foo:cloudy",
    "foo:cloud-2",
    "",
  ])("classifies %s as not cloud", (model) => {
    expect(isCloudModelName(model)).toBe(false);
  });

  it("treats absent/non-string values as not cloud", () => {
    expect(isCloudModelName(undefined)).toBe(false);
    expect(isCloudModelName(null)).toBe(false);
  });
});

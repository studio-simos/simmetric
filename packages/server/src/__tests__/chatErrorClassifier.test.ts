// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-01, D-04) — closed chat error taxonomy and sanitized detail.
 *
 * Pins:
 *   - the exactly-11 closed code set;
 *   - classification of the known thrown shapes (QuotaError, model-missing,
 *     provider auth/offline, undici fetch-failed cause, timeouts, concurrency,
 *     unknown fallback) and explicit per-site overrides;
 *   - every `detail` is a fixed phrase and never contains raw message, URL,
 *     token, stack or upstream text;
 *   - `withChatErrorDetail` is a no-op unless enabled AND non-widget.
 */

import {
  CHAT_ERROR_CODES,
  chatErrorDetail,
  classifyChatError,
  isChatErrorCode,
  withChatErrorDetail,
} from "../services/chatErrorClassifier";

/**
 * Structural QuotaError stand-in (status + payload own props, constructor
 * name) — keeps this suite free of the DB-backed quota service import.
 */
function quotaErrorLike(): Error {
  const err = Object.assign(new Error("Quota exceeded for user"), {
    status: 409,
    payload: { error: "Token quota exceeded", quota: "tokens" },
  });
  Object.defineProperty(err, "constructor", { value: { name: "QuotaError" } });
  return err;
}

function namedError(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

describe("chatErrorClassifier — closed taxonomy (D-04)", () => {
  it("exposes exactly the closed 11-code set", () => {
    expect([...CHAT_ERROR_CODES]).toEqual([
      "provider_unreachable",
      "provider_auth_failed",
      "model_not_found",
      "quota",
      "timeout",
      "tool_loop",
      "dlp_blocked",
      "attachment_not_ready",
      "skill_not_found",
      "invalid_request",
      "internal_error",
    ]);
    for (const code of CHAT_ERROR_CODES) {
      expect(isChatErrorCode(code)).toBe(true);
    }
    expect(isChatErrorCode("not_a_code")).toBe(false);
  });

  it.each([
    ["provider_unreachable", new TypeError("fetch failed")],
    ["provider_unreachable", new Error("getaddrinfo ENOTFOUND upstream.internal")],
    ["provider_unreachable", new Error("connect ECONNREFUSED 127.0.0.1:11434")],
    ["provider_unreachable", new Error("read ECONNRESET")],
    ["provider_auth_failed", new Error("Model auth failed [CLOUD_MODEL_AUTH_FAILED]")],
    ["provider_auth_failed", new Error("Model requires authentication [CLOUD_MODEL_OFFLINE]")],
    ["provider_auth_failed", new Error("API key not configured")],
    ["provider_auth_failed", new Error("Provider returned HTTP 401")],
    ["provider_auth_failed", new Error("Provider returned HTTP 403")],
    ["model_not_found", new Error("Model missing [MODEL_NOT_AVAILABLE]")],
    ["model_not_found", namedError("ModelNotAvailableError", "nothing else")],
    ["quota", quotaErrorLike()],
    ["timeout", new Error("connect ETIMEDOUT 10.0.0.1:443")],
    ["timeout", new Error("request timed out")],
    ["timeout", new Error("operation timeout")],
    ["timeout", namedError("AgentSkillTimeoutError", "Skill exceeded 5000ms")],
    ["invalid_request", namedError("AgentConcurrencyError", "Too many concurrent chat requests")],
    ["internal_error", new Error("kaboom")],
    ["internal_error", "plain string failure"],
    ["internal_error", null],
  ])("classifies %s from the representative input", (expectedCode, input) => {
    const classified = classifyChatError(input);
    expect(classified.code).toBe(expectedCode);
    expect(classified.detail).toBe(chatErrorDetail(expectedCode as never));
  });

  it("classifies an undici fetch-failed cause chain", () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), {
      code: "ECONNREFUSED",
    });
    const err = new TypeError("fetch failed", { cause });
    expect(classifyChatError(err)).toEqual({
      code: "provider_unreachable",
      detail: "Provider unreachable",
    });
  });

  it.each([
    "tool_loop",
    "dlp_blocked",
    "attachment_not_ready",
    "skill_not_found",
    "invalid_request",
    "quota",
  ] as const)("honours the explicit %s override at known emit sites", (code) => {
    expect(classifyChatError(new Error("any raw message"), { code })).toEqual({
      code,
      detail: chatErrorDetail(code),
    });
  });

  it("never derives detail from err.message, URL, token, stack or upstream text", () => {
    const sentinel =
      "Bearer s3cr3t-token Authorization: Basic abc postgresql://user:pass@db.internal/x <html>upstream-body</html>";
    const cases = [
      new Error(sentinel),
      new Error(`HTTP 401 ${sentinel}`),
      new Error(`fetch failed ${sentinel}`, { cause: Object.assign(new Error(sentinel), { code: "ENOTFOUND" }) }),
      new Error(`timed out ${sentinel}`),
    ];
    for (const err of cases) {
      const classified = classifyChatError(err);
      expect(classified.detail).not.toContain("s3cr3t");
      expect(classified.detail).not.toContain("postgresql://");
      expect(classified.detail).not.toContain("<html>");
      expect(classified.detail).not.toContain("Bearer");
      expect(classified.detail.length).toBeLessThanOrEqual(48);
    }
    // Fixed per-code phrases
    expect(chatErrorDetail("internal_error")).toBe("Internal error");
    expect(chatErrorDetail("provider_auth_failed")).toBe("Provider authentication failed");
  });
});

describe("withChatErrorDetail — additive gate (D-03)", () => {
  const classification = classifyChatError(new Error("kaboom"));

  it("returns the legacy body unchanged when the setting is off", () => {
    const base = { error: "Agent execution failed" };
    const out = withChatErrorDetail(base, classification, {
      enabled: false,
      isWidgetSource: false,
    });
    expect(out).toBe(base);
    expect(out).toEqual({ error: "Agent execution failed" });
    expect("code" in out).toBe(false);
    expect("detail" in out).toBe(false);
  });

  it("returns the legacy body unchanged for widget requests even when enabled", () => {
    const base = { error: "Agent execution failed" };
    const out = withChatErrorDetail(base, classification, {
      enabled: true,
      isWidgetSource: true,
    });
    expect(out).toBe(base);
    expect("code" in out).toBe(false);
  });

  it("adds top-level code and detail when enabled and non-widget without mutating base", () => {
    const base = { error: "Agent execution failed" };
    const out = withChatErrorDetail(base, classification, {
      enabled: true,
      isWidgetSource: false,
    });
    expect(out).toEqual({
      error: "Agent execution failed",
      code: "internal_error",
      detail: "Internal error",
    });
    expect(base).toEqual({ error: "Agent execution failed" });
  });
});

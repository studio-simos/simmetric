// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeMfaEnrollStart,
  normalizeMfaPolicy,
  normalizeMfaStatus,
  normalizeRecoveryCodes,
  parseStoredMfaPolicy,
} from "@/lib/mfa-normalize";

const RECOVERY_CODES = [
  "AAAAA-BBBBB",
  "CCCCC-DDDDD",
  "EEEEE-FFFFF",
  "GGGGG-HHHHH",
  "IIIII-JJJJJ",
  "KKKKK-LLLLL",
  "MMMMM-NNNNN",
  "OOOOO-PPPPP",
  "QQQQQ-RRRRR",
  "SSSSS-TTTTT",
];

const ROLE_1 = "11111111-1111-4111-8111-111111111111";
const ROLE_2 = "22222222-2222-4222-8222-222222222222";

describe("normalizeMfaStatus", () => {
  const valid = {
    enabled: true,
    enabledAt: "2026-12-23T18:00:00.000Z",
    pendingEnrollment: false,
    recoveryCodesRemaining: 10,
    lockedUntil: null,
  };

  it("accepts a complete status payload", () => {
    expect(normalizeMfaStatus(valid)).toEqual(valid);
  });

  it("normalizes absent timestamps to null", () => {
    expect(
      normalizeMfaStatus({
        enabled: false,
        pendingEnrollment: true,
        recoveryCodesRemaining: 0,
      }),
    ).toEqual({
      enabled: false,
      enabledAt: null,
      pendingEnrollment: true,
      recoveryCodesRemaining: 0,
      lockedUntil: null,
    });
  });

  it("accepts a future lockedUntil string", () => {
    expect(
      normalizeMfaStatus({ ...valid, lockedUntil: "2026-12-23T18:15:00.000Z" }),
    ).toMatchObject({ lockedUntil: "2026-12-23T18:15:00.000Z" });
  });

  it.each([
    ["non-object", null],
    ["array", []],
    ["string", "enabled"],
    ["non-boolean enabled", { ...valid, enabled: "true" }],
    ["missing enabled", { ...valid, enabled: undefined }],
    ["non-boolean pendingEnrollment", { ...valid, pendingEnrollment: 1 }],
    ["negative count", { ...valid, recoveryCodesRemaining: -1 }],
    ["non-integer count", { ...valid, recoveryCodesRemaining: 1.5 }],
    ["NaN count", { ...valid, recoveryCodesRemaining: Number.NaN }],
    ["infinite count", { ...valid, recoveryCodesRemaining: Number.POSITIVE_INFINITY }],
    ["string count", { ...valid, recoveryCodesRemaining: "10" }],
    ["empty enabledAt", { ...valid, enabledAt: "" }],
    ["number enabledAt", { ...valid, enabledAt: 123 }],
    ["empty lockedUntil", { ...valid, lockedUntil: "" }],
    ["boolean lockedUntil", { ...valid, lockedUntil: false }],
  ])("rejects %s", (_label, raw) => {
    expect(normalizeMfaStatus(raw)).toBeNull();
  });
});

describe("normalizeMfaEnrollStart", () => {
  const valid = {
    otpauthUri:
      "otpauth://totp/Simmetric%20Chat:admin?secret=JBSWY3DPEHPK3PXP&issuer=Simmetric%20Chat",
    manualKey: "JBSWY3DPEHPK3PXP",
    expiresAt: "2026-12-23T18:05:00.000Z",
  };

  it("accepts a valid otpauth URI and base32 key", () => {
    expect(normalizeMfaEnrollStart(valid)).toEqual(valid);
  });

  it("accepts lowercase base32 and padding", () => {
    expect(
      normalizeMfaEnrollStart({ ...valid, manualKey: "jbswy3dpehpk3pxp====" }),
    ).toMatchObject({ manualKey: "jbswy3dpehpk3pxp====" });
  });

  it.each([
    ["non-object", null],
    ["array", []],
    ["non-otpauth URI", { ...valid, otpauthUri: "https://example.com/qr" }],
    ["empty URI", { ...valid, otpauthUri: "" }],
    ["prefix-only URI", { ...valid, otpauthUri: "otpauth:/totp" }],
    ["empty manualKey", { ...valid, manualKey: "" }],
    ["invalid base32 key", { ...valid, manualKey: "not-base32!" }],
    ["base32 with digits 0/1", { ...valid, manualKey: "ABC01DEF" }],
    ["missing expiresAt", { ...valid, expiresAt: undefined }],
    ["empty expiresAt", { ...valid, expiresAt: "" }],
    ["number expiresAt", { ...valid, expiresAt: 1234 }],
  ])("rejects %s", (_label, raw) => {
    expect(normalizeMfaEnrollStart(raw)).toBeNull();
  });
});

describe("normalizeRecoveryCodes", () => {
  it("accepts exactly 10 non-empty strings", () => {
    expect(normalizeRecoveryCodes(RECOVERY_CODES)).toEqual(RECOVERY_CODES);
  });

  it("returns a copy, not the input array", () => {
    const result = normalizeRecoveryCodes(RECOVERY_CODES);
    expect(result).not.toBe(RECOVERY_CODES);
  });

  it.each([
    ["non-array", "AAAAA-BBBBB"],
    ["null", null],
    ["empty array", []],
    ["9 codes", RECOVERY_CODES.slice(0, 9)],
    ["11 codes", [...RECOVERY_CODES, "UUUUU-VVVVV"]],
    ["empty string entry", [...RECOVERY_CODES.slice(0, 9), ""]],
    ["number entry", [...RECOVERY_CODES.slice(0, 9), 123]],
  ])("rejects %s", (_label, raw) => {
    expect(normalizeRecoveryCodes(raw)).toBeNull();
  });
});

describe("normalizeMfaPolicy", () => {
  it.each([
    ["optional", { requirement: "optional", roleIds: [] }],
    ["instance", { requirement: "instance", roleIds: [] }],
    ["roles", { requirement: "roles", roleIds: [ROLE_2, ROLE_1] }],
  ])("accepts the %s requirement", (_label, raw) => {
    expect(normalizeMfaPolicy(raw)).toEqual(raw);
  });

  it.each([
    ["non-object", null],
    ["array", []],
    ["missing requirement", { roleIds: [] }],
    ["missing roleIds", { requirement: "optional" }],
    ["unknown requirement", { requirement: "always", roleIds: [] }],
    ["non-array roleIds", { requirement: "roles", roleIds: ROLE_1 }],
    ["non-string roleIds entry", { requirement: "roles", roleIds: [ROLE_1, 42] }],
    ["extra key", { requirement: "optional", roleIds: [], extra: true }],
  ])("rejects %s", (_label, raw) => {
    expect(normalizeMfaPolicy(raw)).toBeNull();
  });
});

describe("parseStoredMfaPolicy", () => {
  const fallback = { requirement: "optional", roleIds: [] };

  it("parses a valid stored policy", () => {
    expect(
      parseStoredMfaPolicy(JSON.stringify({ requirement: "roles", roleIds: [ROLE_1] })),
    ).toEqual({ requirement: "roles", roleIds: [ROLE_1] });
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty string", ""],
    ["malformed JSON", "{broken"],
    ["JSON null", "null"],
    ["unknown requirement", JSON.stringify({ requirement: "always", roleIds: [] })],
    ["missing roleIds", JSON.stringify({ requirement: "roles" })],
    ["extra key", JSON.stringify({ requirement: "optional", roleIds: [], x: 1 })],
    ["non-JSON string", "optional"],
  ])("falls back to optional for %s", (_label, value) => {
    expect(parseStoredMfaPolicy(value)).toEqual(fallback);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-01; D-07, D-10, D-16) — shared strict MFA schema contract.
 * Pins the strict request bodies and the normalized 2FA policy schema created
 * in 279-01, including rejection of stray organizationId keys on every schema.
 */

import {
  mfaVerifyRequestSchema,
  mfaEnrollStartRequestSchema,
  mfaEnrollConfirmRequestSchema,
  mfaDisableRequestSchema,
  mfaRegenerateRecoveryCodesRequestSchema,
  mfaPolicySchema,
} from "../schemas/mfa.schema";

const UUID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORG_ID = "11111111-1111-4111-8111-111111111111";

describe("mfaVerifyRequestSchema (D-09)", () => {
  it("accepts a valid { challengeId, code } body", () => {
    const result = mfaVerifyRequestSchema.safeParse({
      challengeId: "challenge-123",
      code: "123456",
    });
    expect(result.success).toBe(true);
  });

  it("rejects unknown keys (strict object)", () => {
    const result = mfaVerifyRequestSchema.safeParse({
      challengeId: "challenge-123",
      code: "123456",
      extra: true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty and whitespace-only values", () => {
    expect(mfaVerifyRequestSchema.safeParse({ challengeId: "", code: "123456" }).success).toBe(
      false,
    );
    expect(mfaVerifyRequestSchema.safeParse({ challengeId: "challenge-123", code: "" }).success).toBe(
      false,
    );
    expect(
      mfaVerifyRequestSchema.safeParse({ challengeId: "   ", code: "123456" }).success,
    ).toBe(false);
  });

  it("rejects oversized challengeId and code", () => {
    expect(
      mfaVerifyRequestSchema.safeParse({
        challengeId: "a".repeat(129),
        code: "123456",
      }).success,
    ).toBe(false);
    expect(
      mfaVerifyRequestSchema.safeParse({
        challengeId: "challenge-123",
        code: "1".repeat(65),
      }).success,
    ).toBe(false);
  });

  it("rejects an organizationId key", () => {
    const result = mfaVerifyRequestSchema.safeParse({
      challengeId: "challenge-123",
      code: "123456",
      organizationId: ORG_ID,
    });
    expect(result.success).toBe(false);
  });
});

describe("mfaEnrollStartRequestSchema (D-10)", () => {
  it("accepts password without enrollmentToken", () => {
    const result = mfaEnrollStartRequestSchema.safeParse({ password: "secret123" });
    expect(result.success).toBe(true);
  });

  it("accepts an optional enrollmentToken", () => {
    const result = mfaEnrollStartRequestSchema.safeParse({
      password: "secret123",
      enrollmentToken: "enroll-token",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.enrollmentToken).toBe("enroll-token");
    }
  });

  it("rejects unknown keys (strict object)", () => {
    const result = mfaEnrollStartRequestSchema.safeParse({
      password: "secret123",
      extra: true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects an organizationId key", () => {
    const result = mfaEnrollStartRequestSchema.safeParse({
      password: "secret123",
      organizationId: ORG_ID,
    });
    expect(result.success).toBe(false);
  });
});

describe("mfaEnrollConfirmRequestSchema (D-10)", () => {
  it("accepts code without enrollmentToken", () => {
    const result = mfaEnrollConfirmRequestSchema.safeParse({ code: "123456" });
    expect(result.success).toBe(true);
  });

  it("accepts an optional enrollmentToken", () => {
    const result = mfaEnrollConfirmRequestSchema.safeParse({
      code: "123456",
      enrollmentToken: "enroll-token",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.enrollmentToken).toBe("enroll-token");
    }
  });

  it("rejects unknown keys (strict object)", () => {
    const result = mfaEnrollConfirmRequestSchema.safeParse({
      code: "123456",
      extra: true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects an organizationId key", () => {
    const result = mfaEnrollConfirmRequestSchema.safeParse({
      code: "123456",
      organizationId: ORG_ID,
    });
    expect(result.success).toBe(false);
  });
});

describe("mfaDisableRequestSchema (D-10)", () => {
  it("accepts a non-empty password and code", () => {
    const result = mfaDisableRequestSchema.safeParse({
      password: "secret123",
      code: "123456",
    });
    expect(result.success).toBe(true);
  });

  it("requires non-empty password and code", () => {
    expect(mfaDisableRequestSchema.safeParse({ password: "", code: "123456" }).success).toBe(
      false,
    );
    expect(mfaDisableRequestSchema.safeParse({ password: "secret123", code: "" }).success).toBe(
      false,
    );
    expect(mfaDisableRequestSchema.safeParse({ password: "secret123", code: "   " }).success).toBe(
      false,
    );
  });

  it("rejects unknown keys and organizationId (strict object)", () => {
    expect(
      mfaDisableRequestSchema.safeParse({
        password: "secret123",
        code: "123456",
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      mfaDisableRequestSchema.safeParse({
        password: "secret123",
        code: "123456",
        organizationId: ORG_ID,
      }).success,
    ).toBe(false);
  });
});

describe("mfaRegenerateRecoveryCodesRequestSchema (D-10)", () => {
  it("accepts a non-empty password and code", () => {
    const result = mfaRegenerateRecoveryCodesRequestSchema.safeParse({
      password: "secret123",
      code: "XXXXX-XXXXX",
    });
    expect(result.success).toBe(true);
  });

  it("requires non-empty password and code", () => {
    expect(
      mfaRegenerateRecoveryCodesRequestSchema.safeParse({ password: "", code: "123456" }).success,
    ).toBe(false);
    expect(
      mfaRegenerateRecoveryCodesRequestSchema.safeParse({ password: "secret123", code: "" }).success,
    ).toBe(false);
  });

  it("rejects unknown keys and organizationId (strict object)", () => {
    expect(
      mfaRegenerateRecoveryCodesRequestSchema.safeParse({
        password: "secret123",
        code: "123456",
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      mfaRegenerateRecoveryCodesRequestSchema.safeParse({
        password: "secret123",
        code: "123456",
        organizationId: ORG_ID,
      }).success,
    ).toBe(false);
  });
});

describe("mfaPolicySchema (D-16)", () => {
  it("accepts optional and instance with an empty roleIds array", () => {
    for (const requirement of ["optional", "instance"] as const) {
      const result = mfaPolicySchema.safeParse({ requirement, roleIds: [] });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual({ requirement, roleIds: [] });
      }
    }
  });

  it("accepts roles with UUID roleIds", () => {
    const result = mfaPolicySchema.safeParse({ requirement: "roles", roleIds: [UUID_A] });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.roleIds).toEqual([UUID_A]);
    }
  });

  it("rejects unknown keys and organizationId (strict object)", () => {
    expect(
      mfaPolicySchema.safeParse({ requirement: "optional", roleIds: [], extra: true }).success,
    ).toBe(false);
    expect(
      mfaPolicySchema.safeParse({
        requirement: "optional",
        roleIds: [],
        organizationId: ORG_ID,
      }).success,
    ).toBe(false);
  });

  it("rejects invalid requirement values", () => {
    expect(mfaPolicySchema.safeParse({ requirement: "required", roleIds: [] }).success).toBe(false);
    expect(mfaPolicySchema.safeParse({ requirement: "all", roleIds: [] }).success).toBe(false);
  });

  it("rejects non-UUID roleIds", () => {
    const result = mfaPolicySchema.safeParse({
      requirement: "roles",
      roleIds: ["not-a-uuid"],
    });
    expect(result.success).toBe(false);
  });

  it("normalizes roleIds to deduped ascending order", () => {
    const result = mfaPolicySchema.safeParse({
      requirement: "roles",
      roleIds: [UUID_B, UUID_A, UUID_B, UUID_A],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.roleIds).toEqual([UUID_A, UUID_B]);
    }
  });
});

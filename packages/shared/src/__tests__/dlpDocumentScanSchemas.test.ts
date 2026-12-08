// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  DLP_ENTITY_CLASSES,
  dlpEntityClassSchema,
  dlpScanJobPayloadSchema,
  dlpEvalResultSchema,
  dlpEvalRunResponseSchema,
  dlpBackfillRequestSchema,
  dlpBackfillResponseSchema,
  dlpUnmaskQuerySchema,
} from "../schemas/dlpDocumentScan.schema";
import { PERMISSION_NAMES, DEFAULT_ROLES, DEFAULT_ROLE_MENU_SECTIONS } from "../constants/permissions";

const validUUID = "550e8400-e29b-41d4-a716-446655440000";

// ─── DLP_ENTITY_CLASSES / dlpEntityClassSchema ─────────────────────

describe("DLP_ENTITY_CLASSES", () => {
  it("carries the fixed five-class vocabulary in canonical order", () => {
    expect([...DLP_ENTITY_CLASSES]).toEqual([
      "PERSON",
      "ADDRESS",
      "FINANCIAL",
      "GOV_ID",
      "CONTACT",
    ]);
  });

  it("rejects an unknown class value", () => {
    expect(dlpEntityClassSchema.safeParse("SECRET").success).toBe(false);
    expect(dlpEntityClassSchema.safeParse("person").success).toBe(false);
  });

  it("accepts every declared class", () => {
    for (const cls of DLP_ENTITY_CLASSES) {
      expect(dlpEntityClassSchema.safeParse(cls).success).toBe(true);
    }
  });
});

// ─── dlpScanJobPayloadSchema (D-01) ────────────────────────────────

describe("dlpScanJobPayloadSchema", () => {
  const validPayload = {
    documentId: validUUID,
    workspaceId: "ws-1",
    organizationId: "org-1",
  };

  it("accepts a valid payload", () => {
    const result = dlpScanJobPayloadSchema.safeParse(validPayload);
    expect(result.success).toBe(true);
  });

  it("rejects a non-uuid documentId", () => {
    const result = dlpScanJobPayloadSchema.safeParse({
      ...validPayload,
      documentId: "not-a-uuid",
    });
    expect(result.success).toBe(false);
  });

  it("rejects an empty workspaceId", () => {
    const result = dlpScanJobPayloadSchema.safeParse({
      ...validPayload,
      workspaceId: "",
    });
    expect(result.success).toBe(false);
  });
});

// ─── dlpEvalResultSchema (D-11, discriminated noRun union) ─────────

describe("dlpEvalResultSchema", () => {
  it("parses the no-run arm ({ noRun: true, passed: false })", () => {
    const result = dlpEvalResultSchema.safeParse({ noRun: true, passed: false });
    expect(result.success).toBe(true);
  });

  it("parses the full-result arm in the fixed perClass order", () => {
    const result = dlpEvalResultSchema.safeParse({
      passed: true,
      fpRate: 0,
      totalChecks: 42,
      perClass: [
        { entityClass: "PERSON", detected: 5, expected: 5, falsePositives: 0 },
        { entityClass: "ADDRESS", detected: 3, expected: 3, falsePositives: 0 },
        { entityClass: "FINANCIAL", detected: 2, expected: 2, falsePositives: 0 },
        { entityClass: "GOV_ID", detected: 4, expected: 4, falsePositives: 0 },
        { entityClass: "CONTACT", detected: 1, expected: 1, falsePositives: 0 },
      ],
      lastRun: "2026-09-19T06:00:00.000Z",
      nerMode: "stub",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a perClass row with an unknown entityClass", () => {
    const result = dlpEvalResultSchema.safeParse({
      passed: true,
      fpRate: 0,
      totalChecks: 1,
      perClass: [
        { entityClass: "NOPE", detected: 0, expected: 0, falsePositives: 0 },
      ],
      lastRun: "2026-09-19T06:00:00.000Z",
      nerMode: "stub",
    });
    expect(result.success).toBe(false);
  });

  it("rejects the flat shape without noRun semantics (missing metrics)", () => {
    // A flat object that is neither arm: no noRun discriminator + no metrics.
    const result = dlpEvalResultSchema.safeParse({ passed: false });
    expect(result.success).toBe(false);
  });

  it("rejects a malformed no-run arm (missing the passed literal)", () => {
    // noRun=true without passed:false matches NEITHER arm (the full-result
    // arm requires noRun false/absent) — the discriminator rejects it.
    const result = dlpEvalResultSchema.safeParse({ noRun: true });
    expect(result.success).toBe(false);
  });
});

// ─── dlpEvalRunResponseSchema ──────────────────────────────────────

describe("dlpEvalRunResponseSchema", () => {
  it("parses a full result carrying durationSeconds", () => {
    const result = dlpEvalRunResponseSchema.safeParse({
      passed: true,
      fpRate: 0.1,
      totalChecks: 10,
      perClass: [],
      lastRun: "2026-09-19T06:00:00.000Z",
      nerMode: "live",
      durationSeconds: 12.5,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a response without durationSeconds", () => {
    const result = dlpEvalRunResponseSchema.safeParse({
      passed: true,
      fpRate: 0.1,
      totalChecks: 10,
      perClass: [],
      lastRun: "2026-09-19T06:00:00.000Z",
      nerMode: "live",
    });
    expect(result.success).toBe(false);
  });
});

// ─── dlpBackfillRequestSchema / dlpBackfillResponseSchema (D-12) ───

describe("dlpBackfillRequestSchema", () => {
  it("accepts an absent body (empty-body trigger)", () => {
    expect(dlpBackfillRequestSchema.safeParse(undefined).success).toBe(true);
  });

  it("accepts an empty object", () => {
    expect(dlpBackfillRequestSchema.safeParse({}).success).toBe(true);
  });
});

describe("dlpBackfillResponseSchema", () => {
  it("accepts { enqueued, skipped, totalEligible, errors }", () => {
    const result = dlpBackfillResponseSchema.safeParse({
      enqueued: 3,
      skipped: 1,
      totalEligible: 4,
      errors: [],
    });
    expect(result.success).toBe(true);
  });

  it("rejects a negative enqueued count", () => {
    const result = dlpBackfillResponseSchema.safeParse({
      enqueued: -1,
      skipped: 0,
      totalEligible: 0,
      errors: [],
    });
    expect(result.success).toBe(false);
  });
});

// ─── dlpUnmaskQuerySchema (D-10) ───────────────────────────────────

describe("dlpUnmaskQuerySchema", () => {
  it("coerces ?unmask=true", () => {
    const result = dlpUnmaskQuerySchema.safeParse({ unmask: "true" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.unmask).toBe(true);
  });

  it("rejects ?unmask=1 (strict literal union — no truthy-string coercion)", () => {
    const result = dlpUnmaskQuerySchema.safeParse({ unmask: "1" });
    expect(result.success).toBe(false);
  });

  it("tolerates an absent query param", () => {
    const result = dlpUnmaskQuerySchema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("coerces ?unmask=false to FALSE (never the Boolean()-inverse trap)", () => {
    const result = dlpUnmaskQuerySchema.safeParse({ unmask: "false" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.unmask).toBe(false);
  });

  it("rejects a non-boolean value — ?unmask=banana is NOT an unmask attempt (T-192-21, plan 04 tightening)", () => {
    const result = dlpUnmaskQuerySchema.safeParse({ unmask: "banana" });
    expect(result.success).toBe(false);
  });
});

// ─── dlp:unmask permission (D-10 / Phase 190 D-07 precedent) ──────

describe("dlp:unmask permission", () => {
  it("is declared in PERMISSION_NAMES", () => {
    expect(PERMISSION_NAMES).toContain("dlp:unmask");
  });

  it("is the 36th permission entry (37th is Phase 195 mcp:oauth:manage; 38th/39th are Phase 198 connector:manage/connector:view; 40th is Phase 202 plugins:manage; 41st is Phase 206 agency:users:manage; 42nd is Phase 209 user:costs:manage; 43rd is Phase 213 eventlog:read)", () => {
    expect(PERMISSION_NAMES[35]).toBe("dlp:unmask");
    // Phase 195 (MCPO-01 D-15): the array grew to 37 with mcp:oauth:manage
    // appended AFTER dlp:unmask — dlp:unmask keeps its index-36 position.
    // Phase 198 (ECCO-01 D-04): 37 → 39 with connector:manage/connector:view.
    // Phase 202 (PLGM-05 D-08): 39 → 40 with plugins:manage appended.
    // Phase 206 (AGENCY-03 D-07): 40 → 41 with agency:users:manage appended.
    // Phase 209 (COSTS-02/03 D-09): 41 → 42 with user:costs:manage appended.
    // Phase 213 (VIS-01/03 D-01): 42 → 43 with eventlog:read appended (after
    // user:costs:manage — 0-based index 42).
    // Phase 214 (VIS-04/05 D-01): 43 → 44 with analytics:read appended (after
    // eventlog:read — 0-based index 43; append-only keeps every index pin
    // above stable).
    // Quick 261005-scn (WOWN-01 D-02): 44 → 45 with widget:manage appended
    // (after analytics:read — 0-based index 44; same append-only discipline).
    // Phase 221 (PRIVLOG-03): 45 → 46 with privacy:ledger:read appended —
    // the count-pin bump was missed by that phase's close; flipped here
    // (stale-pin precedent, Phase 223 execution; append-only unchanged).
    // Phase 2 (CORE-04): 46 → 48 with webstudio:read + webstudio:write
    // appended (0-based 46/47; append-only keeps every index pin above stable).
    // Phase 263 (IMG-01, D-12): 48 → 49 with image:generate appended
    // (0-based 48; the same append-only discipline).
    expect(PERMISSION_NAMES.length).toBe(49);
    expect(PERMISSION_NAMES[48]).toBe("image:generate");
    expect(PERMISSION_NAMES[46]).toBe("webstudio:read");
    expect(PERMISSION_NAMES[47]).toBe("webstudio:write");
    expect(PERMISSION_NAMES[36]).toBe("mcp:oauth:manage");
    expect(PERMISSION_NAMES[37]).toBe("connector:manage");
    expect(PERMISSION_NAMES[38]).toBe("connector:view");
    expect(PERMISSION_NAMES[39]).toBe("plugins:manage");
    expect(PERMISSION_NAMES[40]).toBe("agency:users:manage");
    expect(PERMISSION_NAMES[41]).toBe("user:costs:manage");
    expect(PERMISSION_NAMES[42]).toBe("eventlog:read");
    expect(PERMISSION_NAMES[43]).toBe("analytics:read");
  });

  it("DEFAULT_WEB_AGENCY_ROLE gains eventlog:read and the eventLog menu section (Phase 213 D-01/D-02)", () => {
    const agency = DEFAULT_ROLES.find((r) => r.name === "Web Agency");
    expect(agency?.permissions).toContain("eventlog:read");
    expect(DEFAULT_ROLE_MENU_SECTIONS["Web Agency"]).toContain("eventLog");
    // Utente Cloud stays out (D-02 least-privilege: the default user role
    // does NOT gain event-log access).
    const cloud = DEFAULT_ROLES.find((r) => r.name === "Utente Cloud");
    expect(cloud?.permissions).not.toContain("eventlog:read");
  });

  it("DEFAULT_ADMIN_ROLE auto-gains it via the spread", () => {
    const admin = DEFAULT_ROLES.find((r) => r.name === "admin");
    expect(admin?.permissions).toContain("dlp:unmask");
  });

  it("DEFAULT_USER_ROLE does NOT include it (elevated capability)", () => {
    const user = DEFAULT_ROLES.find((r) => r.name === "user");
    expect(user?.permissions).not.toContain("dlp:unmask");
  });
});
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * DLP substitution-report tests (Phase 248 plan 03 — D-15/D-16/D-17).
 *
 * Pins the report-returning substitution that every unmask arm will audit
 * from:
 *   - honest counts: distinct placeholders actually substituted (never
 *     `map.size`) and the total textual occurrences;
 *   - `$`-bearing values inserted literally (function replacer);
 *   - whitespace-variant tokens resolve (the tolerant regex is reachable);
 *   - map entries absent from the text are excluded from both counts;
 *   - the residual-token scan is class-bounded and state-free.
 *
 * The async ladder cases (task 3) reuse the dlpRecompose.test.ts mocking
 * idiom (prisma singleton, rbac resolveWorkspaceRole, logger) because this
 * file exercises the gate ladder, not only the pure substitution.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Prisma mock — lazy holder (jest.mock factories are hoisted above const
// initializers; the factory must not dereference the holder eagerly).
interface MockPrismaShape {
  workspace: { findUnique: jest.Mock };
  chat: { findFirst: jest.Mock };
  userSponsorship: { findMany: jest.Mock };
  document: { findMany: jest.Mock };
  documentRoleAccess: { findMany: jest.Mock };
}
const prismaHolder: { prisma?: MockPrismaShape } = {};
function buildMockPrisma(): MockPrismaShape {
  return {
    workspace: { findUnique: jest.fn() },
    chat: { findFirst: jest.fn() },
    userSponsorship: { findMany: jest.fn() },
    document: { findMany: jest.fn() },
    documentRoleAccess: { findMany: jest.fn() },
  };
}
prismaHolder.prisma = buildMockPrisma();
const mockPrisma = prismaHolder.prisma!;

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  get default() {
    return prismaHolder.prisma;
  },
  withSoftDelete: (where: Record<string, unknown>) => ({ ...where, deletedAt: null }),
}));

const mockResolveWorkspaceRole = jest.fn();
jest.mock("../middleware/rbac", () => ({
  __esModule: true,
  resolveWorkspaceRole: (...args: unknown[]) => mockResolveWorkspaceRole(...args),
}));

// Phase 281 (D-08): destination eligibility is mocked at the service seam —
// the real predicate is pinned by chatSecretVault.test.ts.
const mockIsChatDestinationLocal = jest.fn();
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return {
    ...actual,
    isChatDestinationLocal: (...args: unknown[]) => mockIsChatDestinationLocal(...args),
  };
});

const mockBuildRecompositionMap = jest.fn();
jest.mock("../services/dlpEntityService", () => {
  const actual = jest.requireActual("../services/dlpEntityService");
  return {
    __esModule: true,
    buildRecompositionMap: (...args: unknown[]) => mockBuildRecompositionMap(...args),
    // The pure helpers ride the REAL module (this suite tests them).
    buildPlaceholderRegex: actual.buildPlaceholderRegex,
    placeholderEntityClass: actual.placeholderEntityClass,
    entityClassesOf: actual.entityClassesOf,
    hasResidualPlaceholder: actual.hasResidualPlaceholder,
  };
});

import {
  substituteWithReport,
  recomposeForUserWithReport,
  type RecomposeOptions,
} from "../services/dlpRecomposeService";
import {
  placeholderEntityClass,
  entityClassesOf,
  hasResidualPlaceholder,
} from "../services/dlpEntityService";

const WS_ID = "c0000000-1000-4000-8000-000000000001";
const USER_ID = "c0000000-1000-4000-8000-000000000002";
const CHAT_ID = "c0000000-1000-4000-8000-000000000003";
const DOC_A = "c0000000-1000-4000-8000-00000000000a";
const DOC_B = "c0000000-1000-4000-8000-00000000000b";

/** dlp:unmask-holding user payload (the shape getEffectivePermissions reads). */
const unmaskUser = {
  id: USER_ID,
  roles: [{ role: { name: "editor", permissions: [{ permissionName: "dlp:unmask" }] } }],
};

/** Same shape WITHOUT dlp:unmask. */
const plainUser = {
  id: USER_ID,
  roles: [{ role: { name: "user", permissions: [{ permissionName: "chat:write" }] } }],
};

function baseOpts(overrides: Partial<RecomposeOptions> = {}): RecomposeOptions {
  return {
    citedDocumentIds: [DOC_A],
    attachedDocumentIds: [],
    userId: USER_ID,
    workspaceId: WS_ID,
    chatId: CHAT_ID,
    user: unmaskUser,
    isWidgetSource: false,
    ...overrides,
  };
}

function gateOn() {
  mockPrisma.workspace.findUnique.mockResolvedValue({
    dlpDocumentScanEnabled: true,
    organizationId: "org-test",
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockResolveWorkspaceRole.mockResolvedValue("editor");
  mockPrisma.userSponsorship.findMany.mockResolvedValue([]);
  mockPrisma.documentRoleAccess.findMany.mockResolvedValue([]);
  // Phase 278 (D-08): every cited/attached id is ACL-accessible by default.
  mockPrisma.document.findMany.mockImplementation((args: any) => {
    const ids = Array.isArray(args?.where?.id?.in)
      ? args.where.id.in
      : Array.isArray(args?.where?.AND)
        ? (args.where.AND.find((m: any) => Array.isArray(m?.id?.in))?.id.in ?? [])
        : [];
    return Promise.resolve(ids.map((id: string) => ({ id })));
  });
  mockBuildRecompositionMap.mockResolvedValue(new Map([["[PERSON_1]", "Mario Rossi"]]));
  mockIsChatDestinationLocal.mockResolvedValue(true);
  mockPrisma.chat.findFirst.mockResolvedValue({
    createdBy: USER_ID,
    workspaceId: WS_ID,
    providerId: null,
    model: "",
    deletedAt: null,
  });
  gateOn();
});

describe("substituteWithReport — honest counts (D-16/D-17)", () => {
  it("a single token replaced twice → one distinct placeholder, two occurrences", () => {
    const report = substituteWithReport("[PERSON_1] and [PERSON_1]", new Map([
      ["[PERSON_1]", "Mario Rossi"],
    ]));
    expect(report.placeholders).toEqual(["[PERSON_1]"]);
    expect(report.occurrences).toBe(2);
    expect(report.text).toBe("Mario Rossi and Mario Rossi");
  });

  it("two distinct tokens keep ascending map order in `placeholders`", () => {
    // buildRecompositionMap orders by placeholder ascending, so the map
    // arrives ADDRESS before PERSON.
    const report = substituteWithReport("[PERSON_1] — [ADDRESS_1]", new Map([
      ["[ADDRESS_1]", "Via Roma 1"],
      ["[PERSON_1]", "Mario Rossi"],
    ]));
    expect(report.placeholders).toEqual(["[ADDRESS_1]", "[PERSON_1]"]);
    expect(report.occurrences).toBe(2);
    expect(report.text).toBe("Mario Rossi — Via Roma 1");
  });

  it("a map entry absent from the text is excluded from both counts", () => {
    const report = substituteWithReport("Only [PERSON_1] here.", new Map([
      ["[PERSON_1]", "Mario Rossi"],
      ["[ADDRESS_1]", "Via Roma 1"],
    ]));
    expect(report.placeholders).toEqual(["[PERSON_1]"]);
    expect(report.occurrences).toBe(1);
    expect(report.text).toBe("Only Mario Rossi here.");
  });

  it("counts against the ORIGINAL text — an inserted value cannot fabricate a later match", () => {
    // The first replacement inserts the literal token text "[PERSON_2]";
    // pass 1 already counted against the original text (which did NOT
    // contain it), so the value is never re-masked/re-replaced.
    const report = substituteWithReport("Start [PERSON_1] end.", new Map([
      ["[PERSON_1]", "[PERSON_2]"],
      ["[PERSON_2]", "Should not appear"],
    ]));
    expect(report.placeholders).toEqual(["[PERSON_1]"]);
    expect(report.occurrences).toBe(1);
    expect(report.text).toBe("Start [PERSON_2] end.");
  });

  it("a value containing a token that ALSO occurs in the original text is never re-substituted", () => {
    // [ADDRESS_1] sorts before [PERSON_1], and its resolved value embeds
    // [PERSON_1], which also occurs later in the original text. An
    // implementation that replaced on the evolving string would corrupt the
    // inserted value and inflate the replacement count; the single-pass
    // splice against the original text must not (T-248-05).
    const report = substituteWithReport("[ADDRESS_1] at [PERSON_1]", new Map([
      ["[ADDRESS_1]", "via [PERSON_1] street"],
      ["[PERSON_1]", "Mario"],
    ]));
    expect(report.text).toBe("via [PERSON_1] street at Mario");
    expect(report.placeholders).toEqual(["[ADDRESS_1]", "[PERSON_1]"]);
    expect(report.occurrences).toBe(2);
  });
});

describe("substituteWithReport — $-bearing values stay literal (Pitfall 2 / T-248-05)", () => {
  it.each(["$&", "$1", "$'", "$`", "$`$&$1"])(
    "value %s is inserted literally and the token is gone",
    (value) => {
      const report = substituteWithReport("Value: [PERSON_1].", new Map([
        ["[PERSON_1]", value],
      ]));
      expect(report.text).toBe(`Value: ${value}.`);
      expect(report.text).not.toContain("[PERSON_1]");
      expect(report.placeholders).toEqual(["[PERSON_1]"]);
      expect(report.occurrences).toBe(1);
    },
  );
});

describe("substituteWithReport — tolerant regex is reachable (Pitfall 3)", () => {
  it("resolves whitespace variants the old includes pre-check skipped", () => {
    const report = substituteWithReport(
      "[PERSON_ 1] and [ PERSON_1 ] and [person_1]",
      new Map([["[PERSON_1]", "Mario Rossi"]]),
    );
    expect(report.placeholders).toEqual(["[PERSON_1]"]);
    expect(report.occurrences).toBe(3);
    expect(report.text).toBe("Mario Rossi and Mario Rossi and Mario Rossi");
  });
});

describe("placeholderEntityClass — last-underscore class split (D-16)", () => {
  it("resolves GOV_ID through the LAST underscore", () => {
    expect(placeholderEntityClass("[GOV_ID_2]")).toBe("GOV_ID");
  });

  it("returns null for an unknown class rather than guessing", () => {
    expect(placeholderEntityClass("[UNKNOWN_1]")).toBeNull();
  });

  it("returns null when the token carries no numeric suffix", () => {
    expect(placeholderEntityClass("[PERSON]")).toBeNull();
  });
});

describe("entityClassesOf — distinct classes in incoming order (D-16)", () => {
  it("dedupes and preserves order", () => {
    expect(
      entityClassesOf(["[PERSON_1]", "[PERSON_2]", "[ADDRESS_1]"]),
    ).toEqual(["PERSON", "ADDRESS"]);
  });

  it("drops unknown classes", () => {
    expect(entityClassesOf(["[UNKNOWN_1]", "[CONTACT_2]"])).toEqual(["CONTACT"]);
  });
});

describe("hasResidualPlaceholder — class-bounded, state-free (D-15/Pitfall 4)", () => {
  it("recognizes a canonical token", () => {
    expect(hasResidualPlaceholder("... [PERSON_1] ...")).toBe(true);
  });

  it("recognizes a whitespace variant", () => {
    expect(hasResidualPlaceholder("... [ per son_1 ] ...")).toBe(true);
  });

  it("does not treat ordinary bracketed prose as a residual token", () => {
    expect(hasResidualPlaceholder("an ordinary [note]")).toBe(false);
    expect(hasResidualPlaceholder("see [UNKNOWN_1]")).toBe(false);
  });

  it("returns the same answer on repeated calls with the same input", () => {
    const text = "... [ADDRESS_1] ...";
    expect(hasResidualPlaceholder(text)).toBe(true);
    expect(hasResidualPlaceholder(text)).toBe(true);
    const clean = "nothing masked here";
    expect(hasResidualPlaceholder(clean)).toBe(false);
    expect(hasResidualPlaceholder(clean)).toBe(false);
  });
});

describe("recomposeForUserWithReport — honest report on a real substitution", () => {
  it("returns both counts, classes, request scope and outcome", async () => {
    mockBuildRecompositionMap.mockResolvedValue(new Map([
      ["[ADDRESS_1]", "Via Roma 1"],
      ["[PERSON_1]", "Mario Rossi"],
    ]));
    const { text, report } = await recomposeForUserWithReport(
      "[PERSON_1] and [PERSON_1] live in [ADDRESS_1].",
      baseOpts({ citedDocumentIds: [DOC_A], attachedDocumentIds: [DOC_B] }),
    );
    expect(text).toBe("Mario Rossi and Mario Rossi live in Via Roma 1.");
    expect(report).toEqual({
      documentIds: [DOC_A, DOC_B],
      placeholders: ["[ADDRESS_1]", "[PERSON_1]"],
      entityClasses: ["ADDRESS", "PERSON"],
      distinctCount: 2,
      occurrences: 3,
      outcome: "full",
    });
  });

  it("marks outcome partial when a known-class token has no map entry", async () => {
    const { text, report } = await recomposeForUserWithReport(
      "[PERSON_1] and [ADDRESS_1]",
      baseOpts(),
    );
    expect(text).toBe("Mario Rossi and [ADDRESS_1]");
    expect(report?.distinctCount).toBe(1);
    expect(report?.occurrences).toBe(1);
    expect(report?.outcome).toBe("partial");
  });

  it("gate passes but zero placeholders match → report null, text unchanged (D-03)", async () => {
    mockBuildRecompositionMap.mockResolvedValue(new Map([["[ADDRESS_1]", "Via Roma 1"]]));
    const input = "Only [PERSON_1] here.";
    const { text, report } = await recomposeForUserWithReport(input, baseOpts());
    expect(text).toBe(input);
    expect(report).toBeNull();
  });
});

describe("recomposeForUserWithReport — report is null on every gate miss (D-03)", () => {
  it("widget source → null, and the entity map is never loaded", async () => {
    const input = "Il cliente [PERSON_1].";
    const { text, report } = await recomposeForUserWithReport(
      input,
      baseOpts({ isWidgetSource: true }),
    );
    expect(text).toBe(input);
    expect(report).toBeNull();
    expect(mockBuildRecompositionMap).not.toHaveBeenCalled();
    expect(mockPrisma.workspace.findUnique).not.toHaveBeenCalled();
  });

  it("no cited/attached documents → null, no toggle read, no map", async () => {
    const input = "Il cliente [PERSON_1].";
    const { text, report } = await recomposeForUserWithReport(
      input,
      baseOpts({ citedDocumentIds: [], attachedDocumentIds: [] }),
    );
    expect(text).toBe(input);
    expect(report).toBeNull();
    expect(mockPrisma.workspace.findUnique).not.toHaveBeenCalled();
    expect(mockBuildRecompositionMap).not.toHaveBeenCalled();
  });

  it("workspace toggle off → null", async () => {
    mockPrisma.workspace.findUnique.mockResolvedValue({ dlpDocumentScanEnabled: false });
    const input = "Il cliente [PERSON_1].";
    const { text, report } = await recomposeForUserWithReport(input, baseOpts());
    expect(text).toBe(input);
    expect(report).toBeNull();
    expect(mockBuildRecompositionMap).not.toHaveBeenCalled();
  });

  it("missing dlp:unmask → null", async () => {
    mockResolveWorkspaceRole.mockResolvedValue("viewer");
    const input = "Il cliente [PERSON_1].";
    const { text, report } = await recomposeForUserWithReport(
      input,
      baseOpts({ user: plainUser }),
    );
    expect(text).toBe(input);
    expect(report).toBeNull();
    expect(mockBuildRecompositionMap).not.toHaveBeenCalled();
  });

  it("empty entity map → null", async () => {
    mockBuildRecompositionMap.mockResolvedValue(new Map());
    const input = "Il cliente [PERSON_1].";
    const { text, report } = await recomposeForUserWithReport(input, baseOpts());
    expect(text).toBe(input);
    expect(report).toBeNull();
  });

  it("thrown buildRecompositionMap → input unchanged, report null (fail-closed)", async () => {
    mockBuildRecompositionMap.mockRejectedValue(new Error("db down"));
    const input = "Il cliente [PERSON_1].";
    const { text, report } = await recomposeForUserWithReport(input, baseOpts());
    expect(text).toBe(input);
    expect(report).toBeNull();
  });
});

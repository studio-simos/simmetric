// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * DLP unmask audit seam tests (Phase 248 plan 02 — UNMASK-02 / UNMASK-04).
 *
 * Pins the properties the whole audit path rests on:
 *   - the write: one `create` call naming every column, primitives only
 *   - the skip arms: zero substitutions and a missing tenant org are no-ops
 *   - the fail-open arm: a rejected audit write never rejects the caller
 *   - the no-leak sentinel: no resolved value reaches the create args or logs
 *
 * Prisma and the logger are mocked; these suites are Postgres-free.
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
  dlpUnmaskEvent: { create: jest.Mock };
}
const prismaHolder: { prisma?: MockPrismaShape } = {};
function buildMockPrisma(): MockPrismaShape {
  return {
    dlpUnmaskEvent: { create: jest.fn() },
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

import { logger } from "../utils/logger";
import {
  recordUnmaskEvent,
  type RecordUnmaskEventInput,
} from "../services/dlpUnmaskEventService";

const ORG_ID = "a0000000-1000-4000-8000-000000000001";
const WS_ID = "c0000000-1000-4000-8000-000000000001";
const USER_ID = "c0000000-1000-4000-8000-000000000002";
const CHAT_ID = "c0000000-1000-4000-8000-00000000000c";
const DOC_A = "c0000000-1000-4000-8000-00000000000a";

/** The plaintext fixture that must never survive into a row or a log. */
const RESOLVED_VALUE = "Mario Rossi";

function fullInput(overrides: Partial<RecordUnmaskEventInput> = {}): RecordUnmaskEventInput {
  return {
    organizationId: ORG_ID,
    workspaceId: WS_ID,
    actorUserId: USER_ID,
    chatId: CHAT_ID,
    surface: "chat",
    outcome: "full",
    documentIds: [DOC_A],
    placeholders: ["[PERSON_1]"],
    entityClasses: ["PERSON"],
    distinctCount: 1,
    occurrences: 2,
    ...overrides,
  };
}

/** All logger calls, serialized — the V7 no-PII sentinel. */
function serializedLogCalls(): string {
  return JSON.stringify([
    ...(logger.info as jest.Mock).mock.calls,
    ...(logger.warn as jest.Mock).mock.calls,
    ...(logger.error as jest.Mock).mock.calls,
    ...(logger.debug as jest.Mock).mock.calls,
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.dlpUnmaskEvent.create.mockResolvedValue({});
});

describe("recordUnmaskEvent — the write (D-02, UNMASK-02)", () => {
  it("writes exactly one row naming every column, primitives only", async () => {
    const input = fullInput();

    await recordUnmaskEvent(input);

    expect(mockPrisma.dlpUnmaskEvent.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.dlpUnmaskEvent.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        workspaceId: WS_ID,
        actorUserId: USER_ID,
        chatId: CHAT_ID,
        surface: "chat",
        outcome: "full",
        documentIds: [DOC_A],
        placeholders: ["[PERSON_1]"],
        entityClasses: ["PERSON"],
        distinctCount: 1,
        occurrences: 2,
      },
    });

    // The serialized create args are the type-level defense rendered at
    // runtime: no resolved value, no plaintext-bearing field name.
    const serializedCreate = JSON.stringify(mockPrisma.dlpUnmaskEvent.create.mock.calls);
    expect(serializedCreate).not.toContain(RESOLVED_VALUE);
    expect(serializedCreate).not.toContain("original");
  });

  it("persists placeholder tokens verbatim as ASCII (no transform)", async () => {
    const tokens = ["[PERSON_1]", "[ADDRESS_2]", "[GOV_ID_1]"];

    await recordUnmaskEvent(
      fullInput({ placeholders: tokens, distinctCount: tokens.length }),
    );

    const data = mockPrisma.dlpUnmaskEvent.create.mock.calls[0][0].data;
    expect(data.placeholders).toEqual(tokens);
    // Byte-identical: no normalization, no length transform.
    for (const token of tokens) {
      expect(data.placeholders).toContain(token);
    }
  });

  it("omits chatId as null for the preview arm", async () => {
    await recordUnmaskEvent(fullInput({ surface: "preview", chatId: undefined }));

    const data = mockPrisma.dlpUnmaskEvent.create.mock.calls[0][0].data;
    expect(data.chatId).toBeNull();
    expect(data.surface).toBe("preview");
  });
});

describe("recordUnmaskEvent — skip arms (D-03, D-06)", () => {
  it("zero substitutions (empty placeholders) write nothing and emit no warning", async () => {
    await recordUnmaskEvent(
      fullInput({ placeholders: [], entityClasses: [], distinctCount: 0, occurrences: 0 }),
    );

    expect(mockPrisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("zero distinctCount with non-empty placeholders also writes nothing", async () => {
    await recordUnmaskEvent(fullInput({ distinctCount: 0 }));

    expect(mockPrisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("missing organizationId writes nothing and emits exactly one counts-only warning", async () => {
    await recordUnmaskEvent(fullInput({ organizationId: "" }));

    expect(mockPrisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message] = (logger.warn as jest.Mock).mock.calls[0];
    expect(message).toContain("no organizationId");
    const serialized = serializedLogCalls();
    expect(serialized).not.toContain(RESOLVED_VALUE);
    expect(serialized).not.toContain("[PERSON_1]");
  });
});

describe("recordUnmaskEvent — fail-open arm (D-04, UNMASK-04)", () => {
  it("a rejected create leaves the caller resolved with one loud counts-only error", async () => {
    mockPrisma.dlpUnmaskEvent.create.mockRejectedValue(new Error("db down"));

    const fixture = fullInput({ placeholders: ["[PERSON_1]"], entityClasses: ["PERSON"] });

    // The caller awaits the seam; a rejected audit write must not reject it.
    await expect(recordUnmaskEvent(fixture)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledTimes(1);
    const [message, meta] = (logger.error as jest.Mock).mock.calls[0];
    expect(message).toBe(
      "[dlp-unmask] AUDIT WRITE FAILED — unmask succeeded, event NOT recorded",
    );
    expect(meta).toMatchObject({
      error: "db down",
      workspaceId: WS_ID,
      actorUserId: USER_ID,
      surface: "chat",
      distinctCount: 1,
      occurrences: 2,
    });

    const serialized = serializedLogCalls();
    expect(serialized).not.toContain(RESOLVED_VALUE);
    expect(serialized).not.toContain("originalEncrypted");
    expect(serialized).not.toContain("[PERSON_1]");
  });
});

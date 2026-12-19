// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 249 (LOCK-03, T-249-36): defense-in-depth slug guard at the `wiki_write`
 * tool boundary.
 *
 * The `wiki_write` skill is the earliest place an LLM-supplied slug enters the
 * system. Before this guard, a hostile slug (`../etc/passwd`) was passed
 * straight to `generatePreview`, which creates a `WikiEditRun`. This suite pins
 * that the SAME shared `SLUG_PATTERN` now refuses it — and, crucially, that the
 * refusal happens BEFORE `generatePreview` (and before the RBAC lookup), so a
 * hostile slug costs no database work.
 *
 * TDD RED phase: on the unfixed boundary the hostile slug reaches
 * `generatePreview`, so the hostile case fails.
 */
import "./helpers/setupEnv";

// Mock Prisma singleton
jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

// Mock wikiWriteService — the sink the guard must shield
jest.mock("../services/wikiWriteService", () => ({
  generatePreview: jest.fn(),
}));

// Mock logger so importing the module does not boot winston transports
jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// Mock env to avoid process.exit on missing vars
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret",
    EMBEDDING_MODEL: "test-model",
  })),
}));

// Mock the remaining builtinSkills dependencies so only the registration side
// effects run (no connector surface, no search backend, no FTS).
jest.mock("../services/hybridSearchService", () => ({
  hybridSearchWithRerank: jest.fn(),
}));
jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
  upsertSystemConfigRow: jest.fn(),
}));
jest.mock("../utils/collectorDispatchAgent", () => ({
  collectorDispatchAgent: jest.fn(),
}));
jest.mock("../services/archivePageService", () => ({
  getPage: jest.fn(),
  getPages: jest.fn(),
}));
jest.mock("../services/webSearchService", () => ({
  searchWeb: jest.fn(),
}));
jest.mock("../services/ftsService", () => ({
  MULTI_CONFIG_PLAINTO_TSQUERY: "plainto_tsquery('english', q)",
}));
jest.mock("../agent/connectors/skills", () => ({}));

import { SLUG_MESSAGE, SLUG_PATTERN } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { generatePreview } from "../services/wikiWriteService";
import { getSkill } from "../agent/skills";
// Importing builtinSkills triggers registerSkill() side effects for all skills
import "../agent/builtinSkills";

const mockedGeneratePreview = generatePreview as unknown as jest.Mock;
const mockedFindUnique = prisma.user.findUnique as jest.Mock;
const mockedWorkspaceFindFirst = prisma.workspace.findFirst as jest.Mock;
const mockedArchiveFindMany = prisma.archive.findMany as jest.Mock;

const WORKSPACE_ID = "ws-1";
const USER_ID = "u-1";

function grantArchiveWrite() {
  mockedFindUnique.mockResolvedValue({
    id: USER_ID,
    roles: [
      {
        role: {
          name: "admin",
          permissions: [{ permissionName: "archive:write" }],
        },
      },
    ],
  });
}

async function runWikiWrite(
  slug: string,
  overrides: Record<string, unknown> = {},
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  const skill = getSkill("wiki_write");
  if (!skill) throw new Error("wiki_write skill not registered");
  return skill.execute({
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    content: "Body",
    // Deterministic archiveId (the skill's preferred source) so the flow
    // reaches — and is gated at — the slug check rather than short-circuiting
    // on the archiveId presence check.
    archiveId: "archive-1",
    visibleUserIds: null,
    metadata: { slug, action: "create" },
    ...overrides,
  } as any);
}

beforeEach(() => {
  jest.clearAllMocks();
  grantArchiveWrite();
  mockedWorkspaceFindFirst.mockReset().mockResolvedValue({ organizationId: "org-1" });
  mockedArchiveFindMany.mockReset().mockResolvedValue([{ id: "archive-1" }]);
  mockedGeneratePreview.mockResolvedValue({
    id: "run-1",
    previewJson: { destructive: false, diff: {} },
  });
});

describe("Phase 249 / LOCK-03: wiki_write tool-boundary slug guard (T-249-36)", () => {
  it("refuses a hostile slug before generatePreview is called (no preview run, no DB work)", async () => {
    // Sanity: the fixture really is non-conforming.
    expect(SLUG_PATTERN.test("../etc/passwd")).toBe(false);

    const result = await runWikiWrite("../etc/passwd");

    expect(result.success).toBe(false);
    expect(result.error).toBe(SLUG_MESSAGE);
    // The load-bearing assertion: the sink was never reached.
    expect(mockedGeneratePreview).not.toHaveBeenCalled();
    // The guard runs before the RBAC lookup, so a hostile slug learns nothing
    // about permissions and costs no database round-trip.
    expect(mockedFindUnique).not.toHaveBeenCalled();
    // CR-02: archive validation also runs after the slug guard.
    expect(mockedWorkspaceFindFirst).not.toHaveBeenCalled();
    expect(mockedArchiveFindMany).not.toHaveBeenCalled();
  });

  it("still previews a conforming slug through generatePreview", async () => {
    expect(SLUG_PATTERN.test("valid-slug-1")).toBe(true);

    const result = await runWikiWrite("valid-slug-1");

    expect(result.success).toBe(true);
    expect(mockedGeneratePreview).toHaveBeenCalledTimes(1);
    expect(mockedGeneratePreview.mock.calls[0]![1]).toBe("valid-slug-1");
    expect(result.data).toMatchObject({ runId: "run-1" });
  });

  it("rejects an archive that does not resolve to the workspace organization without calling generatePreview", async () => {
    mockedArchiveFindMany.mockResolvedValueOnce([]);

    const result = await runWikiWrite("valid-slug-1");

    expect(result.success).toBe(false);
    expect(result.error).toBe("Archive not found or not accessible");
    expect(mockedArchiveFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["archive-1"] }, organizationId: "org-1", deletedAt: null },
      select: { id: true },
    });
    expect(mockedGeneratePreview).not.toHaveBeenCalled();
  });

  it("falls back to metadata.archiveId when params.archiveId is absent and previews the validated id", async () => {
    mockedArchiveFindMany.mockResolvedValueOnce([{ id: "archive-meta" }]);

    const result = await runWikiWrite("valid-slug-1", {
      archiveId: undefined,
      metadata: { slug: "valid-slug-1", action: "create", archiveId: "archive-meta" },
    });

    expect(result.success).toBe(true);
    expect(mockedArchiveFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["archive-meta"] }, organizationId: "org-1", deletedAt: null },
      select: { id: true },
    });
    expect(mockedGeneratePreview).toHaveBeenCalledTimes(1);
    expect(mockedGeneratePreview.mock.calls[0]![0]).toBe("archive-meta");
  });
});

describe("CR-01: wiki_write per-user archive visibility", () => {
  it("non-admin cannot preview-write another user's archive", async () => {
    mockedArchiveFindMany.mockResolvedValueOnce([]);

    const result = await runWikiWrite("valid-slug-1", {
      visibleUserIds: [USER_ID],
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe("Archive not found or not accessible");
    expect(mockedArchiveFindMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["archive-1"] },
        organizationId: "org-1",
        deletedAt: null,
        createdBy: { in: [USER_ID] },
      },
      select: { id: true },
    });
    expect(mockedGeneratePreview).not.toHaveBeenCalled();
  });

  it("admin (visibleUserIds null) resolves the archive org-wide", async () => {
    const result = await runWikiWrite("valid-slug-1", { visibleUserIds: null });

    expect(result.success).toBe(true);
    expect(mockedGeneratePreview).toHaveBeenCalledTimes(1);
    const where = mockedArchiveFindMany.mock.calls[0]![0].where;
    expect(where).not.toHaveProperty("createdBy");
  });

  it("explicit undefined visibleUserIds fails closed without DB or preview call", async () => {
    const result = await runWikiWrite("valid-slug-1", { visibleUserIds: undefined });

    expect(result.success).toBe(false);
    expect(result.error).toBe("Archive not found or not accessible");
    expect(mockedArchiveFindMany).not.toHaveBeenCalled();
    expect(mockedGeneratePreview).not.toHaveBeenCalled();
  });

  it("empty visibleUserIds array fails closed without DB or preview call", async () => {
    const result = await runWikiWrite("valid-slug-1", { visibleUserIds: [] });

    expect(result.success).toBe(false);
    expect(result.error).toBe("Archive not found or not accessible");
    expect(mockedArchiveFindMany).not.toHaveBeenCalled();
    expect(mockedGeneratePreview).not.toHaveBeenCalled();
  });
});

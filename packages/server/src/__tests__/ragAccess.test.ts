// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 (RBAC-02, D-05/D-10, T-274-11/T-274-12) — rag_search access
 * filter over workspace-sourced retrieval results.
 *
 * Pins:
 *  - both workspace FTS and vector hits whose documentId fails
 *    `documentAccessWhere` are dropped from `sources` AND `data`;
 *  - an allowed workspace hit survives;
 *  - archive pseudo-workspace results (source "archive" or an `archive:<id>`
 *    metadata.sourceWorkspaceId) pass through untouched and are never part of
 *    the document access query;
 *  - when the document access query throws, workspace results are dropped
 *    fail-closed with a warn while archive results survive.
 *
 * Uses the REAL accessService over mocked prisma (real `documentAccessWhere`
 * arms, real visibility scope) and mocked hybridSearchService.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: <T extends object>(where: T): T => where,
  };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/hybridSearchService", () => ({
  hybridSearchWithRerank: jest.fn(),
  multiWorkspaceHybridSearch: jest.fn(),
  hybridSearch: jest.fn(),
}));

jest.mock("../services/archivePageService", () => ({
  getPage: jest.fn(),
}));

jest.mock("../services/wikiWriteService", () => ({
  generatePreview: jest.fn(),
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret",
    EMBEDDING_MODEL: "test-model",
  })),
}));

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getSetting } from "../services/systemConfigService";
import { hybridSearchWithRerank } from "../services/hybridSearchService";
import { getSkill } from "../agent/skills";
// Importing builtinSkills triggers registerSkill() side effects for all skills.
import "../agent/builtinSkills";
import type { HybridSearchResult } from "../services/hybridSearchService";
import type { SkillParams, SkillResult } from "../agent/skills";

const mockedHybridSearch = hybridSearchWithRerank as unknown as jest.Mock;

const WORKSPACE_ID = "ws-1";
const USER_ID = "actor-274-09";
const ADMIN_USER_ID = "admin-rag-274";
const ADMIN_ACTOR_USER = {
  id: ADMIN_USER_ID,
  username: "admin",
  roles: [
    {
      role: {
        name: "admin",
        permissions: [{ permissionName: "admin:settings" }],
      },
    },
  ],
  permissionOverrides: [],
};
let privacyMode: "full" | "explicit" | "none" = "explicit";
const ALLOWED_DOC = "doc-allowed-274";
const DENIED_FTS_DOC = "doc-denied-fts-274";
const DENIED_VEC_DOC = "doc-denied-vec-274";
const ARCHIVE_DOC = "arch-doc-274";
const ARCHIVE_ID = "a1a1a1a1-1111-1111-1111-111111111111";

const ALLOWED_DOC_IDS = new Set([ALLOWED_DOC]);

function makeResult(overrides: Partial<HybridSearchResult> & { chunkId: string }): HybridSearchResult {
  return {
    documentId: ALLOWED_DOC,
    documentName: "Doc",
    chunkText: `content ${overrides.chunkId}`,
    score: 0.9,
    source: "both",
    chunkIndex: 0,
    metadata: {},
    ...overrides,
  };
}

function makeWorkspaceResult(chunkId: string, documentId: string, source: HybridSearchResult["source"], chunkText: string): HybridSearchResult {
  return makeResult({
    chunkId,
    documentId,
    documentName: `ws-${chunkId}`,
    source,
    chunkText,
    metadata: { sourceWorkspaceId: WORKSPACE_ID },
  });
}

function makeArchiveUnionResult(chunkId: string, documentId = ARCHIVE_DOC): HybridSearchResult {
  return makeResult({
    chunkId,
    documentId,
    documentName: `archive-${chunkId}`,
    source: "both",
    chunkText: `archive content ${chunkId}`,
    metadata: { sourceWorkspaceId: `archive:${ARCHIVE_ID}`, pageSlug: "guide" },
  });
}

function aclRoleArms(userId: string) {
  return [
    {
      roleAccess: { some: { role: "viewer" } },
      workspace: {
        deletedAt: null,
        OR: [
          {
            accessGrants: {
              some: { userId, role: { in: ["owner", "editor", "viewer"] } },
            },
          },
          {
            accessGrants: { none: { userId } },
            project: { accessGrants: { some: { userId } } },
          },
        ],
      },
    },
    {
      roleAccess: { some: { role: "editor" } },
      workspace: {
        deletedAt: null,
        OR: [
          {
            accessGrants: { some: { userId, role: { in: ["owner", "editor"] } } },
          },
          {
            accessGrants: { none: { userId } },
            project: { accessGrants: { some: { userId } } },
          },
        ],
      },
    },
    {
      roleAccess: { some: { role: "owner" } },
      workspace: {
        deletedAt: null,
        accessGrants: { some: { userId, role: "owner" } },
      },
    },
  ];
}

function documentAccessWhereLiteral(
  userId: string,
  creator: string | { in: string[] },
) {
  return {
    deletedAt: null,
    OR: [
      { workspace: { project: { createdBy: creator } } },
      {
        AND: [
          { aclMode: { not: "roles" } },
          {
            OR: [
              { workspace: { accessGrants: { some: { userId } } } },
              { workspace: { project: { accessGrants: { some: { userId } } } } },
            ],
          },
        ],
      },
      { AND: [{ aclMode: "roles" }, { OR: aclRoleArms(userId) }] },
    ],
  };
}

function baseParams(overrides: Partial<SkillParams> = {}): SkillParams {
  return {
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    query: "test query",
    ...overrides,
  };
}

/** Document access mock: only ALLOWED_DOC passes the predicate. */
function allowOnlyAllowedDoc() {
  return ({ where }: any) => {
    const requested: string[] = where?.AND?.[0]?.id?.in ?? [];
    return Promise.resolve(requested.filter((id) => ALLOWED_DOC_IDS.has(id)).map((id) => ({ id })));
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  (getSetting as jest.Mock).mockImplementation((key: string) => {
    if (key === "ADMIN_PRIVACY_MODE") return Promise.resolve({ key, value: privacyMode });
    if (key === "rag_min_score_ratio") return Promise.resolve({ key, value: "0" });
    return Promise.resolve({ key, value: "" });
  });
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({
    id: USER_ID,
    roles: [],
    permissionOverrides: [],
  });
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.document.findMany as jest.Mock).mockImplementation(allowOnlyAllowedDoc());
  mockedHybridSearch.mockResolvedValue([]);
});

describe("Phase 274 rag_search workspace document access filter (D-05/D-10)", () => {
  it("drops inaccessible workspace FTS and vector hits from sources and data; keeps the allowed hit", async () => {
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("fts-denied", DENIED_FTS_DOC, "fts", "SECRET-FTS-CONTENT"),
      makeWorkspaceResult("vec-denied", DENIED_VEC_DOC, "vector", "SECRET-VECTOR-CONTENT"),
      makeWorkspaceResult("allowed", ALLOWED_DOC, "both", "ALLOWED-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(baseParams())) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources![0]!.documentId).toBe(ALLOWED_DOC);
    expect(result.sources![0]!.chunkText).toBe("ALLOWED-CONTENT");
    expect(result.data as string).toContain("ALLOWED-CONTENT");
    expect(result.data as string).not.toContain("SECRET-FTS-CONTENT");
    expect(result.data as string).not.toContain("SECRET-VECTOR-CONTENT");

    // The predicate was queried once with the shared documentAccessWhere arms.
    expect(prisma.document.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[0]).toEqual({
      id: { in: [DENIED_FTS_DOC, DENIED_VEC_DOC, ALLOWED_DOC] },
    });
    expect(arg.where.AND[1]).toEqual(
      documentAccessWhereLiteral(USER_ID, { in: [USER_ID] }),
    );
    expect(arg.select).toEqual({ id: true });
  });

  it("keeps workspace-scoped grounding for the service-account actor (connector/widget runs)", async () => {
    const SERVICE_ACCOUNT_ID = "service-account-274";
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: SERVICE_ACCOUNT_ID,
      username: "widget-service",
      roles: [],
      permissionOverrides: [],
    });
    (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) => {
      const requested: string[] = where?.AND?.[0]?.id?.in ?? [];
      return Promise.resolve(requested.map((id) => ({ id })));
    });
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("conn-1", ALLOWED_DOC, "both", "CONNECTOR-CONTENT"),
      makeWorkspaceResult("conn-2", DENIED_FTS_DOC, "fts", "CONNECTOR-CONTENT-2"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({ userId: SERVICE_ACCOUNT_ID }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(2);
    expect(result.data as string).toContain("CONNECTOR-CONTENT");
    // The service account has no role/grant/ownership: the filter is the
    // workspace scope (never the empty per-user OR arms).
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[0]).toEqual({
      id: { in: [ALLOWED_DOC, DENIED_FTS_DOC] },
    });
    expect(arg.where.AND[1]).toEqual({
      deletedAt: null,
      workspaceId: WORKSPACE_ID,
    });
  });

  it("forwards organizationId to resolveAccessContext (per-organization ADMIN_PRIVACY_MODE)", async () => {
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("allowed", ALLOWED_DOC, "both", "ALLOWED-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({ organizationId: "org-42" }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(getSetting).toHaveBeenCalledWith("ADMIN_PRIVACY_MODE", "org-42");
  });

  it("archive union results pass through untouched and are never sent through the document filter", async () => {
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("allowed", ALLOWED_DOC, "both", "ALLOWED-CONTENT"),
      makeArchiveUnionResult("arch-1", DENIED_FTS_DOC),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({ attachedArchiveIds: [ARCHIVE_ID] }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(2);
    const archiveSource = result.sources!.find((s) => s.documentName === "archive-arch-1");
    expect(archiveSource).toBeDefined();
    expect((archiveSource as { source?: string }).source).toBe("archive");

    // The archive document id is NOT part of the access query.
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[0]).toEqual({ id: { in: [ALLOWED_DOC] } });
  });

  it("archive fallback results (source archive) survive with no workspace results and no document query", async () => {
    mockedHybridSearch
      .mockResolvedValueOnce([]) // workspace call
      .mockResolvedValueOnce([
        makeResult({
          chunkId: "fallback-1",
          documentId: ARCHIVE_DOC,
          documentName: "fallback-archive",
          source: "both",
          chunkText: "FALLBACK-ARCHIVE-CONTENT",
          metadata: {},
        }),
      ]); // bound archive fallback

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(baseParams({ archiveId: ARCHIVE_ID }))) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources![0]!.documentId).toBe(ARCHIVE_DOC);
    expect(result.data as string).toContain("FALLBACK-ARCHIVE-CONTENT");
    expect(prisma.document.findMany).not.toHaveBeenCalled();
  });

  it("explicit and none-mode admins without a grant drop ungranted workspace hits identically", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(ADMIN_ACTOR_USER);
    (prisma.document.findMany as jest.Mock).mockResolvedValue([]);
    mockedHybridSearch.mockResolvedValue([
      makeWorkspaceResult("admin-denied", ALLOWED_DOC, "fts", "SECRET-ADMIN-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");

    privacyMode = "explicit";
    const explicit = (await skill.execute(
      baseParams({ userId: ADMIN_USER_ID }),
    )) as SkillResult;
    privacyMode = "none";
    const none = (await skill.execute(
      baseParams({ userId: ADMIN_USER_ID }),
    )) as SkillResult;

    expect(explicit.success).toBe(true);
    expect(none.success).toBe(true);
    expect(explicit.sources).toHaveLength(0);
    expect(none.sources).toHaveLength(0);
    expect(none.data).toEqual(explicit.data);

    const explicitArg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    const noneArg = (prisma.document.findMany as jest.Mock).mock.calls[1][0];
    expect(noneArg.where).toEqual(explicitArg.where);
    // Admin terminal scope → literal self id in the creator arm, plus grant arms.
    expect(explicitArg.where.AND[1]).toEqual(
      documentAccessWhereLiteral(ADMIN_USER_ID, ADMIN_USER_ID),
    );
  });

  it("a granted admin includes the document in explicit and none", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(ADMIN_ACTOR_USER);
    (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) => {
      const requested: string[] = where?.AND?.[0]?.id?.in ?? [];
      const accessArm = where?.AND?.[1];
      // Default-mode arm: OR[1].AND[1].OR[0] is the WorkspaceAccess grant leg.
      const grantArm =
        accessArm?.OR?.[1]?.AND?.[1]?.OR?.[0]?.workspace?.accessGrants?.some;
      if (grantArm?.userId !== ADMIN_USER_ID) return Promise.resolve([]);
      return Promise.resolve(requested.map((id) => ({ id })));
    });
    mockedHybridSearch.mockResolvedValue([
      makeWorkspaceResult("admin-granted", ALLOWED_DOC, "both", "GRANTED-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const result = (await skill.execute(
        baseParams({ userId: ADMIN_USER_ID }),
      )) as SkillResult;
      expect(result.success).toBe(true);
      expect(result.sources).toHaveLength(1);
      expect(result.sources![0]!.documentId).toBe(ALLOWED_DOC);
      expect(result.data as string).toContain("GRANTED-CONTENT");
    }
  });

  it("an owner non-admin keeps the document in explicit and none", async () => {
    (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) => {
      const requested: string[] = where?.AND?.[0]?.id?.in ?? [];
      const accessArm = where?.AND?.[1];
      const ownerArm = accessArm?.OR?.[0]?.workspace?.project?.createdBy?.in ?? [];
      if (!ownerArm.includes(USER_ID)) return Promise.resolve([]);
      return Promise.resolve(requested.map((id) => ({ id })));
    });
    mockedHybridSearch.mockResolvedValue([
      makeWorkspaceResult("owner-doc", ALLOWED_DOC, "both", "OWNER-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");

    for (const mode of ["explicit", "none"] as const) {
      privacyMode = mode;
      const result = (await skill.execute(baseParams())) as SkillResult;
      expect(result.success).toBe(true);
      expect(result.sources).toHaveLength(1);
      expect(result.data as string).toContain("OWNER-CONTENT");
    }
  });

  it("full-mode admin bypasses the document access arms (legacy)", async () => {
    privacyMode = "full";
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(ADMIN_ACTOR_USER);
    (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) => {
      const requested: string[] = where?.AND?.[0]?.id?.in ?? [];
      return Promise.resolve(requested.map((id) => ({ id })));
    });
    mockedHybridSearch.mockResolvedValue([
      makeWorkspaceResult("admin-full", ALLOWED_DOC, "both", "FULL-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({ userId: ADMIN_USER_ID }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.data as string).toContain("FULL-CONTENT");
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[1]).toEqual({ deletedAt: null });
  });

  it("fails closed when the document access query throws: workspace results dropped, archive results kept, warn logged", async () => {
    (prisma.document.findMany as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("allowed", ALLOWED_DOC, "both", "ALLOWED-CONTENT"),
      makeArchiveUnionResult("arch-1"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({ attachedArchiveIds: [ARCHIVE_ID] }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources![0]!.documentId).toBe(ARCHIVE_DOC);
    expect(result.data as string).toContain("archive content arch-1");
    expect(result.data as string).not.toContain("ALLOWED-CONTENT");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("[rag_search] document access filter failed"),
    );
  });
});

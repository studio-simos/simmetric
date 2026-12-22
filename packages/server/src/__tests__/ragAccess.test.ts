// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 274 / 278 (RBAC-02/RBAC-04, D-05/D-09/D-10/D-11) — rag_search
 * retrieval access evaluated through the shared document allowlist.
 *
 * Pins:
 *  - rag_search resolves the visible-document allowlist before retrieval
 *    (documentAccessWhere for acting-user runs, documentRetrievalWhere for
 *    workspace-bound widget/connector runs) and passes documentIds to
 *    hybridSearchWithRerank;
 *  - workspace results outside the allowlist are dropped fail-closed while
 *    archive pseudo-workspace results pass through untouched;
 *  - a service-account actor with retrievalPrincipalId resolves the OWNER
 *    AccessContext; no isServiceAccount fail-open branch remains;
 *  - an anonymous retrieval (ctx null) sees workspace-mode documents only;
 *  - resolution failures log a content-free resolution_error decision and
 *    fall back to [] (workspace fail-closed, archive survives);
 *  - admin privacy-mode semantics (explicit/none filtered, full bypass).
 *
 * Uses the REAL accessService over mocked prisma (real predicates) and
 * mocked hybridSearchService.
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
import { resolveRetrievalDocumentIds } from "../services/accessService";
import { getSkill } from "../agent/skills";
// Importing builtinSkills triggers registerSkill() side effects for all skills.
import "../agent/builtinSkills";
import type { HybridSearchResult } from "../services/hybridSearchService";
import type { SkillParams, SkillResult } from "../agent/skills";

const mockedHybridSearch = hybridSearchWithRerank as unknown as jest.Mock;

const WORKSPACE_ID = "ws-1";
const USER_ID = "actor-274-09";
const SERVICE_ACCOUNT_ID = "service-account-274";
const OWNER_ID = "owner-278";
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

let visibleWorkspaceDocIds: string[] = [ALLOWED_DOC];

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

function documentRetrievalWhereLiteral(
  userId: string,
  creator: string | { in: string[] },
) {
  return {
    workspaceId: WORKSPACE_ID,
    deletedAt: null,
    OR: [
      { aclMode: { not: "roles" } },
      { workspace: { project: { createdBy: creator } } },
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

/** Document allowlist mock returning the current visibleWorkspaceDocIds. */
function allowVisibleDocs() {
  return () => Promise.resolve(visibleWorkspaceDocIds.map((id) => ({ id })));
}

beforeEach(() => {
  jest.clearAllMocks();
  privacyMode = "explicit";
  visibleWorkspaceDocIds = [ALLOWED_DOC];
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
  (prisma.document.findMany as jest.Mock).mockImplementation(allowVisibleDocs());
  mockedHybridSearch.mockResolvedValue([]);
});

describe("Phase 278 rag_search workspace document allowlist (D-05/D-09/D-10/D-11)", () => {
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

    // Allowlist resolved once with the shared predicate (acting-user strict).
    expect(prisma.document.findMany).toHaveBeenCalledTimes(1);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      AND: [{ workspaceId: WORKSPACE_ID }, documentAccessWhereLiteral(USER_ID, { in: [USER_ID] })],
    });
    expect(arg.select).toEqual({ id: true });

    expect(mockedHybridSearch).toHaveBeenCalledWith("test query", WORKSPACE_ID, 5, {
      documentIds: [ALLOWED_DOC],
    });
    expect(logger.debug).toHaveBeenCalledWith("Retrieval ACL decision", {
      surface: "rag_search",
      actorId: USER_ID,
      workspaceId: WORKSPACE_ID,
      allowedDocumentCount: 1,
      reason: "role_filtered",
    });
  });

  it("service-account actor with retrievalPrincipalId resolves the owner AccessContext (workspace-bound); allowed roles doc survives, denied dropped", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: OWNER_ID,
      roles: [],
      permissionOverrides: [],
    });
    visibleWorkspaceDocIds = [ALLOWED_DOC];
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("owner-allowed", ALLOWED_DOC, "both", "OWNER-ALLOWED-CONTENT"),
      makeWorkspaceResult("owner-denied", DENIED_FTS_DOC, "fts", "SECRET-OWNER-DENIED"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({
        userId: SERVICE_ACCOUNT_ID,
        retrievalPrincipalId: OWNER_ID,
        retrievalWorkspaceBound: true,
      }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(1);
    expect(result.sources![0]!.documentId).toBe(ALLOWED_DOC);
    expect(result.data as string).toContain("OWNER-ALLOWED-CONTENT");
    expect(result.data as string).not.toContain("SECRET-OWNER-DENIED");

    // The owner principal's AccessContext was loaded (not the service account).
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: OWNER_ID } }),
    );
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual(
      documentRetrievalWhereLiteral(OWNER_ID, { in: [OWNER_ID] }),
    );
    expect(mockedHybridSearch).toHaveBeenCalledWith("test query", WORKSPACE_ID, 5, {
      documentIds: [ALLOWED_DOC],
    });
    expect(logger.debug).toHaveBeenCalledWith("Retrieval ACL decision", {
      surface: "rag_search",
      actorId: OWNER_ID,
      workspaceId: WORKSPACE_ID,
      allowedDocumentCount: 1,
      reason: "workspace_bound",
    });
  });

  it("service account without retrievalPrincipalId has no fail-open branch (strict documentAccessWhere)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: SERVICE_ACCOUNT_ID,
      username: "widget-service",
      roles: [],
      permissionOverrides: [],
    });
    visibleWorkspaceDocIds = [];
    mockedHybridSearch.mockResolvedValueOnce([
      makeWorkspaceResult("conn-1", ALLOWED_DOC, "both", "CONNECTOR-CONTENT"),
    ]);

    const skill = getSkill("rag_search");
    if (!skill) throw new Error("rag_search skill not registered");
    const result = (await skill.execute(
      baseParams({ userId: SERVICE_ACCOUNT_ID }),
    )) as SkillResult;

    expect(result.success).toBe(true);
    expect(result.sources).toHaveLength(0);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    // No `{ deletedAt: null, workspaceId }` service-account shortcut: the
    // normal user-scoped predicate is composed.
    expect(arg.where).toEqual({
      AND: [
        { workspaceId: WORKSPACE_ID },
        documentAccessWhereLiteral(SERVICE_ACCOUNT_ID, { in: [SERVICE_ACCOUNT_ID] }),
      ],
    });
    expect(mockedHybridSearch).toHaveBeenCalledWith("test query", WORKSPACE_ID, 5, {
      documentIds: [],
    });
  });

  it("anonymous retrieval (ctx null, no principal) sees only workspace-mode documents", async () => {
    (prisma.document.findMany as jest.Mock).mockImplementation(({ where }: any) =>
      Promise.resolve(
        where?.aclMode?.not === "roles" ? [{ id: "ws-mode-doc" }] : [{ id: "roles-doc" }],
      ),
    );

    const ids = await resolveRetrievalDocumentIds(null, WORKSPACE_ID, {
      surface: "widget_search",
      workspaceBound: false,
    });

    expect(ids).toEqual(["ws-mode-doc"]);
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      workspaceId: WORKSPACE_ID,
      deletedAt: null,
      aclMode: { not: "roles" },
    });
    expect(logger.debug).toHaveBeenCalledWith("Retrieval ACL decision", {
      surface: "widget_search",
      actorId: "anonymous",
      workspaceId: WORKSPACE_ID,
      allowedDocumentCount: 1,
      reason: "anonymous_workspace_only",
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

  it("archive union results pass through untouched while workspace results are filtered", async () => {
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

    expect(mockedHybridSearch).toHaveBeenCalledWith(
      "test query",
      [WORKSPACE_ID, `archive:${ARCHIVE_ID}`],
      5,
      { documentIds: [ALLOWED_DOC] },
    );
    // The allowlist query is scoped to the workspace (no per-id query).
    const arg = (prisma.document.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[0]).toEqual({ workspaceId: WORKSPACE_ID });
  });

  it("archive fallback results survive with no workspace results; fallback call stays unfiltered", async () => {
    mockedHybridSearch
      .mockResolvedValueOnce([]) // workspace/union call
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
    // Allowlist resolution still ran once before retrieval.
    expect(prisma.document.findMany).toHaveBeenCalledTimes(1);
    // Archive fallback call keeps its 3-arg form (filters never forwarded).
    expect(mockedHybridSearch).toHaveBeenNthCalledWith(2, "test query", `archive:${ARCHIVE_ID}`, 5);
  });

  it("explicit and none-mode admins without a grant drop ungranted workspace hits identically", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(ADMIN_ACTOR_USER);
    visibleWorkspaceDocIds = [];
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
      const accessArm = where?.AND?.[1];
      const grantArm = accessArm?.OR?.[1]?.AND?.[1]?.OR?.[0]?.workspace?.accessGrants?.some;
      if (grantArm?.userId !== ADMIN_USER_ID) return Promise.resolve([]);
      return Promise.resolve([{ id: ALLOWED_DOC }]);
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
      const accessArm = where?.AND?.[1];
      const ownerArm = accessArm?.OR?.[0]?.workspace?.project?.createdBy?.in ?? [];
      if (!ownerArm.includes(USER_ID)) return Promise.resolve([]);
      return Promise.resolve([{ id: ALLOWED_DOC }]);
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
    visibleWorkspaceDocIds = [ALLOWED_DOC];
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

  it("fails closed when the allowlist query throws: workspace results dropped, archive results kept, resolution_error logged", async () => {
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
    expect(mockedHybridSearch).toHaveBeenCalledWith(
      "test query",
      [WORKSPACE_ID, `archive:${ARCHIVE_ID}`],
      5,
      { documentIds: [] },
    );
    expect(logger.warn).toHaveBeenCalledWith("Retrieval ACL decision", {
      surface: "rag_search",
      actorId: USER_ID,
      workspaceId: WORKSPACE_ID,
      allowedDocumentCount: 0,
      reason: "resolution_error",
    });
  });
});

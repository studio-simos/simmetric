// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 278 (RBAC-04, D-09/D-10/D-11) — server RAG retrieval ACL contract.
 *
 * Covers:
 *  - ftsSearch allowedDocumentIds bound Prisma.sql predicate + empty short-circuit;
 *  - hybridSearch empty-allowlist short-circuit, archive pseudo-workspace
 *    exclusion and the fail-closed ACL backstop (independent of the fail-open
 *    metadata backstop);
 *  - resolveRetrievalDocumentIds content-free decision logs, reason matrix and
 *    fail-closed defaults for ctx === null at every workspaceBound value;
 *  - documentRetrievalWhere precedence-aware ACL arms (WorkspaceAccess shadows
 *    ProjectAccess) and soft-deleted workspace exclusion.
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

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn().mockResolvedValue({ value: undefined }),
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret",
  })),
}));

jest.mock("axios", () => ({
  post: jest.fn(),
  create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock("../services/rerankService", () => ({
  rerankCandidates: jest.fn(async (_q: string, candidates: unknown[]) => candidates),
}));

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { ftsSearch } from "../services/ftsService";
import { hybridSearch } from "../services/hybridSearchService";
import {
  documentRetrievalWhere,
  resolveRetrievalDocumentIds,
  type AccessContext,
} from "../services/accessService";

const mockQueryRaw = prisma.$queryRaw as jest.Mock;
const mockDocumentFindMany = prisma.document.findMany as jest.Mock;
const mockWorkspaceFindUnique = prisma.workspace.findUnique as jest.Mock;
const mockAxiosPost = require("axios").post as jest.Mock;

/**
 * The mocked $queryRaw receives nested Prisma.sql/Prisma.empty objects (the
 * real client flattens them). Flatten them here so assertions see the same
 * SQL text and bound values production sends.
 */
function flattenRawSql(args: unknown[]): { sqlText: string; values: unknown[] } {
  const strings: string[] = [];
  const values: unknown[] = [];
  const [rawStrings, ...rest] = args;
  if (Array.isArray(rawStrings)) strings.push(...(rawStrings as string[]));
  const visitValue = (v: unknown): void => {
    if (
      v !== null &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      "strings" in v &&
      "values" in v
    ) {
      const sql = v as { strings: string[]; values: unknown[] };
      strings.push(...sql.strings);
      sql.values.forEach(visitValue);
      return;
    }
    values.push(v);
  };
  rest.forEach(visitValue);
  return { sqlText: strings.join("?"), values };
}

function makeCtx(overrides: Partial<AccessContext> = {}): AccessContext {
  return {
    actor: { userId: "user-1" },
    mode: "explicit",
    isAdmin: false,
    bypassAdmin: false,
    scope: { visibleUserIds: ["user-1"] },
    isServiceAccount: false,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQueryRaw.mockReset();
  mockQueryRaw.mockResolvedValue([]);
  mockDocumentFindMany.mockReset();
  mockDocumentFindMany.mockResolvedValue([]);
  mockWorkspaceFindUnique.mockReset();
  mockWorkspaceFindUnique.mockResolvedValue({ name: "Test Workspace" });
  mockAxiosPost.mockReset();
  mockAxiosPost.mockResolvedValue({ data: { results: [] } });
});

describe("Phase 278 — ftsSearch allowedDocumentIds bound SQL predicate", () => {
  it("empty allowlist returns [] with zero $queryRaw calls", async () => {
    const results = await ftsSearch("hello", "ws-1", 10, undefined, []);
    expect(results).toEqual([]);
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("non-empty allowlist binds the array in d.\"id\" = ANY and excludes restricted rows", async () => {
    const rows = [
      {
        chunkId: "doc-a-0",
        documentId: "doc-a",
        workspaceId: "ws-1",
        documentName: "Doc A",
        chunkText: "allowed text",
        rank: 0.7,
      },
      {
        chunkId: "doc-b-0",
        documentId: "doc-b",
        workspaceId: "ws-1",
        documentName: "Doc B",
        chunkText: "restricted text",
        rank: 0.6,
      },
    ];
    // Simulate Postgres applying the bound ANY parameter.
    mockQueryRaw.mockImplementation(async (...rawArgs: unknown[]) => {
      const { values } = flattenRawSql(rawArgs);
      const bound = values.find((v) => Array.isArray(v)) as string[] | undefined;
      return bound ? rows.filter((r) => bound.includes(r.documentId)) : rows;
    });

    const results = await ftsSearch("hello", "ws-1", 10, undefined, ["doc-a"]);

    expect(results.map((r) => r.documentId)).toEqual(["doc-a"]);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const { sqlText, values } = flattenRawSql(mockQueryRaw.mock.calls[0] as unknown[]);
    expect(sqlText).toContain('d."id" = ANY(');
    // IDs are bound parameters — never embedded in the query text.
    expect(sqlText).not.toContain("doc-a");
    expect(sqlText).not.toContain("doc-b");
    expect(values).toEqual(expect.arrayContaining([["doc-a"]]));
  });

  it("absent allowedDocumentIds keeps the existing query shape (no ANY clause)", async () => {
    await ftsSearch("hello", "ws-1", 10);
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const { sqlText } = flattenRawSql(mockQueryRaw.mock.calls[0] as unknown[]);
    expect(sqlText).not.toContain('d."id" = ANY(');
  });
});

describe("Phase 278 — hybridSearch documentIds propagation and backstop", () => {
  it("hybridSearch with documentIds [] skips collector and FTS entirely", async () => {
    const results = await hybridSearch("hello", "ws-1", 10, { documentIds: [] });
    expect(results).toEqual([]);
    expect(mockAxiosPost).not.toHaveBeenCalled();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("archive pseudo-workspace skips the ACL filter and forwards no document filters", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        results: [
          {
            id: "page-1-0",
            score: 0.9,
            text: "archive page text",
            metadata: { documentId: "page-1", documentName: "Page 1" },
          },
        ],
      },
    });

    const results = await hybridSearch("hello", "archive:abc-123", 10, {
      documentIds: ["doc-allowed"],
    });

    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [, body] = mockAxiosPost.mock.calls[0];
    expect(Object.keys(body)).not.toContain("filters");
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const { sqlText } = flattenRawSql(mockQueryRaw.mock.calls[0] as unknown[]);
    expect(sqlText).not.toContain('d."id" = ANY(');
    expect(results.map((r) => r.documentId)).toContain("page-1");
  });

  it("drops a collector result outside documentIds via the ACL backstop (metadata backstop disabled)", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        results: [
          {
            id: "allowed-0",
            score: 0.9,
            text: "allowed text",
            metadata: { documentId: "doc-allowed", documentName: "Allowed" },
          },
          {
            id: "denied-0",
            score: 0.8,
            text: "SECRET-RESTRICTED",
            metadata: { documentId: "doc-denied", documentName: "Denied" },
          },
        ],
      },
    });

    const results = await hybridSearch("hello", "ws-1", 10, {
      documentIds: ["doc-allowed"],
    });

    expect(results.map((r) => r.documentId)).toEqual(["doc-allowed"]);
    expect(JSON.stringify(results)).not.toContain("SECRET-RESTRICTED");
  });

  it("ACL backstop still drops denied results when the metadata backstop errors (fail-open metadata never weakens ACL)", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        results: [
          {
            id: "allowed-0",
            score: 0.9,
            text: "allowed text",
            metadata: { documentId: "doc-allowed", documentName: "Allowed" },
          },
          {
            id: "denied-0",
            score: 0.8,
            text: "SECRET-RESTRICTED",
            metadata: { documentId: "doc-denied", documentName: "Denied" },
          },
        ],
      },
    });
    mockDocumentFindMany.mockImplementation(async (args: any) => {
      if (args?.where?.id?.in !== undefined && args?.select?.name === undefined) {
        throw new Error("DB down");
      }
      return [];
    });

    const results = await hybridSearch("hello", "ws-1", 10, {
      documentTypes: ["pdf"],
      documentIds: ["doc-allowed"],
    });

    expect(results.map((r) => r.documentId)).toEqual(["doc-allowed"]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("metadata-filter backstop"),
    );
  });
});

describe("Phase 278 — resolveRetrievalDocumentIds fail-closed and audit logs", () => {
  it("emits content-free structured decision logs with the reason matrix", async () => {
    const cases: Array<{
      ctx: AccessContext | null;
      opts?: { workspaceBound?: boolean; surface?: string };
      rows: Array<{ id: string }>;
      expectedReason: string;
      expectedActor: string;
      expectedCount: number;
    }> = [
      {
        ctx: makeCtx({ bypassAdmin: true }),
        opts: { surface: "rag_search" },
        rows: [{ id: "doc-1" }],
        expectedReason: "admin_bypass",
        expectedActor: "user-1",
        expectedCount: 1,
      },
      {
        ctx: null,
        opts: { surface: "widget_search", workspaceBound: true },
        rows: [{ id: "ws-doc" }],
        expectedReason: "anonymous_workspace_only",
        expectedActor: "anonymous",
        expectedCount: 1,
      },
      {
        ctx: makeCtx(),
        opts: { surface: "rag_search", workspaceBound: true },
        rows: [{ id: "doc-1" }],
        expectedReason: "workspace_bound",
        expectedActor: "user-1",
        expectedCount: 1,
      },
      {
        ctx: makeCtx(),
        opts: { surface: "rag_search" },
        rows: [{ id: "doc-1" }],
        expectedReason: "role_filtered",
        expectedActor: "user-1",
        expectedCount: 1,
      },
      {
        ctx: makeCtx(),
        opts: { surface: "memory" },
        rows: [],
        expectedReason: "empty_allowlist",
        expectedActor: "user-1",
        expectedCount: 0,
      },
    ];

    const debugMock = logger.debug as jest.Mock;
    for (const c of cases) {
      debugMock.mockClear();
      mockDocumentFindMany.mockReset();
      mockDocumentFindMany.mockResolvedValue(c.rows);
      const ids = await resolveRetrievalDocumentIds(c.ctx, "ws-1", c.opts);
      expect(ids).toEqual(c.rows.map((r) => r.id));
      expect(debugMock).toHaveBeenCalledWith("Retrieval ACL decision", {
        surface: c.opts?.surface ?? "retrieval",
        actorId: c.expectedActor,
        workspaceId: "ws-1",
        allowedDocumentCount: c.expectedCount,
        reason: c.expectedReason,
      });
      const logged = debugMock.mock.calls[0][1] as Record<string, unknown>;
      expect(Object.keys(logged).sort()).toEqual([
        "actorId",
        "allowedDocumentCount",
        "reason",
        "surface",
        "workspaceId",
      ]);
      expect(logged).not.toHaveProperty("query");
      expect(logged).not.toHaveProperty("chunkText");
      expect(logged).not.toHaveProperty("documentName");
      expect(logged).not.toHaveProperty("content");
    }
  });

  it("ctx === null is fail-closed for workspaceBound false and omitted: workspace-mode-only predicate, empty when none", async () => {
    for (const opts of [{ workspaceBound: false }, {}, undefined] as const) {
      mockDocumentFindMany.mockReset();
      mockDocumentFindMany.mockResolvedValue([{ id: "ws-mode-doc" }]);
      const ids = await resolveRetrievalDocumentIds(null, "ws-1", opts as any);
      expect(ids).toEqual(["ws-mode-doc"]);
      const arg = mockDocumentFindMany.mock.calls[0][0];
      expect(arg.where).toEqual({
        workspaceId: "ws-1",
        deletedAt: null,
        aclMode: { not: "roles" },
      });
      expect(arg.where).toBeDefined();
      expect(arg.where.workspaceId).toBe("ws-1");
      expect(arg.select).toEqual({ id: true });
    }

    mockDocumentFindMany.mockReset();
    mockDocumentFindMany.mockResolvedValue([]);
    await expect(resolveRetrievalDocumentIds(null, "ws-1", { workspaceBound: false })).resolves.toEqual([]);
    await expect(resolveRetrievalDocumentIds(null, "ws-1")).resolves.toEqual([]);
  });

  it("ctx non-null with workspaceBound false composes { AND: [{ workspaceId }, documentAccessWhere(ctx)] }", async () => {
    mockDocumentFindMany.mockResolvedValue([{ id: "doc-1" }]);
    await resolveRetrievalDocumentIds(makeCtx(), "ws-1");
    const arg = mockDocumentFindMany.mock.calls[0][0];
    expect(arg.where.AND[0]).toEqual({ workspaceId: "ws-1" });
    expect(arg.where.AND[1]).toEqual(documentAccessWhereLiteral("user-1", "user-1"));
    expect(arg.select).toEqual({ id: true });
  });
});

/**
 * Literal mirror of documentAccessWhere for a non-admin self-scope actor
 * (visibleUserIds [self] → creatorArm returns { in: [self] }).
 */
function documentAccessWhereLiteral(userId: string, creatorSelf: string) {
  return {
    deletedAt: null,
    OR: [
      { workspace: { project: { createdBy: { in: [creatorSelf] } } } },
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
      {
        AND: [
          { aclMode: "roles" },
          {
            OR: [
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
                      accessGrants: {
                        some: { userId, role: { in: ["owner", "editor"] } },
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
                roleAccess: { some: { role: "owner" } },
                workspace: {
                  deletedAt: null,
                  accessGrants: { some: { userId, role: "owner" } },
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("Phase 278 — documentRetrievalWhere precedence-aware ACL arms", () => {
  it("ctx null returns workspace-mode-only predicate", () => {
    expect(documentRetrievalWhere(null, "ws-1")).toEqual({
      workspaceId: "ws-1",
      deletedAt: null,
      aclMode: { not: "roles" },
    });
  });

  it("bypassAdmin returns every non-deleted workspace document", () => {
    expect(documentRetrievalWhere(makeCtx({ bypassAdmin: true }), "ws-1")).toEqual({
      workspaceId: "ws-1",
      deletedAt: null,
    });
  });

  it("non-bypass composes workspace binding + workspace-mode + creator + precedence-aware role arms", () => {
    const where = documentRetrievalWhere(makeCtx(), "ws-1") as any;
    expect(where.workspaceId).toBe("ws-1");
    expect(where.deletedAt).toBeNull();
    expect(where.OR[0]).toEqual({ aclMode: { not: "roles" } });
    expect(where.OR[1]).toEqual({
      workspace: { project: { createdBy: { in: ["user-1"] } } },
    });
    const rolesArm = where.OR[2];
    expect(rolesArm.AND[0]).toEqual({ aclMode: "roles" });
    const arms = rolesArm.AND[1].OR as any[];
    expect(arms).toHaveLength(3);
    const viewerArm = arms[0];
    const editorArm = arms[1];
    const ownerArm = arms[2];

    type Fixture = {
      workspaceAccessRole?: string | null;
      projectAccess?: boolean;
      aclRoles?: string[];
      workspaceDeleted?: boolean;
    };
    const matchesArm = (arm: any, fx: Fixture): boolean => {
      const requiredRole = arm.roleAccess?.some?.role;
      if (!(fx.aclRoles ?? []).includes(requiredRole)) return false;
      // Every arm is scoped to a live workspace.
      if (fx.workspaceDeleted) return false;
      if (arm.workspace?.deletedAt !== null) return false;
      const someClause = (arm.workspace.OR ?? [arm.workspace]).find((a: any) => a.accessGrants?.some);
      if (someClause) {
        const some = someClause.accessGrants.some;
        if (some.userId !== "user-1") return false;
        const allowedRoles: string[] = Array.isArray(some.role?.in)
          ? some.role.in
          : some.role
            ? [some.role]
            : [];
        if (fx.workspaceAccessRole && allowedRoles.includes(fx.workspaceAccessRole)) {
          return true;
        }
      }
      const noneClause = (arm.workspace.OR ?? []).find((a: any) => a.accessGrants?.none);
      if (
        noneClause &&
        noneClause.accessGrants.none.userId === "user-1" &&
        !fx.workspaceAccessRole &&
        fx.projectAccess
      ) {
        return true;
      }
      return false;
    };

    // WorkspaceAccess viewer + ProjectAccess + ACL row editor → EXCLUDED
    // (WorkspaceAccess row shadows ProjectAccess; viewer is below editor).
    const viewerShadowEditor: Fixture = {
      workspaceAccessRole: "viewer",
      projectAccess: true,
      aclRoles: ["editor"],
    };
    expect(matchesArm(editorArm, viewerShadowEditor)).toBe(false);

    // WorkspaceAccess editor + ProjectAccess + ACL row editor → INCLUDED.
    const editorAllowed: Fixture = {
      workspaceAccessRole: "editor",
      projectAccess: true,
      aclRoles: ["editor"],
    };
    expect(matchesArm(editorArm, editorAllowed)).toBe(true);

    // Soft-deleted workspace → excluded from every arm.
    const deletedWorkspace: Fixture = {
      workspaceAccessRole: "owner",
      projectAccess: true,
      aclRoles: ["viewer", "editor", "owner"],
      workspaceDeleted: true,
    };
    expect(matchesArm(viewerArm, deletedWorkspace)).toBe(false);
    expect(matchesArm(editorArm, deletedWorkspace)).toBe(false);
    expect(matchesArm(ownerArm, deletedWorkspace)).toBe(false);

    // Sanity: viewer row admits a viewer workspace grant; projectAccess alone
    // implies editor.
    expect(matchesArm(viewerArm, { workspaceAccessRole: "viewer", aclRoles: ["viewer"] })).toBe(true);
    expect(matchesArm(editorArm, { projectAccess: true, aclRoles: ["editor"] })).toBe(true);
  });
});

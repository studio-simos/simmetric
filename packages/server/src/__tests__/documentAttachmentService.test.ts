// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 261205-hp8 (D-01/D-06) — multi-document attachment service unit tests.
 * Mocks ONLY ../utils/prisma — proves the workspace-scoped silent filter
 * (T-261205-hp8-01: no cross-workspace/soft-deleted leak), the dedupe and
 * 5-id cap (T-261205-hp8-02), the order-preserving projection and the
 * ragContext composition contract (chunks, per-file notice, separator). No
 * live DB required.
 */
// @ts-nocheck
import {
  resolveAttachedDocuments,
  buildAttachedDocumentsContext,
  type ResolvedAttachedDocument,
} from "../services/documentAttachmentService";
import type { AccessContext } from "../services/accessService";
import { buildAttachmentNoticeChunk } from "../utils/attachmentNotice";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    document: {
      findMany: jest.fn(),
    },
  },
}));

const prisma = require("../utils/prisma").default;
const mockFindMany = prisma.document.findMany as jest.Mock;

const WORKSPACE = "11111111-1111-1111-1111-111111111111";
const ACTOR = "aaaaaaaa-1111-1111-1111-111111111111";
const D1 = "d1d1d1d1-1111-1111-1111-111111111111";
const D2 = "d2d2d2d2-2222-2222-2222-222222222222";
const D3 = "d3d3d3d3-3333-3333-3333-333333333333";

/** Minimal non-admin AccessContext (privacy mode explicit, self-only scope). */
const ctx: AccessContext = {
  actor: { userId: ACTOR },
  mode: "explicit",
  isAdmin: false,
  bypassAdmin: false,
  scope: { visibleUserIds: [ACTOR] },
};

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

function row(id: string, chunks: string[], overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `${id}.pdf`,
    status: "completed",
    progress: 100,
    chunks: chunks.map((chunkText) => ({ chunkText })),
    ...overrides,
  };
}

function matchWorkspaceWhere(ws: any, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchWorkspaceWhere(ws, m))) return false;
  if (where.deletedAt === null && ws.deletedAt !== null) return false;
  if (where.accessGrants?.some) {
    const some = where.accessGrants.some;
    const ok = (ws.accessGrants ?? []).some((g: any) => {
      if (g.userId !== some.userId) return false;
      if (some.role === undefined) return true;
      if (typeof some.role === "string") return g.role === some.role;
      if (Array.isArray(some.role.in)) return some.role.in.includes(g.role);
      return false;
    });
    if (!ok) return false;
  }
  if (where.accessGrants?.none) {
    if ((ws.accessGrants ?? []).some((g: any) => g.userId === where.accessGrants.none.userId)) {
      return false;
    }
  }
  if (where.project?.createdBy !== undefined) {
    const cb = where.project.createdBy;
    if (typeof cb === "string") {
      if (ws.project.createdBy !== cb) return false;
    } else if (cb && Array.isArray(cb.in)) {
      if (!cb.in.includes(ws.project.createdBy)) return false;
    } else {
      return false;
    }
  }
  if (where.project?.accessGrants?.some) {
    const some = where.project.accessGrants.some;
    if (!(ws.project.accessGrants ?? []).some((g: any) => g.userId === some.userId)) {
      return false;
    }
  }
  if (where.OR && !where.OR.some((arm: any) => matchWorkspaceWhere(ws, arm))) return false;
  return true;
}

function matchDocumentAccessWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.AND && !where.AND.every((m: any) => matchDocumentAccessWhere(row, m))) return false;
  if (where.deletedAt === null && row.deletedAt !== null) return false;
  if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId) return false;
  if (where.id !== undefined) {
    if (typeof where.id === "string") {
      if (row.id !== where.id) return false;
    } else if (Array.isArray(where.id.in)) {
      if (!where.id.in.includes(row.id)) return false;
    }
  }
  if (where.aclMode !== undefined) {
    if (typeof where.aclMode === "string") {
      if (row.aclMode !== where.aclMode) return false;
    } else if (where.aclMode.not !== undefined && row.aclMode === where.aclMode.not) {
      return false;
    }
  }
  if (where.roleAccess?.some?.role !== undefined) {
    if (!(row.roleAccess ?? []).some((r: any) => r.role === where.roleAccess.some.role)) {
      return false;
    }
  }
  if (where.workspace !== undefined && !matchWorkspaceWhere(row.workspace, where.workspace)) {
    return false;
  }
  if (where.OR && !where.OR.some((arm: any) => matchDocumentAccessWhere(row, arm))) return false;
  return true;
}

describe("resolveAttachedDocuments (D-06 workspace-scoped silent filter)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindMany.mockResolvedValue([]);
  });

  it("short-circuits empty input to [] with NO findMany call", async () => {
    const result = await resolveAttachedDocuments([], WORKSPACE, ctx);
    expect(result).toEqual([]);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("queries workspace-scoped, actor-accessible and excludes soft-deleted documents", async () => {
    mockFindMany.mockResolvedValue([row(D1, ["uno"])]);
    const result = await resolveAttachedDocuments([D1], WORKSPACE, ctx);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        ...documentAccessWhereLiteral(ACTOR, { in: [ACTOR] }),
        id: { in: [D1] },
        workspaceId: WORKSPACE,
      },
      select: {
        id: true,
        name: true,
        status: true,
        progress: true,
        chunks: { select: { chunkText: true } },
      },
    });
    expect(result.map((doc) => doc.id)).toEqual([D1]);
  });

  it("dedupes duplicate requested IDs before the query", async () => {
    mockFindMany.mockResolvedValue([row(D1, [])]);
    await resolveAttachedDocuments([D1, D1, D1], WORKSPACE, ctx);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [D1] } }) }),
    );
  });

  it("slices defensively to the 5-id wire cap (T-261205-hp8-02)", async () => {
    const ids = [D1, D2, D3, "d4", "d5", "d6"];
    await resolveAttachedDocuments(ids, WORKSPACE, ctx);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ids.slice(0, 5) } }) }),
    );
  });

  it("silently drops unknown and cross-workspace IDs (no error, no 4xx)", async () => {
    // Only D1 belongs to the caller: D2/D3 are excluded by the scoped WHERE.
    mockFindMany.mockResolvedValue([row(D1, [])]);
    const result = await resolveAttachedDocuments([D1, D2, D3], WORKSPACE, ctx);
    expect(result.map((doc) => doc.id)).toEqual([D1]);
  });

  it("silently drops documents excluded by documentAccessWhere (no error, no 4xx)", async () => {
    // D1 is actor-accessible; D2 has no creator/grant arm → the predicate's
    // OR filter excludes it at the DB (the mock respects the where shape).
    mockFindMany.mockImplementation(async ({ where }: any) => {
      const ids: string[] = where?.id?.in ?? [];
      const allowed = ids.includes(D1) ? [D1] : [];
      return allowed.map((id) => row(id, []));
    });
    const result = await resolveAttachedDocuments([D2, D1], WORKSPACE, ctx);
    expect(result.map((doc) => doc.id)).toEqual([D1]);
    const arg = mockFindMany.mock.calls[0][0];
    expect(arg.where.deletedAt).toBeNull();
    expect(arg.where.OR).toHaveLength(3);
    const expected = documentAccessWhereLiteral(ACTOR, { in: [ACTOR] });
    expect(arg.where.OR[0]).toEqual(expected.OR[0]);
    expect(arg.where.OR[1]).toEqual(expected.OR[1]);
    expect(arg.where.OR[2]).toEqual(expected.OR[2]);
  });

  it("silently drops soft-deleted documents", async () => {
    mockFindMany.mockResolvedValue([]);
    const result = await resolveAttachedDocuments([D1], WORKSPACE, ctx);
    expect(result).toEqual([]);
  });

  it("silently drops ACL-restricted documents while keeping accessible ones (Phase 278 D-07)", async () => {
    const base = {
      deletedAt: null,
      workspaceId: WORKSPACE,
      workspace: {
        deletedAt: null,
        project: { createdBy: "someone-else" },
        accessGrants: [{ userId: ACTOR, role: "viewer" }],
      },
    };
    const accessible = row(D1, ["ok"], {
      ...base,
      aclMode: "workspace",
      roleAccess: [],
    });
    const restricted = row(D2, ["secret"], {
      ...base,
      aclMode: "roles",
      roleAccess: [],
    });
    mockFindMany.mockImplementation(async ({ where }: any) =>
      [accessible, restricted].filter((r) => matchDocumentAccessWhere(r, where)),
    );

    const result = await resolveAttachedDocuments([D1, D2], WORKSPACE, ctx);

    expect(result.map((doc) => doc.id)).toEqual([D1]);
    expect(result[0]?.chunks).toBe("ok");
  });

  it("preserves the caller's order in the resolved subset", async () => {
    mockFindMany.mockResolvedValue([row(D2, []), row(D1, [])]);
    const result = await resolveAttachedDocuments([D2, D1], WORKSPACE, ctx);
    expect(result.map((doc) => doc.id)).toEqual([D2, D1]);
  });

  it("concatenates a document's chunk texts with a blank line", async () => {
    mockFindMany.mockResolvedValue([row(D1, ["primo", "secondo"])]);
    const [doc] = await resolveAttachedDocuments([D1], WORKSPACE, ctx);
    expect(doc?.chunks).toBe("primo\n\nsecondo");
  });

  it("returns a zero-chunk document with an empty chunks string", async () => {
    mockFindMany.mockResolvedValue([row(D1, [], { status: "processing", progress: 40 })]);
    const [doc] = await resolveAttachedDocuments([D1], WORKSPACE, ctx);
    expect(doc).toEqual({
      id: D1,
      name: `${D1}.pdf`,
      status: "processing",
      progress: 40,
      chunks: "",
    });
  });
});

describe("buildAttachedDocumentsContext (D-06 ragContext composition)", () => {
  const doc = (
    overrides: Partial<ResolvedAttachedDocument> = {},
  ): ResolvedAttachedDocument => ({
    id: D1,
    name: "Manuale.pdf",
    status: "completed",
    progress: 100,
    chunks: "contenuto uno",
    ...overrides,
  });

  it("returns the existing context unchanged when no document resolved", () => {
    expect(buildAttachedDocumentsContext("contesto", [])).toBe("contesto");
    expect(buildAttachedDocumentsContext(undefined, [])).toBeUndefined();
  });

  it("returns the document chunks when there is no existing context", () => {
    expect(buildAttachedDocumentsContext(undefined, [doc()])).toBe("contenuto uno");
  });

  it("appends the document block after a non-empty existing context (never replaces)", () => {
    expect(buildAttachedDocumentsContext("widget context", [doc()])).toBe(
      "widget context\n\ncontenuto uno",
    );
  });

  it("uses the per-file notice for a document with no chunks yet", () => {
    const notice = buildAttachmentNoticeChunk({
      name: "Manuale.pdf",
      status: "processing",
      progress: 30,
    });
    expect(
      buildAttachedDocumentsContext(undefined, [
        doc({ status: "processing", progress: 30, chunks: "" }),
      ]),
    ).toBe(notice);
    // The notice names the still-ingesting document.
    expect(notice).toContain("Manuale.pdf");
  });

  it("joins multiple documents with the separator", () => {
    const result = buildAttachedDocumentsContext("premessa", [
      doc({ id: D1, name: "A.pdf", chunks: "A-text" }),
      doc({ id: D2, name: "B.pdf", chunks: "B-text" }),
    ]);
    expect(result).toBe("premessa\n\nA-text\n\n---\n\nB-text");
  });
});

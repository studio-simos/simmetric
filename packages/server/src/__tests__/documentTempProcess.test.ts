// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 271.1 (CLEAN-01 / CR-01): document_temp_process resolves the input
 * document server-side from a workspace/org-scoped Document row instead of
 * accepting an LLM-supplied filesystem path.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret",
    EMBEDDING_MODEL: "test-model",
    MAX_UPLOAD_SIZE_MB: 1,
  })),
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
  upsertSystemConfigRow: jest.fn(),
}));

jest.mock("../services/storageProvider", () => ({
  getStorageProvider: jest.fn(),
}));

jest.mock("../services/hybridSearchService", () => ({
  hybridSearchWithRerank: jest.fn(),
}));

jest.mock("../services/archivePageService", () => ({
  getPage: jest.fn(),
  getPages: jest.fn(),
}));

jest.mock("../services/wikiWriteService", () => ({
  generatePreview: jest.fn(),
}));

jest.mock("../services/webSearchService", () => ({
  searchWeb: jest.fn(),
}));

jest.mock("../services/ftsService", () => ({
  MULTI_CONFIG_PLAINTO_TSQUERY: "plainto_tsquery('english', q)",
}));

jest.mock("../utils/collectorDispatchAgent", () => ({
  collectorDispatchAgent: jest.fn(),
}));

jest.mock("../agent/connectors/skills", () => ({}));

import fs from "node:fs/promises";
import syncFs from "node:fs";
import path from "node:path";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getSetting } from "../services/systemConfigService";
import { getStorageProvider } from "../services/storageProvider";
import { getSkill, type SkillParams, type SkillResult } from "../agent/skills";
// Importing builtinSkills triggers registerSkill() side effects for all skills
import "../agent/builtinSkills";

const WORKSPACE_ID = "ws-1";
const USER_ID = "user-1";
const SERVICE_ACCOUNT_ID = "service-account-278";
const OWNER_ID = "owner-278";
const ORGANIZATION_ID = "org-1";
const DOCUMENT_ID = "doc-1";
const GENERIC_ERROR = "Unable to process the requested document";
const MAX_BYTES = 1 * 1024 * 1024;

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

const uploadsDir = path.resolve("storage/uploads");
const createdPaths: string[] = [];
const createdDirs: string[] = [];
let fixtureCounter = 0;

let currentDoc: Record<string, unknown> | null = null;
let currentFileName = "";
let currentContent = Buffer.from("");
let fetchMock: jest.Mock;

/**
 * Run document_temp_process.execute with the minimal trusted params.
 */
async function runDocumentTempProcess(
  overrides: Partial<SkillParams> = {},
): Promise<SkillResult> {
  const skill = getSkill("document_temp_process");
  if (!skill) throw new Error("document_temp_process skill not registered");
  return skill.execute({
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    metadata: { documentId: DOCUMENT_ID },
    ...overrides,
  });
}

function uniqueName(prefix: string): string {
  fixtureCounter += 1;
  return `${prefix}-${process.pid}-${Date.now()}-${fixtureCounter}.txt`;
}

function toRepoRelative(absPath: string): string {
  return path.relative(process.cwd(), absPath).split(path.sep).join("/");
}

/**
 * Point the mocked Document row at a repo-relative fixture path.
 */
function setDocForPath(
  relPath: string,
  overrides: Record<string, unknown> = {},
): void {
  currentDoc = {
    id: DOCUMENT_ID,
    name: "report.txt",
    filePath: relPath,
    storageKey: null,
    fileSize: currentContent.length,
    organizationId: ORGANIZATION_ID,
    ...overrides,
  };
}

function useS3Provider(): jest.Mock {
  (getSetting as jest.Mock).mockImplementation(async (key: string) => {
    if (key === "STORAGE_PROVIDER") {
      return { key, value: "s3", readOnly: false };
    }
    return { key, value: "", readOnly: false };
  });
  const getMock = jest.fn();
  (getStorageProvider as jest.Mock).mockResolvedValue({ get: getMock });
  return getMock;
}

/**
 * Create a real fixture file under the cwd-relative storage/uploads root.
 */
async function createUploadFixture(
  fileName: string,
  content: Buffer,
): Promise<string> {
  await fs.mkdir(uploadsDir, { recursive: true });
  const fullPath = path.join(uploadsDir, fileName);
  await fs.writeFile(fullPath, content);
  createdPaths.push(fullPath);
  return fullPath;
}

beforeEach(async () => {
  jest.clearAllMocks();
  createdPaths.length = 0;
  createdDirs.length = 0;

  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORGANIZATION_ID,
  });
  (getStorageProvider as jest.Mock).mockReset();

  currentFileName = uniqueName("document-temp-process");
  currentContent = Buffer.from("hello document temp process");
  const fullPath = await createUploadFixture(currentFileName, currentContent);
  const relPath = toRepoRelative(fullPath);

  currentDoc = {
    id: DOCUMENT_ID,
    name: "report.txt",
    filePath: relPath,
    storageKey: relPath,
    fileSize: currentContent.length,
    organizationId: ORGANIZATION_ID,
  };
  (prisma.document.findFirst as jest.Mock).mockImplementation(
    async () => currentDoc,
  );

  (getSetting as jest.Mock).mockImplementation(async (key: string) => {
    if (key === "STORAGE_PROVIDER") {
      return { key, value: "localfs", readOnly: false };
    }
    return { key, value: "", readOnly: false };
  });

  fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ chunks: 2 }),
  });
  (global.fetch as jest.Mock) = fetchMock;
});

afterEach(async () => {
  for (const target of createdPaths) {
    await fs.rm(target, { recursive: true, force: true });
  }
  for (const dir of createdDirs) {
    await fs.rmdir(dir).catch(() => {
      /* best-effort: only removes the sibling-prefix fixture dir when empty */
    });
  }
  createdPaths.length = 0;
  createdDirs.length = 0;
});

const mockedLogger = logger as unknown as { warn: jest.Mock };

describe("document_temp_process — CLEAN-01 server-side document resolution", () => {
  it("registers documentId-only inputSchema and dispatches scoped document bytes, ignoring LLM filePath", async () => {
    const skill = getSkill("document_temp_process");
    expect(skill).toBeDefined();
    const schema = skill!.inputSchema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(schema.properties).toHaveProperty("documentId");
    expect(schema.properties).not.toHaveProperty("filePath");
    expect(schema.required).toEqual(["documentId"]);

    const result = await runDocumentTempProcess({
      filePath: "/etc/hostname",
      metadata: { documentId: DOCUMENT_ID },
    });

    expect(result.success).toBe(true);
    expect(String(result.data)).toContain("2 chunks");

    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { id: WORKSPACE_ID, deletedAt: null },
      select: { organizationId: true },
    });
    expect(prisma.document.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [
          {
            id: DOCUMENT_ID,
            workspaceId: WORKSPACE_ID,
            organizationId: ORGANIZATION_ID,
            deletedAt: null,
          },
          documentAccessWhereLiteral(USER_ID, { in: [USER_ID] }),
        ],
      },
      select: {
        id: true,
        name: true,
        filePath: true,
        storageKey: true,
        fileSize: true,
        organizationId: true,
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://localhost:3210/api/ingest",
    );
    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    expect(body.get("documentId")).toBe(DOCUMENT_ID);
    expect(body.get("workspaceId")).toBe(WORKSPACE_ID);
    expect(body.get("embeddingModel")).toBe("test-model");

    const file = body.get("file") as File;
    expect(file.name).toBe("report.txt");
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.equals(currentContent)).toBe(true);
  });

  it("fails generically when the workspace organization cannot be resolved", async () => {
    (prisma.workspace.findFirst as jest.Mock).mockResolvedValueOnce(null);
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(prisma.document.findFirst).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails generically when documentId is missing from metadata", async () => {
    const result = await runDocumentTempProcess({ metadata: {} });
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(prisma.workspace.findFirst).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails generically for a missing, foreign, or deleted document", async () => {
    currentDoc = null;
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(prisma.document.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              id: DOCUMENT_ID,
              workspaceId: WORKSPACE_ID,
              organizationId: ORGANIZATION_ID,
              deletedAt: null,
            },
            documentAccessWhereLiteral(USER_ID, { in: [USER_ID] }),
          ],
        },
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns one generic error with no path or fs error detail and logs identifiers", async () => {
    const missingRel = toRepoRelative(
      path.join(uploadsDir, "does-not-exist-secret.txt"),
    );
    setDocForPath(missingRel);
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(result.error).not.toContain("does-not-exist-secret.txt");
    expect(result.error).not.toContain("storage/uploads");
    expect(result.error).not.toMatch(/ENOENT|no such file/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      "[document_temp_process] document processing failed",
      expect.objectContaining({
        documentId: DOCUMENT_ID,
        workspaceId: WORKSPACE_ID,
        error: expect.any(String),
      }),
    );
  });

  it("rejects a document row above the size cap before reading", async () => {
    currentDoc = { ...currentDoc!, fileSize: MAX_BYTES + 1 };
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a real file one byte above the size cap", async () => {
    const content = Buffer.alloc(MAX_BYTES + 1, 0x61);
    const fullPath = await createUploadFixture(
      uniqueName("document-temp-process-oversize"),
      content,
    );
    setDocForPath(toRepoRelative(fullPath), { fileSize: MAX_BYTES });
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a real file exactly at the size cap", async () => {
    const content = Buffer.alloc(MAX_BYTES, 0x62);
    const fullPath = await createUploadFixture(
      uniqueName("document-temp-process-exact-cap"),
      content,
    );
    setDocForPath(toRepoRelative(fullPath), { fileSize: MAX_BYTES });
    const result = await runDocumentTempProcess();
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    const file = body.get("file") as File;
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.byteLength).toBe(MAX_BYTES);
  });

  it("rejects a symlink inside storage/uploads that points outside the root", async () => {
    const linkPath = path.join(
      uploadsDir,
      uniqueName("document-temp-process-link"),
    );
    await fs.symlink(path.resolve("package.json"), linkPath);
    createdPaths.push(linkPath);
    setDocForPath(toRepoRelative(linkPath));
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a sibling-prefix path under storage/uploads-evil", async () => {
    const siblingDir = path.resolve("storage", "uploads-evil");
    await fs.mkdir(siblingDir, { recursive: true });
    createdDirs.push(siblingDir);
    const evilPath = path.join(
      siblingDir,
      uniqueName("document-temp-process-sibling"),
    );
    await fs.writeFile(evilPath, "sibling bytes");
    createdPaths.push(evilPath);
    setDocForPath(toRepoRelative(evilPath));
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a directory candidate because stat.isFile() is false", async () => {
    const dirPath = path.join(
      uploadsDir,
      uniqueName("document-temp-process-dir"),
    );
    await fs.mkdir(dirPath, { recursive: true });
    createdPaths.push(dirPath);
    setDocForPath(toRepoRelative(dirPath));
    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads s3-backed rows through getStorageProvider(org).get(storageKey)", async () => {
    const s3Bytes = Buffer.from("s3-backed document bytes");
    const storageKey = `${ORGANIZATION_ID}/uploads/${DOCUMENT_ID}.txt`;
    currentDoc = {
      ...currentDoc!,
      storageKey,
      fileSize: s3Bytes.length,
    };
    const getMock = useS3Provider();
    getMock.mockResolvedValue(s3Bytes);

    const result = await runDocumentTempProcess();
    expect(result.success).toBe(true);
    expect(getSetting).toHaveBeenCalledWith(
      "STORAGE_PROVIDER",
      ORGANIZATION_ID,
    );
    expect(getStorageProvider).toHaveBeenCalledWith(ORGANIZATION_ID);
    expect(getMock).toHaveBeenCalledWith(storageKey);

    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    const file = body.get("file") as File;
    expect(file.name).toBe("report.txt");
    expect(Buffer.from(await file.arrayBuffer()).equals(s3Bytes)).toBe(true);
  });

  it("rejects an s3 provider buffer larger than the size cap", async () => {
    const storageKey = `${ORGANIZATION_ID}/uploads/${DOCUMENT_ID}.txt`;
    currentDoc = {
      ...currentDoc!,
      storageKey,
      fileSize: 10,
    };
    const getMock = useS3Provider();
    getMock.mockResolvedValue(Buffer.alloc(MAX_BYTES + 1, 0x63));

    const result = await runDocumentTempProcess();
    expect(result).toEqual({ success: false, error: GENERIC_ERROR });
    expect(getMock).toHaveBeenCalledWith(storageKey);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ignores metadata.filePath and metadata.fileName in favor of the scoped document", async () => {
    const otherContent = Buffer.from("different readable file content");
    const otherPath = await createUploadFixture(
      uniqueName("document-temp-process-other"),
      otherContent,
    );
    const otherRel = toRepoRelative(otherPath);

    const result = await runDocumentTempProcess({
      metadata: {
        documentId: DOCUMENT_ID,
        filePath: otherRel,
        fileName: "malicious-name.exe",
      },
    });
    expect(result.success).toBe(true);

    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    const file = body.get("file") as File;
    expect(file.name).toBe("report.txt");
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.equals(currentContent)).toBe(true);
    expect(bytes.equals(otherContent)).toBe(false);
  });

  it("reads the document asynchronously even when fs.readFileSync throws", async () => {
    const readFileSyncSpy = jest
      .spyOn(syncFs, "readFileSync")
      .mockImplementation(() => {
        throw new Error("synchronous fs read must not be used");
      });
    try {
      const result = await runDocumentTempProcess();
      expect(result.success).toBe(true);
      expect(readFileSyncSpy).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      readFileSyncSpy.mockRestore();
    }
  });
});

describe("Phase 278 — document_temp_process ACL retrieval", () => {
  it("denies a document excluded by the composed predicate: generic error, zero fetch/storage/fs reads, acl_denied log", async () => {
    (prisma.document.findFirst as jest.Mock).mockImplementationOnce(async () => null);
    const realpathSpy = jest.spyOn(fs, "realpath");
    try {
      const result = await runDocumentTempProcess();

      expect(result).toEqual({ success: false, error: GENERIC_ERROR });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(getStorageProvider).not.toHaveBeenCalled();
      expect(realpathSpy).not.toHaveBeenCalled();

      const arg = (prisma.document.findFirst as jest.Mock).mock.calls[0][0];
      expect(arg.where.AND[0]).toEqual({
        id: DOCUMENT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: ORGANIZATION_ID,
        deletedAt: null,
      });
      expect(arg.where.AND[1]).toEqual(
        documentAccessWhereLiteral(USER_ID, { in: [USER_ID] }),
      );

      const decision = (logger.warn as jest.Mock).mock.calls.find(
        ([msg]: [string]) => msg === "Retrieval ACL decision",
      );
      expect(decision).toBeDefined();
      expect(decision![1]).toEqual({
        surface: "document_temp_process",
        actorId: USER_ID,
        workspaceId: WORKSPACE_ID,
        allowedDocumentCount: 0,
        reason: "acl_denied",
      });
      expect(Object.keys(decision![1]).sort()).toEqual([
        "actorId",
        "allowedDocumentCount",
        "reason",
        "surface",
        "workspaceId",
      ]);
      expect(JSON.stringify(decision)).not.toContain("report.txt");
    } finally {
      realpathSpy.mockRestore();
    }
  });

  it("keeps workspace-mode and creator documents allowed (predicate carries both arms)", async () => {
    const result = await runDocumentTempProcess();

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const arg = (prisma.document.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[1]).toEqual(
      documentAccessWhereLiteral(USER_ID, { in: [USER_ID] }),
    );
    // Creator arm (OR[0]) and workspace-mode arm (OR[1].AND[0]) are both present.
    expect(arg.where.AND[1].OR[0]).toEqual({
      workspace: { project: { createdBy: { in: [USER_ID] } } },
    });
    expect(arg.where.AND[1].OR[1].AND[0]).toEqual({ aclMode: { not: "roles" } });
  });

  it("explicit retrievalPrincipalId builds the owner AccessContext + organizationId and uses documentRetrievalWhere when workspace-bound", async () => {
    const result = await runDocumentTempProcess({
      userId: SERVICE_ACCOUNT_ID,
      retrievalPrincipalId: OWNER_ID,
      retrievalWorkspaceBound: true,
    });

    expect(result.success).toBe(true);
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: OWNER_ID } }),
    );
    expect(getSetting).toHaveBeenCalledWith("ADMIN_PRIVACY_MODE", ORGANIZATION_ID);
    const arg = (prisma.document.findFirst as jest.Mock).mock.calls[0][0];
    expect(arg.where.AND[1]).toEqual(
      documentRetrievalWhereLiteral(OWNER_ID, { in: [OWNER_ID] }),
    );
    const decision = (logger.debug as jest.Mock).mock.calls.find(
      ([msg]: [string]) => msg === "Retrieval ACL decision",
    );
    expect(decision).toBeDefined();
    expect(decision![1]).toEqual({
      surface: "document_temp_process",
      actorId: OWNER_ID,
      workspaceId: WORKSPACE_ID,
      allowedDocumentCount: 1,
      reason: "workspace_bound",
    });
  });
});

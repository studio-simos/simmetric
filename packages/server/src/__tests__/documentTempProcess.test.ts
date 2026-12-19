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
import path from "node:path";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { getSkill, type SkillParams, type SkillResult } from "../agent/skills";
// Importing builtinSkills triggers registerSkill() side effects for all skills
import "../agent/builtinSkills";

const WORKSPACE_ID = "ws-1";
const USER_ID = "user-1";
const ORGANIZATION_ID = "org-1";
const DOCUMENT_ID = "doc-1";

const uploadsDir = path.resolve("storage/uploads");
const createdPaths: string[] = [];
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

  (prisma.workspace.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORGANIZATION_ID,
  });

  fixtureCounter += 1;
  currentFileName = `document-temp-process-${process.pid}-${Date.now()}-${fixtureCounter}.txt`;
  currentContent = Buffer.from("hello document temp process");
  const fullPath = await createUploadFixture(currentFileName, currentContent);
  const relPath = path
    .relative(process.cwd(), fullPath)
    .split(path.sep)
    .join("/");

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
  createdPaths.length = 0;
});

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
        id: DOCUMENT_ID,
        workspaceId: WORKSPACE_ID,
        organizationId: ORGANIZATION_ID,
        deletedAt: null,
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
});

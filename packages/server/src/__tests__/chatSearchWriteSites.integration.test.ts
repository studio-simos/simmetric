// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 276 (plan 08, SEARCH-01, D-02/D-03/D-10 subset) — real-Postgres
 * integration coverage for the chat search write sites.
 *
 * Runs against the template-PG worker DB cloned by jest.globalSetup.js
 * (migrations + seed applied). Covers:
 *  1. additive column + GIN index applied by prisma migrate deploy
 *  2. indexChatMessageVector: multi-locale population, idempotency and
 *     empty/whitespace content without error
 *  3. importChats indexes every committed imported message
 *  4. PUT message edit re-indexes (new content matches, old content does not)
 *  5. metadata-only update leaves searchVectorMulti unchanged
 *  6. backfillChatSearchVectorMulti populates only live NULL rows, skips
 *     soft-deleted messages/chats, and is idempotent
 */

import "./helpers/setupEnv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import request from "supertest";
import { Prisma } from "@prisma/client";
import { ensureOrgMembership, TEST_DEFAULT_ORG_ID } from "../../jest.setup.integration";

let app: ReturnType<typeof import("../index").createApp>;
let prisma: import("@prisma/client").PrismaClient;
let env: import("../config/env").Env;
let indexChatMessageVector: (messageId: string) => Promise<void>;
let backfillChatSearchVectorMulti: () => Promise<{ messages: number }>;
let importChats: (
  workspaceId: string,
  userId: string,
  data: unknown,
  format: string,
  options?: { userRoles?: string[] },
) => Promise<{ imported: number; skipped: number }>;
let MULTI_CONFIG_TSQUERY: string;

const RUN = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const createdUserIds: string[] = [];
const createdChatIds: string[] = [];
const workspaceIds: string[] = [];
const projectIds: string[] = [];

let ownerId: string;
let ownerToken: string;
let workspaceId: string;

async function createUser(name: string): Promise<string> {
  const salt = await bcrypt.genSalt(4);
  const user = await prisma.user.create({
    data: {
      username: `${name}_${RUN}`,
      email: `${name}_${RUN}@test.local`,
      passwordHash: await bcrypt.hash("pw-test-276", salt),
      salt,
    },
  });
  createdUserIds.push(user.id);
  await ensureOrgMembership(prisma, user.id);
  return user.id;
}

async function createWorkspace(name: string): Promise<string> {
  const project = await prisma.project.create({
    data: {
      name: `proj-${name}-${RUN}`,
      createdBy: ownerId,
      organizationId: TEST_DEFAULT_ORG_ID,
    },
  });
  projectIds.push(project.id);
  const workspace = await prisma.workspace.create({
    data: {
      name: `ws-${name}-${RUN}`,
      projectId: project.id,
      organizationId: TEST_DEFAULT_ORG_ID,
    },
  });
  workspaceIds.push(workspace.id);
  return workspace.id;
}

async function createChat(opts: {
  workspaceId: string;
  name: string;
  createdBy?: string | null;
  deletedAt?: Date | null;
}): Promise<{ id: string }> {
  const chat = await prisma.chat.create({
    data: {
      workspaceId: opts.workspaceId,
      name: opts.name,
      createdBy: opts.createdBy === undefined ? ownerId : opts.createdBy,
      organizationId: TEST_DEFAULT_ORG_ID,
      deletedAt: opts.deletedAt ?? null,
    },
  });
  createdChatIds.push(chat.id);
  return { id: chat.id };
}

async function createMessage(opts: {
  chatId: string;
  content: string;
  role?: string;
  deletedAt?: Date | null;
}): Promise<{ id: string }> {
  const message = await prisma.chatMessage.create({
    data: {
      chatId: opts.chatId,
      organizationId: TEST_DEFAULT_ORG_ID,
      role: opts.role ?? "user",
      content: opts.content,
      deletedAt: opts.deletedAt ?? null,
    },
  });
  return { id: message.id };
}

async function vectorText(messageId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ vec: string | null }>>`
    SELECT "searchVectorMulti"::text AS "vec"
    FROM "chat_messages"
    WHERE "id" = ${messageId}
  `;
  return rows[0]?.vec ?? null;
}

async function messageMatches(messageId: string, term: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ matched: boolean }>>`
    SELECT "searchVectorMulti" @@ (
      SELECT ${Prisma.raw(MULTI_CONFIG_TSQUERY)}
      FROM (SELECT ${term}::text AS q) AS q
    ) AS "matched"
    FROM "chat_messages"
    WHERE "id" = ${messageId}
  `;
  return rows[0]?.matched === true;
}

async function clearVector(messageId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "chat_messages" SET "searchVectorMulti" = NULL WHERE "id" = ${messageId}
  `;
}

beforeAll(async () => {
  const { createApp } = await import("../index");
  app = createApp();

  const { default: prismaClient } = await import("../utils/prisma");
  prisma = prismaClient;

  const { getEnv } = await import("../config/env");
  env = getEnv();

  const searchService = await import("../services/chatSearchService");
  indexChatMessageVector = searchService.indexChatMessageVector;

  const backfill = await import("../services/chatSearchVectorMultiBackfill");
  backfillChatSearchVectorMulti = backfill.backfillChatSearchVectorMulti;

  const importService = await import("../services/chatImportService");
  importChats = importService.importChats;

  const fts = await import("../services/ftsService");
  MULTI_CONFIG_TSQUERY = fts.MULTI_CONFIG_TSQUERY;

  await prisma.$connect();

  ownerId = await createUser("writesites_owner");
  ownerToken = jwt.sign({ userId: ownerId }, env.JWT_SECRET, { expiresIn: "1h" });
  workspaceId = await createWorkspace("main");
});

afterAll(async () => {
  try {
    if (createdChatIds.length > 0) {
      await prisma.chatMessage.deleteMany({ where: { chatId: { in: createdChatIds } } }).catch(() => {});
      await prisma.chat.deleteMany({ where: { id: { in: createdChatIds } } }).catch(() => {});
    }
    if (workspaceIds.length > 0) {
      await prisma.workspaceAccess.deleteMany({ where: { workspaceId: { in: workspaceIds } } }).catch(() => {});
      await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } }).catch(() => {});
    }
    if (projectIds.length > 0) {
      await prisma.project.deleteMany({ where: { id: { in: projectIds } } }).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await prisma.organizationMember.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await prisma.userRole.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
  } finally {
    await prisma.$disconnect();
  }
});

describe("SEARCH-01 integration — additive migration and GIN index", () => {
  it("applies the chat_messages.searchVectorMulti tsvector column and GIN index", async () => {
    const columns = await prisma.$queryRaw<Array<{ data_type: string }>>`
      SELECT data_type
      FROM information_schema.columns
      WHERE table_name = 'chat_messages'
        AND column_name = 'searchVectorMulti'
    `;
    expect(columns).toHaveLength(1);
    expect(columns[0]!.data_type).toBe("tsvector");

    const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE tablename = 'chat_messages'
        AND indexname = 'chat_messages_searchVectorMulti_idx'
    `;
    expect(indexes).toHaveLength(1);
    expect(indexes[0]!.indexdef.toLowerCase()).toContain("using gin");
  });
});

describe("SEARCH-01 integration — indexChatMessageVector helper", () => {
  it("populates a multi-locale tsvector, is idempotent and handles whitespace content", async () => {
    const chat = await createChat({ workspaceId, name: "Helper chat" });
    const message = await createMessage({
      chatId: chat.id,
      content: "The quantum garden near the biblioteca is green",
      role: "assistant",
    });
    await clearVector(message.id);

    await indexChatMessageVector(message.id);
    const first = await vectorText(message.id);
    expect(first).not.toBeNull();
    expect(await messageMatches(message.id, "quantum")).toBe(true);
    expect(await messageMatches(message.id, "biblioteca")).toBe(true);

    // Idempotent: a second call produces the identical tsvector
    await indexChatMessageVector(message.id);
    expect(await vectorText(message.id)).toBe(first);

    // Empty/whitespace content: no error and no search match
    const blank = await createMessage({ chatId: chat.id, content: "   \n\t   " });
    await expect(indexChatMessageVector(blank.id)).resolves.toBeUndefined();
    expect(await messageMatches(blank.id, "whitespaceprobe")).toBe(false);
  });
});

describe("SEARCH-01 integration — import write site", () => {
  it("indexes every committed imported message so it is searchable", async () => {
    const result = await importChats(
      workspaceId,
      ownerId,
      {
        chats: [
          {
            title: `Import searchable ${RUN}`,
            messages: [
              { role: "assistant", content: "termine importato ricercabile" },
            ],
          },
        ],
      },
      "simmetric",
    );
    expect(result).toEqual({ imported: 1, skipped: 0 });

    const chat = await prisma.chat.findFirst({
      where: { workspaceId, name: `Import searchable ${RUN}` },
    });
    expect(chat).not.toBeNull();
    createdChatIds.push(chat!.id);

    const messages = await prisma.chatMessage.findMany({ where: { chatId: chat!.id } });
    expect(messages).toHaveLength(1);
    for (const message of messages) {
      expect(await vectorText(message.id)).not.toBeNull();
      expect(await messageMatches(message.id, "importato")).toBe(true);
    }
  });
});

describe("SEARCH-01 integration — message edit write site", () => {
  it("reindexes on PUT so the new content matches and the old term does not", async () => {
    const chat = await createChat({ workspaceId, name: "Edit chat" });
    const message = await createMessage({
      chatId: chat.id,
      content: "oldtermprobe original searchable body",
      role: "user",
    });
    await indexChatMessageVector(message.id);
    expect(await messageMatches(message.id, "oldtermprobe")).toBe(true);

    const res = await request(app)
      .put(`/api/workspaces/${workspaceId}/chats/${chat.id}/messages/${message.id}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ content: "newtermprobe edited searchable body" });

    expect(res.status).toBe(200);
    expect(await messageMatches(message.id, "newtermprobe")).toBe(true);
    expect(await messageMatches(message.id, "oldtermprobe")).toBe(false);
  });
});

describe("SEARCH-01 integration — metadata-only updates", () => {
  it("leaves searchVectorMulti unchanged when only metadata is updated", async () => {
    const chat = await createChat({ workspaceId, name: "Metadata chat" });
    const message = await createMessage({
      chatId: chat.id,
      content: "metadata preservation searchable body",
    });
    await indexChatMessageVector(message.id);
    const before = await vectorText(message.id);
    expect(before).not.toBeNull();

    await prisma.chatMessage.update({
      where: { id: message.id },
      data: { metadata: JSON.stringify({ note: "metadata only" }) },
    });

    expect(await vectorText(message.id)).toBe(before);
  });
});

describe("SEARCH-01 integration — backfill idempotency and soft-delete skip", () => {
  it("populates only live NULL rows, skips soft-deleted messages/chats and returns 0 on rerun", async () => {
    const liveChat = await createChat({ workspaceId, name: "Backfill live chat" });
    const liveMessage = await createMessage({
      chatId: liveChat.id,
      content: "backfilllive term is searchable",
    });

    const softMsgChat = await createChat({ workspaceId, name: "Backfill soft msg chat" });
    const softMessage = await createMessage({
      chatId: softMsgChat.id,
      content: "backfillsoftmsg hidden",
      deletedAt: new Date("2026-12-21T00:00:00.000Z"),
    });

    const softChat = await createChat({
      workspaceId,
      name: "Backfill soft chat",
      deletedAt: new Date("2026-12-21T00:00:00.000Z"),
    });
    const softChatMessage = await createMessage({
      chatId: softChat.id,
      content: "backfillsoftchat hidden",
    });

    await clearVector(liveMessage.id);
    await clearVector(softMessage.id);
    await clearVector(softChatMessage.id);

    const first = await backfillChatSearchVectorMulti();
    expect(first).toEqual({ messages: 1 });

    expect(await vectorText(liveMessage.id)).not.toBeNull();
    expect(await messageMatches(liveMessage.id, "backfilllive")).toBe(true);
    expect(await vectorText(softMessage.id)).toBeNull();
    expect(await vectorText(softChatMessage.id)).toBeNull();

    const second = await backfillChatSearchVectorMulti();
    expect(second).toEqual({ messages: 0 });
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 276 (plan 03, SEARCH-02, D-04/D-05/D-06/D-10) — real-Postgres
 * integration coverage for GET /api/workspaces/:workspaceId/chats/search.
 *
 * Runs the REAL app (createApp — real auth/tenant middleware chain) against
 * the template-PG worker DB cloned by jest.globalSetup.js (migrations +
 * seed applied). Every content fixture is indexed via indexChatMessageVector
 * after creation so `searchVectorMulti` is populated exactly like a write site.
 *
 * Covered:
 *  1. multi-locale content matches (en/it/de) with plain-text sanitized snippets
 *  2. title-only matches (row shape, ordering after content, no content-chat
 *     duplication, duplicate text per-message, combined limit cap)
 *  3. deterministic ordering (rank -> COALESCE(updatedAt, createdAt) DESC,
 *     id DESC) and title ordering by updatedAt DESC; repeated queries equal
 *  4. soft-deleted message and soft-deleted chat exclusion
 *  5. workspace and organization isolation (explicit org predicate in SQL)
 *  6. two-user privacy under ADMIN_PRIVACY_MODE explicit vs full
 *  7. DLP placeholder preserved verbatim in the snippet
 *  8. hostile tsquery input safety + sanitizer-only query yields empty results
 *  9. idempotency / read-only concurrency
 * 10. zh/pt locale limitation behavior
 * 11. whitespace-only content yields no match and no error
 */

import "./helpers/setupEnv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import request from "supertest";
import { ensureOrgMembership, TEST_DEFAULT_ORG_ID } from "../../jest.setup.integration";

interface WireResult {
  chatId: string;
  chatTitle: string;
  messageId: string | null;
  role: string | null;
  snippet: string | null;
  createdAt: string;
  match: "content" | "title";
}

interface WireResponse {
  results: WireResult[];
}

let app: ReturnType<typeof import("../index").createApp>;
let prisma: import("@prisma/client").PrismaClient;
let env: import("../config/env").Env;
let indexChatMessageVector: (messageId: string) => Promise<void>;
let invalidateGlobalConfigCache: (key: string) => Promise<void>;

const RUN = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const createdUserIds: string[] = [];
const createdChatIds: string[] = [];
const workspaceIds: string[] = [];
const projectIds: string[] = [];

let ownerId: string;
let nonMemberId: string;
let adminId: string;
let ownerToken: string;
let nonMemberToken: string;
let adminToken: string;
let wsMain: string;
let wsTitle: string;
let wsOther: string;
let otherOrgId: string;
let previousPrivacyRow: { id: string; value: string } | null = null;

async function createUser(name: string, opts?: { admin?: boolean }): Promise<string> {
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
  if (opts?.admin) {
    const adminRole = await prisma.role.findUnique({ where: { name: "admin" } });
    if (adminRole) {
      await prisma.userRole.create({ data: { userId: user.id, roleId: adminRole.id } });
    }
  }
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
  organizationId?: string;
  deletedAt?: Date | null;
  createdAt?: Date;
}): Promise<{ id: string; createdAt: Date }> {
  const chat = await prisma.chat.create({
    data: {
      workspaceId: opts.workspaceId,
      name: opts.name,
      createdBy: opts.createdBy === undefined ? ownerId : opts.createdBy,
      organizationId: opts.organizationId ?? TEST_DEFAULT_ORG_ID,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      deletedAt: opts.deletedAt ?? null,
    },
  });
  createdChatIds.push(chat.id);
  return { id: chat.id, createdAt: chat.createdAt };
}

async function createMessage(opts: {
  chatId: string;
  content: string;
  role?: string;
  organizationId?: string;
  createdAt?: Date;
  updatedAt?: Date;
  deletedAt?: Date | null;
}): Promise<{ id: string }> {
  const message = await prisma.chatMessage.create({
    data: {
      chatId: opts.chatId,
      organizationId: opts.organizationId ?? TEST_DEFAULT_ORG_ID,
      role: opts.role ?? "assistant",
      content: opts.content,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      ...(opts.updatedAt ? { updatedAt: opts.updatedAt } : {}),
      deletedAt: opts.deletedAt ?? null,
    },
  });
  await indexChatMessageVector(message.id);
  return { id: message.id };
}

async function seedChatWithMessage(opts: {
  workspaceId: string;
  name: string;
  content: string;
  role?: string;
  createdBy?: string | null;
  organizationId?: string;
  chatDeletedAt?: Date | null;
  messageDeletedAt?: Date | null;
  messageCreatedAt?: Date;
}): Promise<{ chatId: string; messageId: string; chatCreatedAt: Date }> {
  const chat = await createChat({
    workspaceId: opts.workspaceId,
    name: opts.name,
    createdBy: opts.createdBy,
    organizationId: opts.organizationId,
    deletedAt: opts.chatDeletedAt ?? null,
  });
  const message = await createMessage({
    chatId: chat.id,
    content: opts.content,
    role: opts.role,
    organizationId: opts.organizationId,
    createdAt: opts.messageCreatedAt,
    deletedAt: opts.messageDeletedAt ?? null,
  });
  return { chatId: chat.id, messageId: message.id, chatCreatedAt: chat.createdAt };
}

async function setChatUpdatedAt(chatId: string, updatedAt: Date): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "chats" SET "updatedAt" = ${updatedAt} WHERE "id" = ${chatId}
  `;
}

function search(
  workspaceId: string,
  q: string,
  opts?: { limit?: number; token?: string },
): request.Test {
  const query: Record<string, string> = { q };
  if (opts?.limit !== undefined) query.limit = String(opts.limit);
  return request(app)
    .get(`/api/workspaces/${workspaceId}/chats/search`)
    .set("Authorization", `Bearer ${opts?.token ?? ownerToken}`)
    .query(query);
}

function bodyOf(res: request.Response): WireResponse {
  return res.body as WireResponse;
}

async function setPrivacyMode(value: string): Promise<void> {
  const existing = await prisma.systemConfig.findFirst({
    where: { key: "ADMIN_PRIVACY_MODE", organizationId: null },
  });
  if (existing) {
    await prisma.systemConfig.update({ where: { id: existing.id }, data: { value } });
  } else {
    await prisma.systemConfig.create({
      data: { key: "ADMIN_PRIVACY_MODE", value, organizationId: null },
    });
  }
  await invalidateGlobalConfigCache("ADMIN_PRIVACY_MODE");
}

async function dbSnapshot(): Promise<string> {
  const rows = await prisma.$queryRaw<Array<{ c: string; h: string }>>`
    SELECT
      count(*)::text AS "c",
      md5(coalesce(
        string_agg("id" || ':' || coalesce("searchVectorMulti"::text, ''), ',' ORDER BY "id"),
        ''
      )) AS "h"
    FROM "chat_messages"
  `;
  const row = rows[0];
  return `${row?.c ?? "0"}:${row?.h ?? ""}`;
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

  const configService = await import("../services/systemConfigService");
  invalidateGlobalConfigCache = configService.invalidateGlobalConfigCache;

  await prisma.$connect();

  ownerId = await createUser("search_owner");
  nonMemberId = await createUser("search_nonmember");
  adminId = await createUser("search_admin", { admin: true });

  ownerToken = jwt.sign({ userId: ownerId }, env.JWT_SECRET, { expiresIn: "1h" });
  nonMemberToken = jwt.sign({ userId: nonMemberId }, env.JWT_SECRET, { expiresIn: "1h" });
  adminToken = jwt.sign({ userId: adminId }, env.JWT_SECRET, { expiresIn: "1h" });

  wsMain = await createWorkspace("main");
  wsTitle = await createWorkspace("title");
  wsOther = await createWorkspace("other");

  const otherOrg = await prisma.organization.create({
    data: { name: `other-org-${RUN}`, slug: `other-org-${RUN}` },
  });
  otherOrgId = otherOrg.id;

  const privacyRow = await prisma.systemConfig.findFirst({
    where: { key: "ADMIN_PRIVACY_MODE", organizationId: null },
  });
  previousPrivacyRow = privacyRow ? { id: privacyRow.id, value: privacyRow.value } : null;
});

afterAll(async () => {
  try {
    if (previousPrivacyRow) {
      await prisma.systemConfig
        .update({ where: { id: previousPrivacyRow.id }, data: { value: previousPrivacyRow.value } })
        .catch(() => {});
    } else {
      await prisma.systemConfig
        .deleteMany({ where: { key: "ADMIN_PRIVACY_MODE", organizationId: null } })
        .catch(() => {});
    }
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
    await prisma.organization.deleteMany({ where: { id: otherOrgId } }).catch(() => {});
  } finally {
    await prisma.$disconnect();
  }
});

describe("SEARCH-02 integration — multi-locale content matches and snippet sanitization", () => {
  it("finds English, Italian and German messages with plain-text snippets", async () => {
    const en = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "English chat",
      content: "The quantum garden is green and calm",
      role: "user",
    });
    const it = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "Italian chat",
      content: "La biblioteca contiene molti libri antichi",
      role: "assistant",
    });
    const de = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "German chat",
      content: "Die Quantenmechanik ist kompliziert",
      role: "assistant",
    });

    const cases = [
      { q: "quantum", expected: en, role: "user", term: /quantum/i },
      { q: "biblioteca", expected: it, role: "assistant", term: /biblioteca/i },
      { q: "Quantenmechanik", expected: de, role: "assistant", term: /quantenmechanik/i },
    ];

    for (const c of cases) {
      const res = await search(wsMain, c.q);
      expect(res.status).toBe(200);
      const results = bodyOf(res).results;
      const row = results.find((r) => r.messageId === c.expected.messageId);
      expect(row).toBeDefined();
      expect(row!.match).toBe("content");
      expect(row!.chatId).toBe(c.expected.chatId);
      expect(row!.messageId).not.toBeNull();
      expect(row!.role).toBe(c.role);
      expect(row!.chatTitle.length).toBeGreaterThan(0);
      expect(row!.snippet).not.toBeNull();
      const snippet = row!.snippet!;
      expect(snippet).not.toContain("<b>");
      expect(snippet).not.toContain("</b>");
      expect(snippet).not.toContain("<<");
      expect(snippet).not.toContain(">>");
      expect(snippet.length).toBeLessThanOrEqual(200);
      expect(snippet).toMatch(c.term);
    }
  });
});

describe("SEARCH-02 integration — title-only matches, ordering, dedupe and limit", () => {
  it("returns title-only matches after content matches with the pinned row shape", async () => {
    const contentChat = await seedChatWithMessage({
      workspaceId: wsTitle,
      name: "Aurora content chat",
      content: "aurora content body",
      role: "assistant",
    });
    const titleOnlyChat = await createChat({
      workspaceId: wsTitle,
      name: "Progetto Aurora Solo Titolo",
    });

    const res = await search(wsTitle, "aurora");
    expect(res.status).toBe(200);
    const results = bodyOf(res).results;

    const contentIdx = results.findIndex((r) => r.chatId === contentChat.chatId && r.match === "content");
    const titleIdx = results.findIndex((r) => r.chatId === titleOnlyChat.id && r.match === "title");
    expect(contentIdx).toBeGreaterThanOrEqual(0);
    expect(titleIdx).toBeGreaterThan(contentIdx);

    const titleRow = results[titleIdx]!;
    expect(titleRow.messageId).toBeNull();
    expect(titleRow.role).toBeNull();
    expect(titleRow.snippet).toBeNull();
    expect(titleRow.chatTitle).toBe("Progetto Aurora Solo Titolo");
    expect(titleRow.createdAt).toBe(titleOnlyChat.createdAt.toISOString());

    // a chat also returned as a content match is not duplicated as title-only
    const dupContentChatRows = results.filter((r) => r.chatId === contentChat.chatId);
    expect(dupContentChatRows).toHaveLength(1);
    expect(dupContentChatRows[0]!.match).toBe("content");
    expect(results.some((r) => r.chatId === contentChat.chatId && r.match === "title")).toBe(false);
  });

  it("returns one row per matching message for duplicate text and caps the combined result", async () => {
    const chat = await createChat({ workspaceId: wsTitle, name: "Duplicate text chat" });
    const first = await createMessage({ chatId: chat.id, content: "duplimessage repeated text" });
    const second = await createMessage({ chatId: chat.id, content: "duplimessage repeated text" });

    const res = await search(wsTitle, "duplimessage");
    expect(res.status).toBe(200);
    const rows = bodyOf(res).results.filter((r) => r.match === "content");
    expect(rows.map((r) => r.messageId).sort()).toEqual([first.id, second.id].sort());
    expect(rows).toHaveLength(2);

    const capped = await search(wsTitle, "duplimessage", { limit: 1 });
    expect(capped.status).toBe(200);
    expect(bodyOf(capped).results).toHaveLength(1);
  });

  it("orders content hits by deterministic tiebreaker and title-only rows by updatedAt DESC", async () => {
    const sameTime = new Date("2026-12-20T10:00:00.000Z");
    const chatA = await createChat({ workspaceId: wsTitle, name: "Tie chat A" });
    const chatB = await createChat({ workspaceId: wsTitle, name: "Tie chat B" });
    const msgA = await createMessage({ chatId: chatA.id, content: "tiebreakerword same content", createdAt: sameTime });
    const msgB = await createMessage({ chatId: chatB.id, content: "tiebreakerword same content", createdAt: sameTime });

    const res1 = await search(wsTitle, "tiebreakerword");
    const res2 = await search(wsTitle, "tiebreakerword");
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(bodyOf(res1)).toEqual(bodyOf(res2));

    const ids = bodyOf(res1).results.map((r) => r.messageId).filter((id): id is string => id !== null);
    expect(ids).toEqual([msgA.id, msgB.id].sort().reverse());

    // Title-only rows ordered by chats.updatedAt DESC
    const older = await createChat({ workspaceId: wsTitle, name: "Orchid older chat" });
    const newer = await createChat({ workspaceId: wsTitle, name: "Orchid newer chat" });
    await setChatUpdatedAt(older.id, new Date("2026-12-18T10:00:00.000Z"));
    await setChatUpdatedAt(newer.id, new Date("2026-12-21T10:00:00.000Z"));

    const titleRes = await search(wsTitle, "orchid");
    expect(titleRes.status).toBe(200);
    const titleRows = bodyOf(titleRes).results.filter((r) => r.match === "title");
    expect(titleRows.map((r) => r.chatId)).toEqual([newer.id, older.id]);
  });
});

describe("SEARCH-02 integration — soft delete exclusion", () => {
  it("excludes soft-deleted messages and messages in soft-deleted chats", async () => {
    const softMsg = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "Soft message chat",
      content: "softdelmsg hidden content",
      messageDeletedAt: new Date("2026-12-21T00:00:00.000Z"),
    });
    const softChat = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "softdelchattitle hidden title",
      content: "softdelchatbody hidden content",
      chatDeletedAt: new Date("2026-12-21T00:00:00.000Z"),
    });

    const msgRes = await search(wsMain, "softdelmsg");
    expect(msgRes.status).toBe(200);
    expect(bodyOf(msgRes).results.some((r) => r.messageId === softMsg.messageId)).toBe(false);

    const bodyRes = await search(wsMain, "softdelchatbody");
    expect(bodyRes.status).toBe(200);
    expect(bodyOf(bodyRes).results.some((r) => r.chatId === softChat.chatId)).toBe(false);

    const titleRes = await search(wsMain, "softdelchattitle");
    expect(titleRes.status).toBe(200);
    expect(bodyOf(titleRes).results.some((r) => r.chatId === softChat.chatId)).toBe(false);
  });
});

describe("SEARCH-02 integration — workspace and organization isolation", () => {
  it("does not return chats from another workspace and searches the other workspace", async () => {
    const otherChat = await seedChatWithMessage({
      workspaceId: wsOther,
      name: "Other workspace chat",
      content: "wsotherterm only here",
    });

    const mainRes = await search(wsMain, "wsotherterm");
    expect(mainRes.status).toBe(200);
    expect(bodyOf(mainRes).results.some((r) => r.chatId === otherChat.chatId)).toBe(false);

    const otherRes = await search(wsOther, "wsotherterm");
    expect(otherRes.status).toBe(200);
    expect(bodyOf(otherRes).results.some((r) => r.chatId === otherChat.chatId)).toBe(true);
  });

  it("never returns a row with the same workspaceId but a different organizationId", async () => {
    const crossOrg = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "crossorgtitle foreign org",
      content: "crossorgterm foreign org",
      organizationId: otherOrgId,
    });

    const contentRes = await search(wsMain, "crossorgterm");
    expect(contentRes.status).toBe(200);
    expect(bodyOf(contentRes).results.some((r) => r.chatId === crossOrg.chatId)).toBe(false);

    const titleRes = await search(wsMain, "crossorgtitle");
    expect(titleRes.status).toBe(200);
    expect(bodyOf(titleRes).results.some((r) => r.chatId === crossOrg.chatId)).toBe(false);
  });
});

describe("SEARCH-02 integration — ADMIN_PRIVACY_MODE explicit/full two-user privacy", () => {
  it("protects the owner chat from non-members and admin in explicit, exposes it in full", async () => {
    const ownerChat = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "Private segreto chat",
      content: "segreto del proprietario in questa chat",
      role: "user",
    });

    // Non-member: non-enumerating 404
    const nonMemberRes = await search(wsMain, "segreto", { token: nonMemberToken });
    expect(nonMemberRes.status).toBe(404);
    expect(nonMemberRes.body).toEqual({ error: "Workspace not found" });

    // Explicit mode: admin with no grant gets 404 or at most own chats
    await setPrivacyMode("explicit");
    const explicitRes = await search(wsMain, "segreto", { token: adminToken });
    expect([200, 404]).toContain(explicitRes.status);
    if (explicitRes.status === 200) {
      const rows = bodyOf(explicitRes).results;
      expect(rows.some((r) => r.chatId === ownerChat.chatId)).toBe(false);
    }

    // Full mode: admin bypass sees the workspace chat and its snippet
    await setPrivacyMode("full");
    const fullRes = await search(wsMain, "segreto", { token: adminToken });
    expect(fullRes.status).toBe(200);
    const rows = bodyOf(fullRes).results;
    const row = rows.find((r) => r.chatId === ownerChat.chatId && r.messageId === ownerChat.messageId);
    expect(row).toBeDefined();
    expect(row!.match).toBe("content");
    expect(row!.snippet).toMatch(/segreto/i);

    // restore explicit as a safe default for the rest of the suite
    await setPrivacyMode("explicit");
  });
});

describe("SEARCH-02 integration — DLP placeholder snippet", () => {
  it("keeps the DLP placeholder verbatim in the returned snippet", async () => {
    const dlp = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "DLP placeholder chat",
      content: "Please contact [EMAIL_1] about the secretprobe findings soon",
      role: "assistant",
    });

    const res = await search(wsMain, "secretprobe");
    expect(res.status).toBe(200);
    const row = bodyOf(res).results.find((r) => r.messageId === dlp.messageId);
    expect(row).toBeDefined();
    expect(row!.snippet).not.toBeNull();
    expect(row!.snippet!).toContain("[EMAIL_1]");
    expect(row!.snippet!).toMatch(/secretprobe/i);
  });
});

describe("SEARCH-02 integration — hostile tsquery input", () => {
  it("never returns 500 for hostile inputs and returns empty results for sanitizer-only queries", async () => {
    const hostile = [
      "'",
      '"',
      ";",
      "--",
      "foo & bar",
      "foo | bar",
      "()",
      ":*",
      "a".repeat(500),
      "😀",
    ];

    for (const q of hostile) {
      const res = await search(wsMain, q);
      expect(res.status).not.toBe(500);
      expect([200, 400]).toContain(res.status);
      if (res.status === 200) {
        expect(Array.isArray(bodyOf(res).results)).toBe(true);
        expect(bodyOf(res).results.length).toBeLessThanOrEqual(20);
      }
    }

    const onlySpecial = await search(wsMain, "&|!():*");
    expect(onlySpecial.status).toBe(200);
    expect(bodyOf(onlySpecial)).toEqual({ results: [] });
  });
});

describe("SEARCH-02 integration — concurrency and idempotency", () => {
  it("returns identical results twice and writes nothing", async () => {
    const before = await dbSnapshot();

    const first = await search(wsMain, "quantum");
    const second = await search(wsMain, "quantum");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(bodyOf(first)).toEqual(bodyOf(second));

    const after = await dbSnapshot();
    expect(after).toBe(before);
  });

  it("isolates concurrent searches and makes a newly indexed message fully visible next", async () => {
    const before = await dbSnapshot();

    const [a, b, c] = await Promise.all([
      search(wsMain, "quantum"),
      search(wsMain, "biblioteca"),
      search(wsMain, "quantum"),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(200);
    expect(bodyOf(a)).toEqual(bodyOf(c));
    expect(bodyOf(b).results.some((r) => r.match === "content")).toBe(true);

    expect(await dbSnapshot()).toBe(before);

    const chat = await createChat({ workspaceId: wsMain, name: "Concurrent arrival chat" });
    const message = await createMessage({
      chatId: chat.id,
      content: "quantum newarrival fully committed",
      createdAt: new Date("2026-12-22T12:00:00.000Z"),
    });

    const next = await search(wsMain, "quantum");
    expect(next.status).toBe(200);
    const row = bodyOf(next).results.find((r) => r.messageId === message.id);
    expect(row).toBeDefined();
    expect(row!.match).toBe("content");
    expect(row!.snippet).toMatch(/quantum/i);
  });
});

describe("SEARCH-02 integration — zh/pt locale limitations", () => {
  it("does not stem Portuguese content (simple fallback, no portuguese config)", async () => {
    // Portuguese has no dedicated FTS config in the 7-config vocabulary, so
    // the `simple` leg matches tokens verbatim without Portuguese stemming:
    // "gatinho" (kitten) does NOT match the query "gato" (cat). (The plan's
    // illustrative "correndo" -> "correr" pair is a false negative under this
    // multi-config expression: one of the OTHER language configs stems both
    // forms to the same root, so it cannot pin the missing Portuguese stemmer.)
    const pt = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "Portuguese chat",
      content: "gatinho fofo dormindo no sofa",
      role: "assistant",
    });

    const res = await search(wsMain, "gato");
    expect(res.status).toBe(200);
    expect(bodyOf(res).results.some((r) => r.messageId === pt.messageId)).toBe(false);
  });

  it("matches spaceless Chinese only as the whole run token (no CJK segmentation)", async () => {
    const zh = await seedChatWithMessage({
      workspaceId: wsMain,
      name: "Chinese chat",
      content: "你好世界欢迎你",
      role: "assistant",
    });

    const partial = await search(wsMain, "你好");
    expect(partial.status).toBe(200);
    expect(bodyOf(partial).results.some((r) => r.messageId === zh.messageId)).toBe(false);

    const whole = await search(wsMain, "你好世界欢迎你");
    expect(whole.status).toBe(200);
    expect(bodyOf(whole).results.some((r) => r.messageId === zh.messageId)).toBe(true);
  });
});

describe("SEARCH-02 integration — empty/whitespace content", () => {
  it("yields no matches and no error for a whitespace-only message", async () => {
    await seedChatWithMessage({
      workspaceId: wsMain,
      name: "Whitespace chat",
      content: "   \n\t   ",
      role: "assistant",
    });

    const res = await search(wsMain, "whitespaceprobe");
    expect(res.status).toBe(200);
    expect(bodyOf(res)).toEqual({ results: [] });
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * chatSecret.integration.test.ts — Phase 281 (DLP-02, D-12) real-Postgres
 * integration twin.
 *
 * Proves what the unit battery cannot: after `prisma migrate deploy` the
 * additive `chat_secrets` table exists with its exact column set, vault rows
 * written by the REAL chatSecretService + REAL AES-256-GCM encryptionService
 * are ciphertext at rest and decrypt back, deleting a ChatMessage cascades
 * its ChatSecret rows, deleting a Chat cascades both its messages and their
 * vault rows, and deleteChatSecretsForMessage removes the message's rows.
 *
 * Real Prisma, NO partial mocks of the prisma singleton. All service imports
 * are dynamic inside beforeAll so the prisma singleton binds to the per-file
 * worker DATABASE_URL (jest.setup.integration).
 */
jest.setTimeout(60_000);

// Module marker (see dlpBackfill.integration.test.ts) — keeps the top-level
// `let` bindings from colliding with sibling integration twins.
export {};

// Env floor (mirrors setupEnv.ts fallbacks).
process.env.JWT_SECRET = process.env.JWT_SECRET ?? "test-jwt-secret-for-unit-tests-32ch";
process.env.COLLECTOR_SECRET =
  process.env.COLLECTOR_SECRET ?? "test-collector-secret-for-unit-tests";

let prisma: import("@prisma/client").PrismaClient;

let writeChatSecrets: typeof import("../services/chatSecretService").writeChatSecrets;
let resolveChatSecretValues: typeof import("../services/chatSecretService").resolveChatSecretValues;
let deleteChatSecretsForMessage: typeof import("../services/chatSecretService").deleteChatSecretsForMessage;
let decrypt: typeof import("../services/encryptionService").decrypt;

// Unique identifiers per run so the twin is repeatable against a persistent DB.
const SUFFIX = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PLAINTEXT_1 = "sk-twin-secret-value-0123456789abcdef";
const PLAINTEXT_2 = "twin-email@example.it";

let orgId = "";
let userId = "";
let projectId = "";
let workspaceId = "";
const createdChatIds: string[] = [];

async function seedChat(name: string): Promise<string> {
  const chat = await prisma.chat.create({
    data: {
      organizationId: orgId,
      workspaceId,
      createdBy: userId,
      name,
      model: "llama3",
    },
  });
  createdChatIds.push(chat.id);
  return chat.id;
}

async function seedMessage(chatId: string, content: string): Promise<string> {
  const message = await prisma.chatMessage.create({
    data: {
      organizationId: orgId,
      chatId,
      role: "user",
      content,
    },
  });
  return message.id;
}

beforeAll(async () => {
  const { default: prismaClient } = await import("../utils/prisma");
  prisma = prismaClient;
  await prisma.$connect();

  const secretSvc = await import("../services/chatSecretService");
  writeChatSecrets = secretSvc.writeChatSecrets;
  resolveChatSecretValues = secretSvc.resolveChatSecretValues;
  deleteChatSecretsForMessage = secretSvc.deleteChatSecretsForMessage;
  ({ decrypt } = await import("../services/encryptionService"));

  const org = await prisma.organization.create({
    data: { name: `Chat Secret Twin Org ${SUFFIX}`, slug: `chat-secret-twin-${SUFFIX}` },
  });
  orgId = org.id;
  const user = await prisma.user.create({
    data: {
      username: `chat_secret_twin_${SUFFIX}`,
      email: `chat_secret_twin_${SUFFIX}@test.com`,
      passwordHash: "integration-twin-no-login",
      salt: "twinsalt",
    },
  });
  userId = user.id;
  const project = await prisma.project.create({
    data: {
      name: `Chat Secret Twin Project ${SUFFIX}`,
      organizationId: orgId,
      createdBy: userId,
    },
  });
  projectId = project.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: `Chat Secret Twin Workspace ${SUFFIX}`,
      projectId,
      organizationId: orgId,
    },
  });
  workspaceId = workspace.id;
});

afterAll(async () => {
  try {
    if (createdChatIds.length > 0) {
      // Chat deletion cascades messages + chat_secrets; explicit cleanup below
      // still covers any row created outside a chat id list.
      await prisma.chatMessage.deleteMany({
        where: { chatId: { in: createdChatIds } },
      });
      await prisma.chat.deleteMany({ where: { id: { in: createdChatIds } } });
    }
    if (workspaceId) await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    if (projectId) {
      await prisma.projectAccess.deleteMany({ where: { projectId } });
      await prisma.project.deleteMany({ where: { id: projectId } });
    }
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    if (orgId) await prisma.organization.deleteMany({ where: { id: orgId } });
  } catch {
    // Best-effort cleanup (worker DB is dropped wholesale on the next run).
  }
  await prisma?.$disconnect();
});

describe("ChatSecret vault integration twin (real Postgres, D-03/D-12)", () => {
  it("the additive chat_secrets table and its columns exist after migrate deploy", async () => {
    const table = await prisma.$queryRaw<{ t: string | null }[]>`
      SELECT to_regclass('public.chat_secrets')::text AS t
    `;
    expect(table[0]?.t).toBe("chat_secrets");

    const cols = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'chat_secrets'
      ORDER BY ordinal_position
    `;
    expect(cols.map((c) => c.column_name)).toEqual([
      "id",
      "organizationId",
      "workspaceId",
      "chatId",
      "messageId",
      "placeholder",
      "patternType",
      "originalEncrypted",
      "occurrences",
      "createdAt",
    ]);
  });

  it("writes ciphertext at rest, decrypts through resolveChatSecretValues, rewrites idempotently and cascades on message delete", async () => {
    const chatId = await seedChat("Twin chat — message cascade");
    const messageId = await seedMessage(chatId, "key [SECRET_1] and email [SECRET_2]");
    const scope = { organizationId: orgId, workspaceId, chatId };
    const entries = [
      { placeholder: "[SECRET_1]", patternType: "api_key", original: PLAINTEXT_1, occurrences: 1 },
      { placeholder: "[SECRET_2]", patternType: "email", original: PLAINTEXT_2, occurrences: 2 },
    ];

    const written = await writeChatSecrets(messageId, scope, entries);
    expect(written).toBe(2);

    // Idempotent rewrite: delete-then-insert keeps exactly one row per token.
    await writeChatSecrets(messageId, scope, entries);
    const rows = await prisma.chatSecret.findMany({
      where: { messageId },
      orderBy: { placeholder: "asc" },
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const plaintext = row.placeholder === "[SECRET_1]" ? PLAINTEXT_1 : PLAINTEXT_2;
      expect(row.originalEncrypted).not.toBe(plaintext);
      expect(row.originalEncrypted).not.toContain(plaintext);
      expect(decrypt(row.originalEncrypted)).toBe(plaintext);
      expect(row.organizationId).toBe(orgId);
      expect(row.workspaceId).toBe(workspaceId);
      expect(row.chatId).toBe(chatId);
    }

    const resolved = await resolveChatSecretValues(
      messageId,
      ["[SECRET_2]", "[SECRET_1]"],
      scope,
    );
    expect(resolved).toEqual([
      { placeholder: "[SECRET_2]", value: PLAINTEXT_2, patternType: "email", occurrences: 2 },
      { placeholder: "[SECRET_1]", value: PLAINTEXT_1, patternType: "api_key", occurrences: 1 },
    ]);

    // Deleting the message cascades its vault rows (FK onDelete: Cascade).
    await prisma.chatMessage.delete({ where: { id: messageId } });
    expect(
      await prisma.chatSecret.count({ where: { messageId } }),
    ).toBe(0);
  });

  it("deleting the Chat cascades both its messages and their vault rows", async () => {
    const chatId = await seedChat("Twin chat — chat cascade");
    const messageId = await seedMessage(chatId, "email [SECRET_1]");
    await writeChatSecrets(
      messageId,
      { organizationId: orgId, workspaceId, chatId },
      [
        { placeholder: "[SECRET_1]", patternType: "email", original: PLAINTEXT_2, occurrences: 1 },
      ],
    );
    expect(await prisma.chatSecret.count({ where: { chatId } })).toBe(1);

    await prisma.chat.delete({ where: { id: chatId } });
    expect(await prisma.chatMessage.count({ where: { chatId } })).toBe(0);
    expect(await prisma.chatSecret.count({ where: { chatId } })).toBe(0);
  });

  it("deleteChatSecretsForMessage removes only that message's vault rows", async () => {
    const chatId = await seedChat("Twin chat — explicit delete");
    const messageId = await seedMessage(chatId, "key [SECRET_1]");
    await writeChatSecrets(
      messageId,
      { organizationId: orgId, workspaceId, chatId },
      [
        { placeholder: "[SECRET_1]", patternType: "api_key", original: PLAINTEXT_1, occurrences: 1 },
      ],
    );

    const removed = await deleteChatSecretsForMessage(messageId);
    expect(removed).toBe(1);
    expect(await prisma.chatSecret.count({ where: { messageId } })).toBe(0);
    // The message itself survives; only its vault rows are removed.
    expect(await prisma.chatMessage.count({ where: { id: messageId } })).toBe(1);
  });
});

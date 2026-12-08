// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 UAT — checkpoint 4, on a real PostgreSQL worker database.
 *
 * The UAT item: "Two concurrent deletes of one image produce exactly one purge
 * and one non-enumerating 404; usage never goes negative; a retention tick
 * racing a delete is idempotent."
 *
 * The route maps `softDeleteWorkspaceImage() === false` to the same 404 for a
 * foreign, missing, already-deleted or non-succeeded row (D-10/D-21/D-23), so
 * "one 404" is the boolean arm asserted here, not an HTTP status. The byte
 * purge is verified against the real LocalFS provider (`exists()` is the
 * authority — a swallowed provider error is never success).
 *
 * Real Prisma, never a partial mock (MEMORY: partial mocks → false positives).
 */
import "../helpers/setupEnv";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureOrgMembership } from "../../../jest.setup.integration";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";
import { softDeleteWorkspaceImage } from "../../services/images/imageService";
import { resolveImageQuota } from "../../services/images/imageQuotaService";
import { runImageRetentionCycle } from "../../services/images/imageRetentionJob";

const ORG_ID = "00000000-0000-0000-0000-000000000000";
const RETENTION_KEY = "image_retention_days";
const MS_PER_DAY = 86_400_000;

/** Jest runs with cwd = packages/server, which is the root LocalFS resolves. */
const STORAGE_ROOT = path.resolve("storage/uploads");

let prisma: PrismaClient;
let userId: string;
let projectId: string;
let workspaceId: string;
let chatId: string;

async function setRetention(value: string): Promise<void> {
  const existing = await prisma.systemConfig.findFirst({
    where: { key: RETENTION_KEY, organizationId: null },
  });
  if (existing) {
    await prisma.systemConfig.update({ where: { id: existing.id }, data: { value } });
  } else {
    await prisma.systemConfig.create({
      data: { key: RETENTION_KEY, value, organizationId: null },
    });
  }
}

async function clearImages(): Promise<void> {
  const rows = await prisma.generatedImage.findMany({
    where: { workspaceId },
    select: { storageKey: true },
  });
  for (const row of rows) {
    if (row.storageKey) {
      fs.rmSync(path.resolve(STORAGE_ROOT, row.storageKey), { force: true });
    }
  }
  await prisma.generatedImage.deleteMany({ where: { workspaceId } });
}

async function seedImage(createdAt: Date, sizeBytes = 70) {
  const id = crypto.randomUUID();
  const storageKey = `${ORG_ID}/uploads/${id}.png`;
  const absolute = path.resolve(STORAGE_ROOT, storageKey);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, Buffer.alloc(sizeBytes, 1));

  await prisma.generatedImage.create({
    data: {
      id,
      organizationId: ORG_ID,
      workspaceId,
      chatId,
      userId,
      requestId: crypto.randomUUID(),
      engine: "openai",
      status: "succeeded",
      progress: 100,
      prompt: "UAT race image",
      storageKey,
      mimeType: "image/png",
      sizeBytes,
      width: 512,
      height: 512,
      costCents: 0,
      createdAt,
    },
  });
  return { id, storageKey, absolute };
}

beforeAll(async () => {
  const { default: prismaClient } = await import("../../utils/prisma");
  prisma = prismaClient;
  await prisma.$connect();

  const adminRole = await prisma.role.findUnique({ where: { name: "admin" } });
  const salt = await bcrypt.genSalt(12);
  const user = await prisma.user.create({
    data: {
      username: "uat264_race_user",
      email: "uat264_race_user@test.local",
      passwordHash: await bcrypt.hash("uat264-race-pw", salt),
      salt,
    },
  });
  userId = user.id;
  if (adminRole) {
    await prisma.userRole.create({ data: { userId, roleId: adminRole.id } });
  }
  await ensureOrgMembership(prisma, userId);

  const project = await prisma.project.create({
    data: { name: "uat264-race-proj", createdBy: userId },
  });
  projectId = project.id;
  const workspace = await prisma.workspace.create({
    data: { name: "uat264-race-ws", projectId },
  });
  workspaceId = workspace.id;
  const chat = await prisma.chat.create({
    data: { workspaceId, organizationId: ORG_ID, name: "uat264-race-chat" },
  });
  chatId = chat.id;
});

beforeEach(async () => {
  await clearImages();
  await prisma.systemConfig.deleteMany({ where: { key: RETENTION_KEY } });
});

afterAll(async () => {
  await clearImages();
  await prisma.chat.deleteMany({ where: { id: chatId } }).catch(() => {});
  await prisma.workspace.deleteMany({ where: { id: workspaceId } }).catch(() => {});
  await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => {});
  await prisma.organizationMember.deleteMany({ where: { userId } }).catch(() => {});
  await prisma.userRole.deleteMany({ where: { userId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  await prisma.systemConfig.deleteMany({ where: { key: RETENTION_KEY } }).catch(() => {});
  await prisma.$disconnect();
});

describe("Phase 264 UAT — delete/retention race (real PostgreSQL)", () => {
  it("two concurrent deletes produce exactly one tombstone and one 404 arm", async () => {
    const image = await seedImage(new Date());

    const before = await resolveImageQuota(workspaceId);
    expect(before.usedBytes).toBe(70);

    const results = await Promise.all([
      softDeleteWorkspaceImage(image.id, workspaceId),
      softDeleteWorkspaceImage(image.id, workspaceId),
    ]);

    // One caller flips `deletedAt`; the other matches zero rows — the route
    // answers the SAME non-enumerating 404 for it (D-10).
    expect(results.filter(Boolean)).toHaveLength(1);

    const row = await prisma.generatedImage.findUnique({ where: { id: image.id } });
    expect(row?.deletedAt).not.toBeNull();

    const after = await resolveImageQuota(workspaceId);
    expect(after.usedBytes).toBe(0);
    expect(after.usedBytes).toBeGreaterThanOrEqual(0);
  });

  it("a retention tick racing a delete reclaims the bytes exactly once and is idempotent", async () => {
    await setRetention("1");
    // Strictly older than the 1-day window.
    const image = await seedImage(new Date(Date.now() - 3 * MS_PER_DAY));

    await Promise.all([
      softDeleteWorkspaceImage(image.id, workspaceId),
      runImageRetentionCycle(),
    ]);

    // Settle: whichever side lost the tombstone race, this tick reclaims a
    // tombstone that still owns its key.
    await runImageRetentionCycle();

    const row = await prisma.generatedImage.findUnique({ where: { id: image.id } });
    expect(row).not.toBeNull();
    expect(row?.deletedAt).not.toBeNull();
    // Cleared only after the provider verified the key gone.
    expect(row?.storageKey).toBeNull();
    expect(fs.existsSync(image.absolute)).toBe(false);

    // A further tick is a no-op: nothing to expire, nothing to reclaim.
    const again = await runImageRetentionCycle();
    expect(again.purged).toBe(0);
    const stillGone = await prisma.generatedImage.findUnique({ where: { id: image.id } });
    expect(stillGone?.storageKey).toBeNull();

    const quota = await resolveImageQuota(workspaceId);
    expect(quota.usedBytes).toBe(0);
    expect(quota.usedBytes).toBeGreaterThanOrEqual(0);
  });
});

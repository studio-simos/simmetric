// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 215 gap closure (CR-02) — the /wiki-write/distill chat-arm access
 * suite. The distill handler's archive arm was already widened (plan 05);
 * THIS suite pins the chat arm: resolve the chat + assert the org + resolve
 * the workspace role BEFORE any chatMessage fetch — the mcpPins tri-check
 * idiom applied to the wiki-write side-door (a bare same-org chatId must no
 * longer fetch another user's conversation into an LLM summary).
 *
 * Harness: the contentVisibilityMatrix idiom — supertest + createApp() over
 * the heavy-mock prisma scaffold; the auth chain runs REAL over the mocked
 * prisma singleton; resolveWorkspaceRole runs REAL inside the handler. The
 * LLM plumbing (provider config + streamLLM) is stubbed — this suite pins
 * the ACCESS arms, never the summarization bytes (those are
 * wikiWriteService.test.ts's).
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: any) => where,
  };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400,
    ALLOW_REGISTRATION: true,
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

// The distill happy path writes the wiki page — stubbed so the suite pins
// the ACCESS arms only (the page-write bytes are wikiWriteService's).
jest.mock("../services/archivePageService", () => ({
  createPage: jest.fn().mockResolvedValue({ id: "distill-page-1", title: "t", category: "entities" }),
}));
jest.mock("../services/archiveIndexService", () => ({
  rebuildAllIndexFiles: jest.fn().mockResolvedValue({ reindexed: 0, errors: [] }),
}));

// Phase 215 gap closure: the LLM distillation itself is stubbed — the
// summarization quality is wikiWriteService.test.ts's; this suite pins that
// the messages were only FETCHED after the access tri-check passed.
jest.mock("../services/providerService", () => ({
  resolveProviderConfig: jest.fn().mockResolvedValue({ provider: "test", model: "test-model" }),
}));
jest.mock("../agent/llmStreaming", () => ({
  streamLLM: jest.fn().mockResolvedValue({
    content:
      "## Wiki Page\n\nKey concepts and decisions distilled into a knowledge article with [[wikilinks]].",
  }),
}));

// Phase 215 (the harness idiom): the auth chain stays REAL over the mocked
// prisma; only the revocation blacklist and redis are mocked.
jest.mock("../services/tokenRevocation", () => ({
  isTokenRevoked: jest.fn(async () => false),
}));
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));
jest.mock("../services/storageProvider", () =>
  require("./helpers/mockStorageProvider").mockStorageProviderModule,
);
jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // Phase 274 (D-07): this suite pins the legacy admin bypass tier, which is
  // the `full` ADMIN_PRIVACY_MODE; other keys keep their shadow default.
  getSetting: jest.fn((key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "full" : "false",
  })),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { streamLLM } from "../agent/llmStreaming";
import { generateTestToken, regularUser, adminUser } from "./helpers/mockAuth";

// ---------------------------------------------------------------------------
// Fixtures — the matrix role lattice (ORG_ID = the factory's default
// membership so the tenant slot resolves it for every request). The three
// chat-holding principals:
//   CALLER  → owns the target archive AND the chat (happy paths)
//   OTHER   → owns a chat in ANOTHER workspace of the SAME org (the CR-02
//             exfiltration setup — a same-org foreign workspace), plus a
//             ProjectAccess on the caller's project in dc-c
//   FOREIGN → unrelated principal (its ids exist for negative lookups)
// ---------------------------------------------------------------------------
const ORG_ID = "org-default";
const FOREIGN_ORG = "org-9999";
const CALLER_ID = "caller-215-0000-4000-8000-0000000000c1";
const OTHERUSER_ID = "other-215-0000-4000-8000-0000000000c2";
const FOREIGN_ID = "foreign-215-0000-4000-8000-0000000000c3";
const ADMIN_ID = "admin-001";

const archiveWriteRoles = [
  {
    role: {
      name: "user",
      permissions: [
        ...regularUser.roles[0]!.role.permissions,
        { permissionName: "archive:write" as const },
      ],
    },
  },
];

const callerUser = { ...regularUser, id: CALLER_ID, username: "caller-215", email: "caller-215@test.com", roles: archiveWriteRoles };
const otherUser = { ...regularUser, id: OTHERUSER_ID, username: "other-215", email: "other-215@test.com", roles: archiveWriteRoles };
const foreignUser = { ...regularUser, id: FOREIGN_ID, username: "foreign-215", email: "foreign-215@test.com", roles: archiveWriteRoles };

const USER_DB = [{ ...adminUser }, callerUser, otherUser, foreignUser];

// The distill TARGET archive — each scenario's requester owns it (the
// plan-05 archive arm passes so the chat arm is the only gate under test).
const ARCHIVE_CALLER = "d2150001-0000-4000-8000-0000000000a1";

const app = createApp();
const CHAT_OTHERORG = "c2150001-0000-4000-8000-0000000000d1";
const CHAT_ORG_FOREIGNWORKSPACE = "c2150001-0000-4000-8000-0000000000e1";
const CHAT_MINE = "c2150001-0000-4000-8000-0000000000f1";
const WS_MINE = "d2150001-0000-4000-8000-0000000000g1";
const WS_ORG_FOREIGN = "d2150002-0000-4000-8000-0000000000g2";

function authFor(id: string) {
  return { Authorization: `Bearer ${generateTestToken(id)}` };
}

// The known requesters (the archive creatorArm in their scenario) — the
// mock's respect-the-where implementation lets ANY of these own the target
// archive (each case parks on the OWN archive).
const KNOWN_OWNERS = [CALLER_ID, OTHERUSER_ID, FOREIGN_ID, ADMIN_ID];

describe("wikiDistillChatAccess — POST /api/wiki-write/distill chat-arm tri-check (CR-02)", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    // Auth chain: the cached-user lookup rides the mocked prisma user table.
    (prisma.user.findUnique as jest.Mock).mockImplementation((args: any) =>
      Promise.resolve(USER_DB.find((u) => u.id === args?.where?.id) ?? null),
    );

    // The archive arm (the D-04 scalar creatorArm) — the requester's own
    // archive passes both the creatorArm shapes and the admin literal.
    (prisma.archive.findFirst as jest.Mock).mockImplementation((args: any) => {
      const where = args?.where ?? {};
      if (where.id !== ARCHIVE_CALLER) return Promise.resolve(null);
      const owner =
        where.createdBy === undefined ||
        where.createdBy === CALLER_ID ||
        where.createdBy === OTHERUSER_ID ||
        where.createdBy === FOREIGN_ID ||
        where.createdBy === ADMIN_ID ||
        (Array.isArray(where.createdBy?.in) &&
          where.createdBy.in.some((u: string) => [CALLER_ID, OTHERUSER_ID, FOREIGN_ID, ADMIN_ID].includes(u)));
      return owner ? Promise.resolve({ id: ARCHIVE_CALLER, createdBy: CALLER_ID, deletedAt: null }) : Promise.resolve(null);
    });

    // The chat table: CALLER's own chat (WS_MINE), OTHER's chat in a
    // same-org other workspace (the exfiltration target), and a foreign-org
    // chat (the tenant arm).
    (prisma.chat.findUnique as jest.Mock).mockImplementation((args: any) => {
      const id = args?.where?.id;
      if (id === CHAT_MINE) return Promise.resolve({ id: CHAT_MINE, workspaceId: WS_MINE, organizationId: ORG_ID, createdBy: CALLER_ID, deletedAt: null });
      if (id === CHAT_OTHERORG) return Promise.resolve({ id: CHAT_OTHERORG, workspaceId: "ws-foreign-org", organizationId: FOREIGN_ORG, createdBy: CALLER_ID, deletedAt: null });
      if (id === CHAT_ORG_FOREIGNWORKSPACE) return Promise.resolve({ id: CHAT_ORG_FOREIGNWORKSPACE, workspaceId: WS_ORG_FOREIGN, organizationId: ORG_ID, createdBy: OTHERUSER_ID, deletedAt: null });
      return Promise.resolve(null);
    });

    // resolveWorkspaceRole's existence fetch (the allow-marked arm) —
    // respects the where's id.
    (prisma.workspace.findFirst as jest.Mock).mockImplementation((args: any) => {
      const id = args?.where?.id;
      if (id === WS_MINE) return Promise.resolve({ id: WS_MINE, project: { id: "p-mine", createdBy: CALLER_ID } });
      if (id === WS_ORG_FOREIGN) return Promise.resolve({ id: WS_ORG_FOREIGN, project: { id: "p-other", createdBy: OTHERUSER_ID } });
      return Promise.resolve(null);
    });

    // No workspaceAccess rows and no projectAccess rows in the default
    // landscape (dc-c / dc-e stub their own).
    (prisma.workspaceAccess.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue(null);

    // The message delegate — the fetch the tri-check must GATE.
    (prisma.chatMessage.findMany as jest.Mock).mockResolvedValue([
      { id: "a2150001-0000-4000-8000-000000000001", chatId: CHAT_MINE, role: "user", content: "hello", createdAt: new Date("2026-01-01T00:00:00.000Z") },
      { id: "a2150002-0000-4000-8000-000000000002", chatId: CHAT_MINE, role: "assistant", content: "hi", createdAt: new Date("2026-01-01T00:00:01.000Z") },
    ]);
  });

  it("(dc-a) distill with a chat of ANOTHER ORG → 404 'Chat not found'; the chat lookup rides the org-assert select", async () => {
    const res = await request(app)
      .post("/api/wiki-write/distill")
      .set(authFor(CALLER_ID))
      .send({ archiveId: ARCHIVE_CALLER, chatId: CHAT_OTHERORG, title: "Distilled page" })
      .expect(404);

    expect(res.body).toEqual({ error: "Chat not found" });
    expect(prisma.chat.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CHAT_OTHERORG },
      }),
    );
    // The message fetch NEVER happens — the tri-check gates it.
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("(dc-b) same-org chat of a workspace the caller has NO role on → 404 'Chat not found' (the resolver's null arm) and ZERO message fetches", async () => {
    const res = await request(app)
      .post("/api/wiki-write/distill")
      .set(authFor(CALLER_ID))
      .send({ archiveId: ARCHIVE_CALLER, chatId: CHAT_ORG_FOREIGNWORKSPACE, title: "Steal summary" })
      .expect(404);

    expect(res.body).toEqual({ error: "Chat not found" });
    // The org-assert passes (same org) — the ROLE arm denies. No message
    // fetch, no LLM call, no page write (the bounded-exfiltration 201 is
    // unreachable).
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
    expect(streamLLM).not.toHaveBeenCalled();
  });

  it("(dc-c) workspace member (ProjectAccess-implied editor, D-10) distills their workspace's chat → 201; the message fetch is chat-scoped", async () => {
    (prisma.projectAccess.findFirst as jest.Mock).mockResolvedValue({
      userId: FOREIGN_ID,
      projectId: "p-mine",
    });

    const res = await request(app)
      .post("/api/wiki-write/distill")
      .set(authFor(FOREIGN_ID))
      .send({ archiveId: ARCHIVE_CALLER, chatId: CHAT_MINE, title: "Distilled page" })
      .expect(201);

    const fetchArg = (prisma.chatMessage.findMany as jest.Mock).mock.calls.at(-1)?.[0];
    expect(fetchArg.where.chatId).toBe(CHAT_MINE);
    expect(streamLLM).toHaveBeenCalled();
    expect(res.body.id).toBe("distill-page-1");
  });

  it("(dc-d) admin: the resolver's admin bypass tier resolves WITHOUT any sponsorship query (D-06 byte-invariance — the chat arm adds NO visibleSet key)", async () => {
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(app)
      .post("/api/wiki-write/distill")
      .set(authFor(ADMIN_ID))
      .send({ archiveId: ARCHIVE_CALLER, chatId: CHAT_MINE, title: "Admin distill" })
      .expect(201);

    expect(res.body.id).toBe("distill-page-1");
    // The org-assert still rides the fetched chat (findUnique happens), but
    // the role resolution short-circuits on the admin tier (no lattice query).
    expect(prisma.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("(dc-e) messageIds subset of the allowed chat distills fine — the fetch keeps the chatId bounding (no new message-scan semantics)", async () => {
    const res = await request(app)
      .post("/api/wiki-write/distill")
      .set(authFor(CALLER_ID))
      .send({ archiveId: ARCHIVE_CALLER, chatId: CHAT_MINE, title: "Distilled subset", messageIds: ["a2150001-0000-4000-8000-000000000001"] })
      .expect(201);

    const fetchArg = (prisma.chatMessage.findMany as jest.Mock).mock.calls.at(-1)?.[0];
    expect(fetchArg.where).toEqual(
      expect.objectContaining({ chatId: CHAT_MINE, id: { in: ["a2150001-0000-4000-8000-000000000001"] } }),
    );
    expect(res.body.id).toBe("distill-page-1");
  });
});
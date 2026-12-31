// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-06/D-07) — reveal route gate-matrix battery.
 *
 * Pins POST /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal:
 *   - one generic 403 (secret_reveal_forbidden) for permission, ownership,
 *     DLP-off and destination denials — byte-identical bodies;
 *   - one byte-identical 404 (chat_secret_not_found) for absent/inaccessible
 *     chat, absent/soft-deleted/foreign message and missing placeholder;
 *   - success returns only requested values, Cache-Control: no-store, and
 *     writes one primitive-only `chat_reveal` audit row (fail-open);
 *   - all-or-nothing two-placeholder request, decrypt failure and the
 *     connector negative (member 403; no-vault service-account 404, zero
 *     audit, zero vault writes).
 *
 * Postgres-free: createApp + supertest + createMockPrisma + real
 * authMiddleware (JWT → prisma.user.findUnique). Destination predicate is
 * mocked per case; the vault service is real with an in-memory ChatSecret
 * store and the real encryptionService.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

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
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

const mockGetSetting = jest.fn();
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: (...args: unknown[]) => mockGetSetting(...(args as [])),
}));

const mockResolveWorkspaceRole = jest.fn();
jest.mock("../middleware/rbac", () => {
  const actual = jest.requireActual("../middleware/rbac") as Record<string, unknown>;
  return {
    __esModule: true,
    ...actual,
    resolveWorkspaceRole: (...args: unknown[]) => mockResolveWorkspaceRole(...(args as [])),
  };
});

const mockIsChatDestinationLocal = jest.fn();
jest.mock("../services/chatDestinationService", () => {
  const actual = jest.requireActual(
    "../services/chatDestinationService",
  ) as Record<string, unknown>;
  return {
    ...actual,
    isChatDestinationLocal: (...args: unknown[]) =>
      mockIsChatDestinationLocal(...(args as [])),
  };
});

import request from "supertest";
import { createApp } from "../index";
import { generateTestToken } from "./helpers/mockAuth";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import * as encryptionService from "../services/encryptionService";
import { isChatSecretRevealBaseAllowed } from "../services/chatSecretAccessService";

const mockLogger = logger as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
};

const app = createApp();

const WS_ID = "ws-281";
const ORG_ID = "org-default"; // tenantContextMiddleware default membership org
const CHAT_ID = "chat-281";
const MESSAGE_ID = "msg-281";
const OWNER_ID = "user-owner-281";
const EDITOR_ID = "user-editor-281";
const ADMIN_ID = "admin-281";
const SERVICE_ID = "widget-service";

const PARITY_403_REQUEST_ID = "parity-403";
const PARITY_404_REQUEST_ID = "parity-404";

/** Exact canonical envelopes (same X-Request-Id → byte-identical bodies). */
const GENERIC_403_TEXT = JSON.stringify({
  error: {
    code: "secret_reveal_forbidden",
    message: "Forbidden",
    requestId: PARITY_403_REQUEST_ID,
  },
});
const GENERIC_404_TEXT = JSON.stringify({
  error: {
    code: "chat_secret_not_found",
    message: "Not found",
    requestId: PARITY_404_REQUEST_ID,
  },
});

function rolesWith(permissions: string[]) {
  return [
    {
      role: {
        name: "user",
        permissions: permissions.map((permissionName) => ({ permissionName })),
      },
    },
  ];
}

const ownerWithUnmask = {
  id: OWNER_ID,
  username: "owner",
  email: "owner@test.com",
  roles: rolesWith(["chat:write", "workspace:read", "dlp:unmask"]),
};
const ownerWithoutUnmask = {
  id: OWNER_ID,
  username: "owner",
  email: "owner@test.com",
  roles: rolesWith(["chat:write", "workspace:read"]),
};
const editorWithUnmask = {
  id: EDITOR_ID,
  username: "editor",
  email: "editor@test.com",
  roles: rolesWith(["chat:write", "workspace:read", "dlp:unmask"]),
};
const adminWithUnmask = {
  id: ADMIN_ID,
  username: "admin",
  email: "admin@test.com",
  roles: rolesWith([
    "admin:settings",
    "chat:write",
    "workspace:read",
    "dlp:unmask",
  ]),
};
const serviceWithUnmask = {
  id: SERVICE_ID,
  username: "widget-service",
  email: "widget-service@system",
  roles: rolesWith(["chat:write", "workspace:read", "dlp:unmask"]),
};

const baseChat = {
  id: CHAT_ID,
  workspaceId: WS_ID,
  organizationId: ORG_ID,
  createdBy: OWNER_ID,
  providerId: null,
  model: "llama3",
  deletedAt: null,
};

const baseMessage = {
  id: MESSAGE_ID,
  chatId: CHAT_ID,
  organizationId: ORG_ID,
  role: "assistant",
  deletedAt: null,
};

interface VaultFixture {
  messageId: string;
  placeholder: string;
  patternType: string;
  originalEncrypted: string;
  occurrences: number;
}

function vaultRow(
  placeholder: string,
  patternType: string,
  value: string,
  occurrences = 1,
  messageId = MESSAGE_ID,
): VaultFixture {
  return {
    messageId,
    placeholder,
    patternType,
    originalEncrypted: encryptionService.encrypt(value),
    occurrences,
  };
}

let users: Record<string, unknown> = {};
let workspaceRole: string | null = "editor";
/** Underlying grant role an admin resolves to when the admin bypass is skipped. */
let adminGrantRole: string | null = "admin";
let dlpEnabled = true;
let destinationLocal = true;
let chats: Record<string, unknown>[] = [];
let messages: Record<string, unknown>[] = [];
let secrets: VaultFixture[] = [];

function userFindUniqueMock(args: { where?: { id?: string } }) {
  return Promise.resolve(users[args?.where?.id ?? ""] ?? null);
}

beforeEach(() => {
  jest.clearAllMocks();
  users = {
    [OWNER_ID]: ownerWithUnmask,
    [EDITOR_ID]: editorWithUnmask,
    [ADMIN_ID]: adminWithUnmask,
    [SERVICE_ID]: serviceWithUnmask,
  };
  workspaceRole = "editor";
  adminGrantRole = "admin";
  dlpEnabled = true;
  destinationLocal = true;
  chats = [baseChat];
  messages = [baseMessage];
  secrets = [];

  (prisma.user.findUnique as jest.Mock).mockImplementation(userFindUniqueMock);
  // Mirror the real resolver's admin tier: without skipAdminBypass an admin
  // resolves "admin"; with the bypass skipped it resolves only an underlying
  // grant (adminGrantRole), so an ungranted explicit-mode admin gets no role.
  mockResolveWorkspaceRole.mockImplementation(
    async (_userId: string, _workspaceId: string, user: unknown, opts?: { skipAdminBypass?: boolean }) => {
      const isAdminUser = Boolean(
        (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
          ?.roles?.some((roleEntry) =>
            roleEntry.role?.permissions?.some(
              (permission) => permission.permissionName === "admin:settings",
            ),
          ),
      );
      if (isAdminUser) {
        return opts?.skipAdminBypass ? adminGrantRole : "admin";
      }
      return workspaceRole;
    },
  );
  mockGetSetting.mockImplementation(async (key: string) => {
    if (key === "DLP_ENABLED") return { value: dlpEnabled ? "true" : "false" };
    if (key === "ADMIN_PRIVACY_MODE") return { value: "explicit" };
    return { value: "" };
  });
  mockIsChatDestinationLocal.mockImplementation(async () => destinationLocal);

  (prisma.chat.findFirst as jest.Mock).mockImplementation(
    async (args: { where?: { id?: string; workspaceId?: string } }) => {
      const w = args?.where ?? {};
      return (
        chats.find((c) => c.id === w.id && c.workspaceId === w.workspaceId) ??
        null
      );
    },
  );
  (prisma.chatMessage.findFirst as jest.Mock).mockImplementation(
    async (args: {
      where?: {
        id?: string;
        chatId?: string;
        organizationId?: string;
        deletedAt?: null;
      };
    }) => {
      const w = args?.where ?? {};
      return (
        messages.find(
          (m) =>
            (w.id === undefined || m.id === w.id) &&
            (w.chatId === undefined || m.chatId === w.chatId) &&
            (w.organizationId === undefined ||
              m.organizationId === w.organizationId) &&
            (w.deletedAt === undefined ? true : (m.deletedAt ?? null) === w.deletedAt),
        ) ?? null
      );
    },
  );
  (prisma.chatSecret.findMany as jest.Mock).mockImplementation(
    async (args: {
      where?: { messageId?: string; placeholder?: { in?: string[] } };
    }) => {
      const w = args?.where ?? {};
      const ids = w.placeholder?.in;
      return secrets.filter(
        (r) =>
          (w.messageId === undefined || r.messageId === w.messageId) &&
          (ids === undefined || ids.includes(r.placeholder)),
      );
    },
  );
  (prisma.chatSecret.create as jest.Mock).mockResolvedValue({});
  (prisma.chatSecret.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.dlpUnmaskEvent.create as jest.Mock).mockResolvedValue({});
});

function postReveal(
  userId: string,
  body: unknown,
  requestId = PARITY_403_REQUEST_ID,
) {
  const token = generateTestToken(userId);
  return request(app)
    .post(
      `/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MESSAGE_ID}/reveal`,
    )
    .set("Authorization", `Bearer ${token}`)
    .set("X-Request-Id", requestId)
    .send(body as object);
}

function serializedLogCalls(): string {
  return JSON.stringify([
    ...mockLogger.info.mock.calls,
    ...mockLogger.warn.mock.calls,
    ...mockLogger.error.mock.calls,
    ...mockLogger.debug.mock.calls,
  ]);
}

function expectForbidden(res: { status: number; text: string }) {
  expect(res.status).toBe(403);
  expect(res.text).toBe(GENERIC_403_TEXT);
}

function expectNotFound(res: { status: number; text: string }) {
  expect(res.status).toBe(404);
  expect(res.text).toBe(GENERIC_404_TEXT);
}

describe("POST .../reveal — success path (D-06/D-07)", () => {
  const API_KEY = "sk-live-secret-1234567890abcdef";
  const EMAIL = "person@example.com";
  const AWS_KEY = "AKIAIOSFODNN7EXAMPLE";

  beforeEach(() => {
    secrets = [
      vaultRow("[SECRET_1]", "api_key", API_KEY, 2),
      vaultRow("[SECRET_2]", "email", EMAIL, 1),
      vaultRow("[SECRET_9]", "aws_key", AWS_KEY, 1),
    ];
  });

  it("returns only requested values with no-store and writes one primitive-only chat_reveal audit row", async () => {
    const res = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]", "[SECRET_2]"] },
      "req-happy",
    );

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({
      values: [
        { placeholder: "[SECRET_1]", value: API_KEY },
        { placeholder: "[SECRET_2]", value: EMAIL },
      ],
    });
    // Only requested values — never the unrequested [SECRET_9].
    expect(res.body.values.map((v: { placeholder: string }) => v.placeholder)).toEqual([
      "[SECRET_1]",
      "[SECRET_2]",
    ]);
    expect(JSON.stringify(res.body)).not.toContain(AWS_KEY);
    expect(Object.keys(res.body.values[0])).toEqual(["placeholder", "value"]);

    expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledTimes(1);
    expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledWith({
      data: {
        organizationId: ORG_ID,
        workspaceId: WS_ID,
        actorUserId: OWNER_ID,
        chatId: CHAT_ID,
        surface: "chat_reveal",
        outcome: "full",
        documentIds: [],
        placeholders: ["[SECRET_1]", "[SECRET_2]"],
        entityClasses: ["api_key", "email"],
        distinctCount: 2,
        occurrences: 3,
      },
    });

    // Primitive-only audit: no value, no ciphertext field.
    const serializedAudit = JSON.stringify(
      (prisma.dlpUnmaskEvent.create as jest.Mock).mock.calls,
    );
    expect(serializedAudit).not.toContain(API_KEY);
    expect(serializedAudit).not.toContain(EMAIL);
    expect(serializedAudit).not.toContain(AWS_KEY);
    expect(serializedAudit).not.toContain("originalEncrypted");

    // No plaintext in logs either.
    const serializedLogs = serializedLogCalls();
    expect(serializedLogs).not.toContain(API_KEY);
    expect(serializedLogs).not.toContain(EMAIL);
    expect(serializedLogs).not.toContain(AWS_KEY);
  });

  it("preserves request order and returns only the requested placeholder", async () => {
    const res = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_2]"] },
      "req-order",
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      values: [{ placeholder: "[SECRET_2]", value: EMAIL }],
    });
    expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        placeholders: ["[SECRET_2]"],
        entityClasses: ["email"],
        distinctCount: 1,
        occurrences: 1,
      }),
    });
  });

  it("a rejected audit write is fail-open: reveal still returns 200", async () => {
    (prisma.dlpUnmaskEvent.create as jest.Mock).mockRejectedValueOnce(
      new Error("audit db down"),
    );

    const res = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]"] },
      "req-audit-fail",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual([
      { placeholder: "[SECRET_1]", value: API_KEY },
    ]);
    expect(mockLogger.error).toHaveBeenCalledWith(
      "[dlp-unmask] AUDIT WRITE FAILED — unmask succeeded, event NOT recorded",
      expect.objectContaining({ surface: "chat_reveal", distinctCount: 1 }),
    );
    // The failed audit log carries counts only — never the value.
    expect(serializedLogCalls()).not.toContain(API_KEY);
  });

  it("rejects every invalid body with 400 invalid_body and touches no chat store", async () => {
    const tooMany = Array.from({ length: 51 }, (_, i) => `[SECRET_${i + 1}]`);
    const cases: unknown[] = [
      { placeholders: ["[SECRET_1]"], unexpected: true },
      { placeholders: ["[SECRET_1]"], destination: "local" },
      { placeholders: [] },
      { placeholders: tooMany },
      { placeholders: ["[SECRET_1]", "[SECRET_1]"] },
      { placeholders: ["[SECRET_0]"] },
      { placeholders: ["[PERSON_1]"] },
    ];

    for (const body of cases) {
      const res = await postReveal(OWNER_ID, body, "req-invalid");
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("invalid_body");
      expect(res.body.error.message).toBe("Invalid request body");
    }
    expect(prisma.chat.findFirst).not.toHaveBeenCalled();
    expect(prisma.chatMessage.findFirst).not.toHaveBeenCalled();
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
  });
});

describe("POST .../reveal — 401 unauthenticated (Phase 283)", () => {
  it("returns 401 without an Authorization header", async () => {
    const res = await request(app)
      .post(
        `/api/workspaces/${WS_ID}/chats/${CHAT_ID}/messages/${MESSAGE_ID}/reveal`,
      )
      .send({ placeholders: ["[SECRET_1]"] });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: "Missing or invalid authorization header",
    });
  });
});

describe("POST .../reveal — 403 gate matrix is one byte-identical generic body (D-06)", () => {
  it("permission, non-owner, admin non-owner, NULL owner, DLP off and non-local destination all match byte-for-byte", async () => {
    const bodies: string[] = [];

    // (1) missing dlp:unmask permission.
    users[OWNER_ID] = ownerWithoutUnmask;
    const noPerm = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] });
    expectForbidden(noPerm);
    bodies.push(noPerm.text);
    // Permission is checked before any chat lookup.
    expect(prisma.chat.findFirst).not.toHaveBeenCalled();
    users[OWNER_ID] = ownerWithUnmask;

    // (2) non-owner workspace editor with dlp:unmask.
    const nonOwner = await postReveal(EDITOR_ID, { placeholders: ["[SECRET_1]"] });
    expectForbidden(nonOwner);
    bodies.push(nonOwner.text);

    // (3) admin non-owner — no admin bypass of the owner check.
    workspaceRole = "admin";
    const adminNonOwner = await postReveal(ADMIN_ID, {
      placeholders: ["[SECRET_1]"],
    });
    expectForbidden(adminNonOwner);
    bodies.push(adminNonOwner.text);
    workspaceRole = "editor";

    // (4) legacy chat with createdBy NULL fails closed.
    chats = [{ ...baseChat, createdBy: null }];
    const legacyNull = await postReveal(OWNER_ID, {
      placeholders: ["[SECRET_1]"],
    });
    expectForbidden(legacyNull);
    bodies.push(legacyNull.text);

    // (5) DLP_ENABLED off.
    chats = [baseChat];
    dlpEnabled = false;
    const dlpOff = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] });
    expectForbidden(dlpOff);
    bodies.push(dlpOff.text);
    expect(mockIsChatDestinationLocal).not.toHaveBeenCalled();
    dlpEnabled = true;

    // (6) :cloud destination.
    chats = [{ ...baseChat, model: "llama3:cloud" }];
    destinationLocal = false;
    const cloud = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] });
    expectForbidden(cloud);
    bodies.push(cloud.text);

    // (7) unresolvable destination (fail-closed predicate false).
    chats = [{ ...baseChat, model: "" }];
    destinationLocal = false;
    const unresolvable = await postReveal(OWNER_ID, {
      placeholders: ["[SECRET_1]"],
    });
    expectForbidden(unresolvable);
    bodies.push(unresolvable.text);

    // WR-12: the message row is read first so its recorded turn selection can
    // feed the destination gate, but a denied destination never touches the
    // vault lookup or the audit trail.
    expect(prisma.chatSecret.findMany).not.toHaveBeenCalled();
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();

    expect(new Set(bodies).size).toBe(1);
    expect(bodies.every((b) => b === GENERIC_403_TEXT)).toBe(true);
  });

  it("re-evaluates the destination at reveal time: local → cloud denies the next reveal", async () => {
    secrets = [vaultRow("[SECRET_1]", "api_key", "secret-local")];
    const first = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]"] },
      "req-local",
    );
    expect(first.status).toBe(200);
    expect(prisma.dlpUnmaskEvent.create).toHaveBeenCalledTimes(1);

    (prisma.dlpUnmaskEvent.create as jest.Mock).mockClear();
    destinationLocal = false;
    const second = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]"] },
      PARITY_403_REQUEST_ID,
    );
    expectForbidden(second);
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
  });

  it("uses the effective turn selection recorded on the message for a cloud-pinned chat (WR-12)", async () => {
    chats = [{ ...baseChat, model: "llama3:cloud" }];
    messages = [
      {
        ...baseMessage,
        metadata: JSON.stringify({
          secretDestination: { providerId: null, model: "llama3" },
        }),
      },
    ];
    secrets = [vaultRow("[SECRET_1]", "api_key", "secret-local")];
    mockIsChatDestinationLocal.mockImplementation(
      async (_chat: unknown, _user: unknown, selection?: { model?: string | null }) =>
        selection?.model === "llama3",
    );

    const res = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      values: [{ placeholder: "[SECRET_1]", value: "secret-local" }],
    });
    expect(mockIsChatDestinationLocal).toHaveBeenCalledWith(
      expect.objectContaining({ model: "llama3:cloud" }),
      OWNER_ID,
      { providerId: null, model: "llama3" },
    );
  });

  it("denies when the message's recorded selection resolves to a cloud destination (WR-12 inverse)", async () => {
    chats = [{ ...baseChat, model: "llama3" }];
    messages = [
      {
        ...baseMessage,
        metadata: JSON.stringify({
          secretDestination: { providerId: null, model: "llama3:cloud" },
        }),
      },
    ];
    secrets = [vaultRow("[SECRET_1]", "api_key", "secret-local")];
    mockIsChatDestinationLocal.mockImplementation(
      async (_chat: unknown, _user: unknown, selection?: { model?: string | null }) =>
        selection?.model === "llama3",
    );

    const res = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] });

    expectForbidden(res);
    expect(prisma.chatSecret.findMany).not.toHaveBeenCalled();
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
  });
});

describe("POST .../reveal — 404 not-found parity (D-06)", () => {
  it("all not-found outcomes return the same byte-identical 404 body with zero audit rows", async () => {
    const bodies: string[] = [];

    // Absent chat.
    chats = [];
    const absentChat = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] }, PARITY_404_REQUEST_ID);
    expectNotFound(absentChat);
    bodies.push(absentChat.text);

    // Inaccessible chat (the explicit-mode admin has no underlying grant and
    // the foreign chat is not creator-scoped → 404, while permission passed via
    // the admin tier without the bypass).
    chats = [{ ...baseChat, createdBy: "someone-else" }];
    adminGrantRole = null;
    const inaccessibleChat = await postReveal(ADMIN_ID, { placeholders: ["[SECRET_1]"] }, PARITY_404_REQUEST_ID);
    expectNotFound(inaccessibleChat);
    bodies.push(inaccessibleChat.text);
    chats = [baseChat];
    adminGrantRole = "admin";
    workspaceRole = "editor";

    // Absent message.
    messages = [];
    const absentMessage = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] }, PARITY_404_REQUEST_ID);
    expectNotFound(absentMessage);
    bodies.push(absentMessage.text);

    // Soft-deleted message.
    messages = [{ ...baseMessage, deletedAt: new Date("2026-01-01T00:00:00Z") }];
    const softDeleted = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] }, PARITY_404_REQUEST_ID);
    expectNotFound(softDeleted);
    bodies.push(softDeleted.text);

    // Message belonging to another chat.
    messages = [{ ...baseMessage, chatId: "other-chat" }];
    const foreignMessage = await postReveal(OWNER_ID, { placeholders: ["[SECRET_1]"] }, PARITY_404_REQUEST_ID);
    expectNotFound(foreignMessage);
    bodies.push(foreignMessage.text);

    // Existing message but missing vault placeholder.
    messages = [baseMessage];
    secrets = [vaultRow("[SECRET_1]", "api_key", "secret-one")];
    const missingPlaceholder = await postReveal(OWNER_ID, { placeholders: ["[SECRET_2]"] }, PARITY_404_REQUEST_ID);
    expectNotFound(missingPlaceholder);
    bodies.push(missingPlaceholder.text);

    expect(new Set(bodies).size).toBe(1);
    expect(bodies.every((b) => b === GENERIC_404_TEXT)).toBe(true);
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
  });

  it("atomic two-placeholder request with one missing returns 404 with no values and no audit", async () => {
    secrets = [vaultRow("[SECRET_1]", "api_key", "secret-one")];

    const res = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]", "[SECRET_2]"] },
      PARITY_404_REQUEST_ID,
    );

    expectNotFound(res);
    expect(res.text).not.toContain("secret-one");
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(prisma.chatSecret.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          messageId: MESSAGE_ID,
          placeholder: { in: ["[SECRET_1]", "[SECRET_2]"] },
          organizationId: ORG_ID,
          workspaceId: WS_ID,
          chatId: CHAT_ID,
        },
      }),
    );
  });

  it("decrypt failure returns 404 and writes no audit row", async () => {
    secrets = [
      {
        messageId: MESSAGE_ID,
        placeholder: "[SECRET_1]",
        patternType: "api_key",
        originalEncrypted: "not-a-valid-ciphertext",
        occurrences: 1,
      },
    ];

    const res = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]"] },
      PARITY_404_REQUEST_ID,
    );

    expectNotFound(res);
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(serializedLogCalls()).not.toContain("not-a-valid-ciphertext");
  });
});

describe("POST .../reveal — DLP_ENABLED read failure fails closed (WR-07)", () => {
  function failDlpEnabledRead(): void {
    mockGetSetting.mockImplementation(async (key: string) => {
      if (key === "DLP_ENABLED") throw new Error("config db down");
      return { value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "" };
    });
  }

  it("reveal answers 500 internal_error and touches no vault or audit row", async () => {
    secrets = [vaultRow("[SECRET_1]", "api_key", "secret-local")];
    failDlpEnabledRead();

    const res = await postReveal(
      OWNER_ID,
      { placeholders: ["[SECRET_1]"] },
      "req-dlp-read-fail",
    );

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("internal_error");
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(prisma.chatSecret.findMany).not.toHaveBeenCalled();
    expect(serializedLogCalls()).not.toContain("config db down");
  });

  it("isChatSecretRevealBaseAllowed returns false when the setting read throws", async () => {
    failDlpEnabledRead();

    await expect(
      isChatSecretRevealBaseAllowed({
        chat: baseChat,
        userId: OWNER_ID,
        workspaceId: WS_ID,
        user: ownerWithUnmask,
      }),
    ).resolves.toBe(false);
  });
});

describe("POST .../reveal — connector negative (D-01/D-12)", () => {
  it("connector chat returns generic 403 to a JWT member; a no-vault service-account principal gets the byte-identical 404 with zero audit and zero vault writes", async () => {
    chats = [{ ...baseChat, createdBy: SERVICE_ID }];
    secrets = [];

    // JWT member (editor with dlp:unmask) is not the connector chat owner.
    const member = await postReveal(EDITOR_ID, { placeholders: ["[SECRET_1]"] });
    expectForbidden(member);
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();

    // Service-account principal equals createdBy but has no vault row.
    const service = await postReveal(
      SERVICE_ID,
      { placeholders: ["[SECRET_1]"] },
      PARITY_404_REQUEST_ID,
    );
    expectNotFound(service);
    expect(prisma.dlpUnmaskEvent.create).not.toHaveBeenCalled();
    expect(prisma.chatSecret.create).not.toHaveBeenCalled();
    expect(prisma.chatSecret.deleteMany).not.toHaveBeenCalled();
    // Only the read-side vault lookup ran (zero vault writes).
    expect(prisma.chatSecret.findMany).toHaveBeenCalled();
  });
});

describe("reveal route wiring invariants (source assertions)", () => {
  const fs = require("fs");
  const path = require("path");
  const routeSrc = fs.readFileSync(
    path.resolve(__dirname, "../routes/chatSecrets.ts"),
    "utf8",
  );
  const indexSrc = fs.readFileSync(
    path.resolve(__dirname, "../index.ts"),
    "utf8",
  );

  it("mounts under /api/workspaces and uses per-route auth/tenant middleware with no middleware permission oracle", () => {
    expect(indexSrc).toContain('app.use("/api/workspaces", chatSecretRoutes)');
    expect(routeSrc).toContain("authMiddleware,");
    expect(routeSrc).toContain("tenantContextMiddleware,");
    expect(routeSrc).not.toMatch(/\brouter\.use\(/);
    // Permission is evaluated inside the handler (never a middleware body).
    expect(routeSrc).not.toContain("requirePermission");
    const parseAt = routeSrc.indexOf("chatSecretRevealRequestSchema.safeParse");
    const permissionAt = routeSrc.indexOf("hasDlpUnmaskPermission(");
    expect(parseAt).toBeGreaterThan(0);
    expect(permissionAt).toBeGreaterThan(parseAt);
  });
});

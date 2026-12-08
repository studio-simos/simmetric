// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck

/**
 * Phase 210 (FILEORG-01, D-01/D-05/D-06) — buildUserStorageKey contract.
 *
 * Pins the per-user layout v2 key shape (`{org}/users/{slug}-{code6}/{purpose}/{leaf}`),
 * the reserved purpose taxonomy (D-03), the fail-soft `unknown-{code6}`
 * arm with its ONE-info-log-per-process latch (D-05), and the D-06
 * hostile-input matrix: for every hostile username the emitted key must
 * (a) never contain the substring "storage/" (legacy-arm misfire, RESEARCH
 * Pitfall 1), (b) never be absolute, (c) never carry a ".." segment, (d)
 * always carry the `-{code6}` suffix, (e) pass LocalFSProvider.resolve's
 * validateKey AND the symmetric S3 validateKey contract shape (s3Provider
 * validateKey is private — the S3 side is pinned by its documented rules:
 * non-empty, non-absolute, no "//", no ".." segments).
 *
 * Mock surface mirrors the prisma-mock TDZ-safe factory pattern in
 * uploadDraftReaperJob.test.ts:50-59.
 */
import "./helpers/setupEnv";

import path from "path";
import { LocalFSProvider } from "../services/storage/localFsProvider";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: { user: { findUnique: jest.fn() } },
  withSoftDelete: (where: unknown) => where,
}));
const mockPrisma = require("../utils/prisma").default;

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));
const mockLogger = require("../utils/logger").logger;

import {
  buildUserStorageKey,
  USER_STORAGE_PURPOSES,
} from "../services/storage/userStorageKeys";

const ORG = "org-abc";
const USER_ID = "a1b2c3d4-1111-4111-8111-111111111111";
const CODE6 = "a1b2c3"; // userId.slice(0, 6).toLowerCase()

// S3 validateKey is private (s3Provider.ts:122-131) — pin the SYMMETRIC
// contract by shape instead of instantiating a network-bound client.
const s3Contract = (key: string): void => {
  expect(typeof key).toBe("string");
  expect(key.length).toBeGreaterThan(0);
  expect(key.startsWith("/")).toBe(false);
  expect(key.includes("//")).toBe(false);
  expect(key.split(/[\\/]/).includes("..")).toBe(false);
};

afterEach(() => {
  jest.clearAllMocks();
});

describe("buildUserStorageKey (Phase 210 D-01/D-05)", () => {
  it("happy path per reserved purpose — {org}/users/{slug}-{code6}/{purpose}/{leaf}", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "alice" });
    for (const purpose of USER_STORAGE_PURPOSES) {
      const key = await buildUserStorageKey({
        organizationId: ORG,
        userId: USER_ID,
        purpose,
        filename: "report.pdf",
      });
      expect(key).toBe(`org-abc/users/alice-${CODE6}/${purpose}/report.pdf`);
    }
  });

  it("USER_STORAGE_PURPOSES is the frozen as-const taxonomy (D-03: uploads is the only writer this phase)", () => {
    // Phase 263 (IMG-05/D-05): `images` is the generated-image purpose.
    expect(USER_STORAGE_PURPOSES).toEqual(["uploads", "documents", "logs", "exports", "images"]);
  });

  it("filename leaf is caller-supplied verbatim (drafts/ sub-structure rides inside the leaf)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "alice" });
    const key = await buildUserStorageKey({
      organizationId: ORG,
      userId: USER_ID,
      purpose: "uploads",
      filename: "drafts/9f1c2a3b-4d5e-4f60-a7b8-c9d0e1f2a3b4-notes.md",
    });
    expect(key).toBe(
      `org-abc/users/alice-${CODE6}/uploads/drafts/9f1c2a3b-4d5e-4f60-a7b8-c9d0e1f2a3b4-notes.md`,
    );
  });
});

describe("images purpose (Phase 263, IMG-05 / T-263-29)", () => {
  it("emits the v2 key with the images purpose segment", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "Alice" });
    const key = await buildUserStorageKey({
      organizationId: ORG,
      userId: USER_ID,
      purpose: "images",
      filename: "9f1c2a3b-4d5e-4f60-a7b8-c9d0e1f2a3b4.png",
    });
    expect(key).toBe(
      `org-abc/users/alice-${CODE6}/images/9f1c2a3b-4d5e-4f60-a7b8-c9d0e1f2a3b4.png`,
    );
    // The images branch keeps the same org-merge key shape as uploads.
    expect(key.startsWith(`${ORG}/users/`)).toBe(true);
    expect(key.split(/[\\/]/).includes("..")).toBe(false);
    expect(path.isAbsolute(key)).toBe(false);
  });

  it("keeps the provider path rules for an images leaf: traversal is rejected", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "alice" });
    // A traversal segment in the caller-supplied leaf is still caught by the
    // provider's validateKey (the builder owns no filesystem resolution).
    const traversal = await buildUserStorageKey({
      organizationId: ORG,
      userId: USER_ID,
      purpose: "images",
      filename: "../escape.png",
    });
    expect(traversal.split(/[\\/]/).includes("..")).toBe(true);
    expect(() => new LocalFSProvider().resolve(traversal)).toThrow();

    // An absolute-looking leaf cannot make the key absolute: the v2 prefix
    // anchors it under the organization root.
    const absoluteLeaf = await buildUserStorageKey({
      organizationId: ORG,
      userId: USER_ID,
      purpose: "images",
      filename: "/etc/passwd",
    });
    expect(absoluteLeaf.startsWith(`${ORG}/users/`)).toBe(true);
    expect(path.isAbsolute(absoluteLeaf)).toBe(false);
  });
});

describe("sanitizeUsernameSlug (via buildUserStorageKey)", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({});
  });

  it("whitespace folds to dash (Alice Bob → alice-bob)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "Alice Bob" });
    const key = await buildUserStorageKey({ organizationId: ORG, userId: USER_ID, purpose: "uploads", filename: "f.pdf" });
    expect(key).toBe(`org-abc/users/alice-bob-${CODE6}/uploads/f.pdf`);
  });

  it("unicode folds to dash (Müller → m-ller)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "Müller" });
    const key = await buildUserStorageKey({ organizationId: ORG, userId: USER_ID, purpose: "uploads", filename: "f.pdf" });
    expect(key).toBe(`org-abc/users/m-ller-${CODE6}/uploads/f.pdf`);
  });

  it("all-dots input strips to empty → deterministic 'user' fallback (./.. → user)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "./.." });
    const key = await buildUserStorageKey({ organizationId: ORG, userId: USER_ID, purpose: "uploads", filename: "f.pdf" });
    expect(key).toBe(`org-abc/users/user-${CODE6}/uploads/f.pdf`);
  });
});

describe("resolveUserFolder fail-soft arm (D-05)", () => {
  it("null row → unknown-{code6}; rejection → unknown-{code6}; ONE info log per process", async () => {
    // First miss: deleted row (findUnique → null) — logs ONCE.
    mockPrisma.user.findUnique.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("db gone"));

    const key1 = await buildUserStorageKey({ organizationId: ORG, userId: USER_ID, purpose: "uploads", filename: "f.pdf" });
    expect(key1).toBe(`org-abc/users/unknown-${CODE6}/uploads/f.pdf`);
    expect(mockLogger.info).toHaveBeenCalledTimes(1);
    expect(mockLogger.info.mock.calls[0][0]).toBe(
      "[userStorageKeys] user row missing — falling back to unknown folder",
    );

    // Second miss (prisma throws) — the process-latch suppresses the log,
    // the fallback is still deterministic.
    const key2 = await buildUserStorageKey({ organizationId: ORG, userId: USER_ID, purpose: "uploads", filename: "f.pdf" });
    expect(key2).toBe(`org-abc/users/unknown-${CODE6}/uploads/f.pdf`);
    expect(mockLogger.info).toHaveBeenCalledTimes(1);
  });

  it("row present but username empty/missing → unknown-{code6} arm (fail-soft, no throw)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ username: "" });
    const key = await buildUserStorageKey({ organizationId: ORG, userId: USER_ID, purpose: "uploads", filename: "f.pdf" });
    expect(key).toBe(`org-abc/users/unknown-${CODE6}/uploads/f.pdf`);
  });
});

describe("D-06 hostile-username matrix — legacy-arm safety (T-210-01/T-210-02)", () => {
  const HOSTILE_USERNAMES = [
    "storage",
    "storage/a",
    "uploads",
    "drafts",
    "..",
    "../../etc/passwd",
    "user\u0000name",
    "-x",
    "x-",
    ".",
    "…",
    "🚀",
    "Storage",
  ];

  it.each(HOSTILE_USERNAMES)(
    "username %j produces a contract-safe v2 key",
    async (username) => {
      mockPrisma.user.findUnique.mockResolvedValue({ username });
      const key = await buildUserStorageKey({
        organizationId: ORG,
        userId: USER_ID,
        purpose: "uploads",
        filename: "report.pdf",
      });

      // (a) the LocalFSProvider legacy-arm detector MUST NOT match (T-210-01/02)
      expect(key.includes("storage/")).toBe(false);
      // (b) never absolute
      expect(key.startsWith("/")).toBe(false);
      expect(path.isAbsolute(key)).toBe(false);
      // (c) never a ".." path segment
      expect(key.split(/[\\/]/).includes("..")).toBe(false);
      // (d) the D-01 code6 suffix is always present
      expect(key).toMatch(/-[0-9a-f]{6}\//);
      // (e) LocalFSProvider.validateKey passes (resolve throws on violation)
      expect(() => new LocalFSProvider().resolve(key)).not.toThrow();
      // (f) symmetric S3 contract shape (no "//", non-empty, traversal-free)
      expect(() => s3Contract(key)).not.toThrow();
    },
  );
});
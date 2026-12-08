// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/D-01) — the service-read authorization boundary (F3).
 *
 * `getImageRequest`, `getImageForServing` and `cancelImageRequest` must scope
 * on the authenticated actor AND its workspace. A foreign user or workspace
 * receives the SAME empty/null shape as a missing row (non-enumerating), and
 * must never trigger a cancel write or observe another principal's row.
 */

import "../helpers/setupEnv";

jest.mock("../../utils/prisma", () => {
  const rows: Array<Record<string, unknown>> = [];
  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean => {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.requestId !== undefined && row.requestId !== where.requestId)
      return false;
    if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId)
      return false;
    if (where.userId !== undefined && row.userId !== where.userId) return false;
    if (where.deletedAt === null && row.deletedAt != null) return false;
    const status = where.status as { in?: string[] } | string | undefined;
    if (typeof status === "string" && row.status !== status) return false;
    if (
      typeof status === "object" &&
      status !== null &&
      status.in &&
      !status.in.includes(row.status as string)
    )
      return false;
    if (where.cancelRequestedAt === null && row.cancelRequestedAt != null)
      return false;
    return true;
  };
  const client = {
    generatedImage: {
      findMany: jest.fn(
        async (args: { where: Record<string, unknown> }) =>
          rows.filter((row) => matches(row, args.where)).map((row) => ({ ...row })),
      ),
      findFirst: jest.fn(
        async (args: { where: Record<string, unknown> }) =>
          rows.find((row) => matches(row, args.where)) ?? null,
      ),
      updateMany: jest.fn(
        async (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          let count = 0;
          for (const row of rows) {
            if (!matches(row, args.where)) continue;
            Object.assign(row, args.data);
            count += 1;
          }
          return { count };
        },
      ),
    },
    __rows: rows,
  };
  return { __esModule: true, default: client };
});

import prisma from "../../utils/prisma";
import {
  cancelImageRequest,
  getImageForServing,
  getImageRequest,
  softDeleteWorkspaceImage,
} from "../../services/images/imageService";

const rows = (prisma as unknown as { __rows: Array<Record<string, unknown>> })
  .__rows;

const OWNER = { userId: "user-1", workspaceId: "ws-1" };

function seed(): void {
  rows.length = 0;
  rows.push(
    {
      id: "img-owned",
      requestId: "req-owned",
      userId: "user-1",
      workspaceId: "ws-1",
      status: "queued",
      cancelRequestedAt: null,
      deletedAt: null,
    },
    {
      id: "img-other-user",
      requestId: "req-other-user",
      userId: "user-2",
      workspaceId: "ws-1",
      status: "queued",
      cancelRequestedAt: null,
      deletedAt: null,
    },
    {
      id: "img-other-workspace",
      requestId: "req-other-workspace",
      userId: "user-1",
      workspaceId: "ws-2",
      status: "queued",
      cancelRequestedAt: null,
      deletedAt: null,
    },
    {
      id: "img-done-own",
      requestId: "req-done-own",
      userId: "user-1",
      workspaceId: "ws-1",
      status: "succeeded",
      cancelRequestedAt: null,
      deletedAt: null,
    },
    {
      id: "img-done-other",
      requestId: "req-done-other",
      userId: "user-2",
      workspaceId: "ws-1",
      status: "succeeded",
      cancelRequestedAt: null,
      deletedAt: null,
    },
  );
}

beforeEach(seed);

describe("service reads are scoped on the authenticated actor (F3)", () => {
  it("getImageRequest: own request returns rows; foreign user/workspace and a missing id all return []", async () => {
    expect(await getImageRequest("req-owned", OWNER)).toHaveLength(1);
    expect(await getImageRequest("req-missing", OWNER)).toEqual([]);
    expect(
      await getImageRequest("req-other-user", OWNER),
    ).toEqual([]);
    expect(
      await getImageRequest("req-other-workspace", OWNER),
    ).toEqual([]);
  });

  it("getImageForServing: own row resolves; a foreign row and a missing id both resolve to null", async () => {
    expect(await getImageForServing("img-owned", OWNER)).toMatchObject({
      id: "img-owned",
    });
    expect(await getImageForServing("img-missing", OWNER)).toBeNull();
    expect(await getImageForServing("img-other-user", OWNER)).toBeNull();
    expect(await getImageForServing("img-other-workspace", OWNER)).toBeNull();
  });

  it("cancelImageRequest: a foreign request is a null no-op; the owner's request is flagged", async () => {
    const foreign = rows.find((row) => row.id === "img-other-user")!;

    expect(await cancelImageRequest("req-other-user", OWNER)).toBeNull();
    expect(foreign.cancelRequestedAt).toBeNull();

    expect(await cancelImageRequest("req-missing", OWNER)).toBeNull();

    const cancelled = await cancelImageRequest("req-owned", OWNER);
    expect(cancelled?.[0]?.cancelRequestedAt).toBeInstanceOf(Date);
    expect(rows.find((row) => row.id === "img-other-user")!.cancelRequestedAt).toBeNull();
  });
});

describe("softDeleteWorkspaceImage (D-10/D-21/D-23)", () => {
  it("refuses a non-terminal row — queued/running have no bytes to purge", async () => {
    expect(await softDeleteWorkspaceImage("img-owned", "ws-1")).toBe(false);
    expect(rows.find((row) => row.id === "img-owned")!.deletedAt).toBeNull();
  });

  it("scopes a member's delete to their own row", async () => {
    expect(
      await softDeleteWorkspaceImage("img-done-own", "ws-1", { userId: "user-1" }),
    ).toBe(true);
    expect(
      await softDeleteWorkspaceImage("img-done-other", "ws-1", { userId: "user-1" }),
    ).toBe(false);
    expect(rows.find((row) => row.id === "img-done-other")!.deletedAt).toBeNull();
  });

  it("the owner/admin arm deletes any succeeded row in the workspace", async () => {
    expect(await softDeleteWorkspaceImage("img-done-other", "ws-1")).toBe(true);
    expect(rows.find((row) => row.id === "img-done-other")!.deletedAt).toBeInstanceOf(Date);
  });
});

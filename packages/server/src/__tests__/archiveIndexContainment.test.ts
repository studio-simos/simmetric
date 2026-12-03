// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 249 plan 15 (WR-02, T-249-35) — index regeneration is the third and
 * last sink of the plan-08 containment class.
 *
 * `generateIndexFile` builds its target directory from `archive.slug` and the
 * DB-derived `category` (the updated page's new category, the old category and
 * the deleted page's category all reach it), then `mkdir`s and writes
 * `_index.md` with no containment check. A poisoned `../../etc` fixture would
 * create directories and write outside the archive's `wiki/` through the real
 * PUT/DELETE flow. The guard now runs before the listing query and before any
 * filesystem call, so the hostile category never reaches the disk.
 */
import "./helpers/setupEnv";

jest.mock("../services/archiveService", () => ({
  getArchive: jest.fn(async () => ({
    id: "550e8400-e29b-41d4-a716-446655440115",
    slug: "idx-archive",
    name: "Idx",
  })),
}));

jest.mock("../services/archivePageService", () => ({
  getPages: jest.fn(async () => []),
}));

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock("fs/promises", () => ({
  __esModule: true,
  default: {
    mkdir: jest.fn(async () => undefined),
    writeFile: jest.fn(async () => undefined),
  },
}));

import path from "path";
import fs from "fs/promises";
import {
  generateIndexFile,
  rebuildAllIndexFiles,
} from "../services/archiveIndexService";
import { getPages } from "../services/archivePageService";

const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440115";

/** The archive's legitimate wiki root, resolved exactly as the service does. */
const ARCHIVE_WIKI = path.resolve(
  process.cwd(),
  "storage/archives",
  "idx-archive",
  "wiki",
);

/** Every `fs.writeFile` target of the current test, normalized via path.resolve. */
function writtenTargets(): string[] {
  return fsMock.writeFile.mock.calls.map((call) => path.resolve(String(call[0])));
}

const fsMock = fs as unknown as { mkdir: jest.Mock; writeFile: jest.Mock };
const getPagesMock = getPages as jest.Mock;

beforeEach(() => {
  fsMock.mkdir.mockClear();
  fsMock.writeFile.mockClear();
  getPagesMock.mockClear();
  getPagesMock.mockResolvedValue([]);
});

describe("generateIndexFile containment — DB-derived category cannot leave wiki/", () => {
  it("refuses a category that climbs out of the archive before any query or write", async () => {
    await expect(generateIndexFile(ARCHIVE_ID, "../../etc")).rejects.toThrow(
      /outside (archive|wiki)/,
    );

    // The refusal precedes both the listing query and the filesystem work.
    expect(getPagesMock).not.toHaveBeenCalled();
    expect(fsMock.mkdir).not.toHaveBeenCalled();
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });

  it("refuses a deeper traversal with more segments", async () => {
    await expect(generateIndexFile(ARCHIVE_ID, "../../../tmp")).rejects.toThrow(
      /outside (archive|wiki)/,
    );

    expect(fsMock.mkdir).not.toHaveBeenCalled();
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });

  it("refuses a category that stays inside the archive but escapes wiki/ (raw_sources/)", async () => {
    await expect(generateIndexFile(ARCHIVE_ID, "../raw_sources")).rejects.toThrow(
      /outside wiki/,
    );

    expect(fsMock.mkdir).not.toHaveBeenCalled();
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });

  it("refuses an ABSOLUTE category — the join/resolve divergence the guard must not inherit (CR-01)", async () => {
    // `path.join("wiki", "/etc/passwd")` collapses to the relative
    // "wiki/etc/passwd", but `path.resolve(…, "wiki", "/etc/passwd")` resets to
    // "/etc/passwd". A guard built on the joined form while the sink resolved the
    // raw category would pass the check and still write outside the archive.
    await expect(generateIndexFile(ARCHIVE_ID, "/etc/passwd")).rejects.toThrow(
      /Category must be a relative name/,
    );

    expect(getPagesMock).not.toHaveBeenCalled();
    expect(fsMock.mkdir).not.toHaveBeenCalled();
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });
});

describe("generateIndexFile containment — legitimate indexes still regenerate", () => {
  it("writes the root index at wiki/_index.md", async () => {
    await generateIndexFile(ARCHIVE_ID);

    expect(writtenTargets()).toEqual([path.resolve(ARCHIVE_WIKI, "_index.md")]);
    expect(path.resolve(String(fsMock.mkdir.mock.calls[0]?.[0]))).toBe(ARCHIVE_WIKI);
  });

  it("writes the entities category index under wiki/entities/", async () => {
    await generateIndexFile(ARCHIVE_ID, "entities");

    expect(writtenTargets()).toEqual([
      path.resolve(ARCHIVE_WIKI, "entities", "_index.md"),
    ]);
  });

  it("writes an arbitrary safe category (graph-wiki) under the wiki/ subtree", async () => {
    await generateIndexFile(ARCHIVE_ID, "graph-wiki");

    expect(writtenTargets()).toEqual([
      path.resolve(ARCHIVE_WIKI, "graph-wiki", "_index.md"),
    ]);
  });

  it("rebuildAllIndexFiles still reports four generated files, all under wiki/", async () => {
    const result = await rebuildAllIndexFiles(ARCHIVE_ID);

    expect(result).toEqual({ generated: 4 });
    expect(fsMock.writeFile).toHaveBeenCalledTimes(4);

    const targets = writtenTargets();
    for (const target of targets) {
      expect(target.startsWith(ARCHIVE_WIKI + path.sep)).toBe(true);
    }
    expect(new Set(targets)).toEqual(
      new Set([
        path.resolve(ARCHIVE_WIKI, "_index.md"),
        path.resolve(ARCHIVE_WIKI, "entities", "_index.md"),
        path.resolve(ARCHIVE_WIKI, "concepts", "_index.md"),
        path.resolve(ARCHIVE_WIKI, "decisions", "_index.md"),
      ]),
    );
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  createPageSchema,
  updatePageSchema,
  SLUG_PATTERN,
} from "../schemas/archive.schema";
import { mergePagesSchema, wikiWritePreviewSchema } from "../schemas/wiki.schema";

// Phase 249 (LOCK-03): one slug contract shared by create/update/preview.
// The read-only `wikiQueryParamsSchema.slug` is intentionally module-private
// and deliberately NOT exercised here (it is a query surface, not a write).

const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440100";

const REJECTED_SLUGS = [
  ["path traversal", "../etc/passwd"],
  ["forward separator", "foo/bar"],
  ["backward separator", "foo\\bar"],
  ["uppercase", "Foo"],
] as const;

describe("SLUG_PATTERN", () => {
  it("accepts a canonical lowercase-hyphen slug", () => {
    expect(SLUG_PATTERN.test("valid-slug-1")).toBe(true);
  });

  it.each([
    ["path traversal", "../etc"],
    ["forward separator", "foo/bar"],
    ["backward separator", "foo\\bar"],
    ["uppercase", "Foo"],
    ["underscore", "foo_bar"],
    ["dot-dot", ".."],
  ])("rejects %s (%s)", (_label, slug) => {
    expect(SLUG_PATTERN.test(slug)).toBe(false);
  });
});

describe("createPageSchema slug charset (LOCK-03)", () => {
  it("accepts a canonical slug", () => {
    const result = createPageSchema.safeParse({
      content: "Body",
      category: "entities",
      slug: "valid-slug-1",
    });
    expect(result.success).toBe(true);
  });

  it.each(REJECTED_SLUGS)("rejects %s (%s)", (_label, slug) => {
    const result = createPageSchema.safeParse({
      content: "Body",
      category: "entities",
      slug,
    });
    expect(result.success).toBe(false);
  });

  // The empty-string branch of the refine is load-bearing: an omitted OR empty
  // slug both mean "derive it at the service layer".
  it("still accepts an empty slug (derive-at-service contract preserved)", () => {
    const result = createPageSchema.safeParse({
      content: "Body",
      category: "entities",
      slug: "",
    });
    expect(result.success).toBe(true);
  });
});

describe("updatePageSchema slug charset (LOCK-03)", () => {
  it("accepts a canonical slug", () => {
    const result = updatePageSchema.safeParse({ slug: "valid-slug-1" });
    expect(result.success).toBe(true);
  });

  it.each(REJECTED_SLUGS)("rejects %s (%s)", (_label, slug) => {
    const result = updatePageSchema.safeParse({ slug });
    expect(result.success).toBe(false);
  });
});

describe("wikiWritePreviewSchema slug charset (LOCK-03)", () => {
  it("accepts a canonical slug", () => {
    const result = wikiWritePreviewSchema.safeParse({
      archiveId: ARCHIVE_ID,
      slug: "valid-slug-1",
      title: "Preview page",
      content: "Body",
      action: "create",
    });
    expect(result.success).toBe(true);
  });

  it.each(REJECTED_SLUGS)("rejects %s (%s)", (_label, slug) => {
    const result = wikiWritePreviewSchema.safeParse({
      archiveId: ARCHIVE_ID,
      slug,
      title: "Preview page",
      content: "Body",
      action: "create",
    });
    expect(result.success).toBe(false);
  });
});

// Phase 249 (WR-04): the merge route's body slug is written into the merged
// page's path, so it must enforce the same charset as create/update/preview —
// no inline fourth copy of the pattern.
describe("mergePagesSchema slug charset (WR-04)", () => {
  const mergeBody = (slug: string) => ({
    pageA: "page-a",
    pageB: "page-b",
    title: "Merged page",
    slug,
  });

  it("accepts a canonical slug", () => {
    expect(mergePagesSchema.safeParse(mergeBody("valid-slug-1")).success).toBe(
      true,
    );
  });

  it.each([
    ...REJECTED_SLUGS,
    ["underscore", "foo_bar"],
    ["dot", "v1.2"],
  ] as const)("rejects %s (%s)", (_label, slug) => {
    expect(mergePagesSchema.safeParse(mergeBody(slug)).success).toBe(false);
  });
});

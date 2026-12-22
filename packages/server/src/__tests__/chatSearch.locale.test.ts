// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 276 (SEARCH-02, D-04) — locale vocabulary and documented limitation pin.
 *
 * Postgres-free: pins that the shared 7-config FTS vocabulary never drifts to
 * add `portuguese` or a CJK config/extension, that chat search reuses the
 * shared fragments with no literal english-only FTS call, and that the
 * `pt`/`zh` limitation stays documented in the operator docs.
 */
import fs from "fs";
import path from "path";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {},
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import {
  MULTI_CONFIG_TSVECTOR,
  MULTI_CONFIG_TSQUERY,
} from "../services/ftsService";

const EXPECTED_CONFIGS = [
  "english",
  "italian",
  "german",
  "french",
  "spanish",
  "russian",
  "simple",
].sort();

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const readRepoFile = (rel: string): string =>
  fs.readFileSync(path.join(REPO_ROOT, rel), "utf-8");

function extractedConfigs(expression: string, fn: string): string[] {
  const re = new RegExp(`${fn}\\('([a-z_]+)'`, "g");
  const found: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(expression)) !== null) {
    found.push(match[1]!);
  }
  return found;
}

describe("chat search locale vocabulary (D-04)", () => {
  it("MULTI_CONFIG_TSVECTOR contains exactly the seven shared configs", () => {
    const configs = extractedConfigs(MULTI_CONFIG_TSVECTOR, "to_tsvector");
    expect((MULTI_CONFIG_TSVECTOR.match(/to_tsvector\(/g) ?? []).length).toBe(7);
    expect([...configs].sort()).toEqual(EXPECTED_CONFIGS);
    expect(new Set(configs).size).toBe(7);
  });

  it("MULTI_CONFIG_TSQUERY contains exactly the seven shared configs", () => {
    const configs = extractedConfigs(MULTI_CONFIG_TSQUERY, "websearch_to_tsquery");
    expect((MULTI_CONFIG_TSQUERY.match(/websearch_to_tsquery\(/g) ?? []).length).toBe(7);
    expect([...configs].sort()).toEqual(EXPECTED_CONFIGS);
    expect(new Set(configs).size).toBe(7);
  });

  it("neither fragment contains portuguese, a Chinese config or an extension", () => {
    for (const expression of [MULTI_CONFIG_TSVECTOR, MULTI_CONFIG_TSQUERY]) {
      expect(expression).not.toContain("portuguese");
      expect(expression).not.toContain("zhparser");
      expect(expression).not.toContain("pg_trgm");
      expect(expression).not.toMatch(/'chinese'|'zh'|'chi'/);
    }
  });

  it("chatSearchService references both shared multi-config fragments", () => {
    const source = readRepoFile("packages/server/src/services/chatSearchService.ts");
    expect(source).toContain("MULTI_CONFIG_TSVECTOR");
    expect(source).toContain("MULTI_CONFIG_TSQUERY");
  });

  it("chatSearchService contains no literal english-only FTS call", () => {
    const source = readRepoFile("packages/server/src/services/chatSearchService.ts");
    expect(source).not.toContain("to_tsvector('english'");
    expect(source).not.toContain("to_tsquery('english'");
  });

  it("docs/API.md documents the chat search endpoint and the zh/pt limitation", () => {
    const apiDoc = readRepoFile("docs/API.md");
    expect(apiDoc).toContain("/api/workspaces/:workspaceId/chats/search");
    expect(apiDoc).toContain("Portuguese (`pt`)");
    expect(apiDoc).toContain("Chinese (`zh`)");
    expect(apiDoc).toContain("falls back to `simple`");
    expect(apiDoc).toContain("without spaces");
    expect(apiDoc).toContain("No FTS extension");
  });

  it("docs/ARCHITECTURE.md documents the 7-config chat search limitation", () => {
    const architectureDoc = readRepoFile("docs/ARCHITECTURE.md");
    expect(architectureDoc).toContain("Chat full-text search");
    expect(architectureDoc).toContain("7-config");
    expect(architectureDoc).toContain("MULTI_CONFIG_TSVECTOR");
    expect(architectureDoc).toContain("MULTI_CONFIG_TSQUERY");
    expect(architectureDoc).toContain("`zh` (no segmentation without spaces)");
    expect(architectureDoc).toContain("`pt` (falls back to `simple`, no stemming)");
    expect(architectureDoc).toContain("no extension is added");
  });
});

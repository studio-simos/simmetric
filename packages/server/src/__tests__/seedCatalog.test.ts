// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for MCP catalog seed entries (MCP-06 / D-16 AUGMENT).
 *
 * quick 261117-mcp-catalog (debug marketplace-dead-mcp-entries) superseded
 * D-16: the 12 hand-written placeholder entries were removed — 11 hostnames
 * did not resolve (DNS NXDOMAIN) and mcp.postman.com/sse answered HTTP 404.
 * The seed now ships ONLY the 15 D-15 approved curated entries (IDs 0013..0027).
 *
 * Verifies that:
 *  - the catalog contains exactly the 15 curated entries with real URLs
 *  - none of the 12 retired placeholder IDs/hosts comes back
 *  - entries carry no runtime/phone-home fields (D-03 air-gap)
 *  - the upsert update branch does not clobber admin/runtime-owned fields (D-04)
 *  - the seed is idempotent (upsert called once per entry per run)
 */
import "./helpers/setupEnv";

import { MCP_CATALOG_ENTRIES, seedCatalogEntries } from "../../prisma/seed";

function catalogId(n: number): string {
  const padded = String(n).padStart(4, "0");
  return `b1e3f4a2-${padded}-4000-8000-0000000000${String(n).padStart(2, "0")}`;
}

const CURATED_IDS = Array.from({ length: 15 }, (_, i) => catalogId(i + 13));
const REMOVED_PLACEHOLDER_IDS = Array.from({ length: 12 }, (_, i) => catalogId(i + 1));

const DEAD_PLACEHOLDER_HOSTS = [
  "mcp.github.com",
  "mcp.postman.com",
  "mcp.filesystem.dev",
  "mcp.weather.example.com",
  "mcp.sql-explorer.io",
  "mcp.docker-tools.dev",
  "mcp.email-tools.com",
  "mcp.jira-connect.io",
  "mcp.slack-bridge.dev",
  "mcp.scraper-tools.org",
  "mcp.obsidian-bridge.com",
  "mcp.calendar-tools.dev",
];

function makeMockPrisma() {
  return {
    mcpCatalogEntry: { upsert: jest.fn().mockResolvedValue({}) },
    $disconnect: jest.fn().mockResolvedValue(undefined),
  };
}

describe("mcp catalog seed", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("ships exactly the 15 curated entries (IDs 0013 through 0027)", () => {
    const ids = MCP_CATALOG_ENTRIES.map((e) => e.id);
    expect(MCP_CATALOG_ENTRIES).toHaveLength(CURATED_IDS.length);
    for (const id of CURATED_IDS) {
      expect(ids).toContain(id);
    }
  });

  it("does not seed the 12 retired placeholder entries", () => {
    const ids = new Set(MCP_CATALOG_ENTRIES.map((e) => e.id));
    for (const id of REMOVED_PLACEHOLDER_IDS) {
      expect(ids.has(id)).toBe(false);
    }
  });

  it("does not ship any of the dead placeholder hosts", () => {
    const urls = MCP_CATALOG_ENTRIES.map((e) => e.url);
    for (const host of DEAD_PLACEHOLDER_HOSTS) {
      expect(urls.some((url) => url.includes(host))).toBe(false);
    }
  });

  it("uses real URLs for curated entries", () => {
    const github = MCP_CATALOG_ENTRIES.find((e) => e.id === catalogId(13));
    expect(github?.url).toBe("https://api.githubcopilot.com/mcp");
    const semgrep = MCP_CATALOG_ENTRIES.find((e) => e.id === catalogId(27));
    expect(semgrep?.url).toBe("https://mcp.semgrep.ai/mcp");
  });

  it("ships the verified streamable-http endpoints (quick 261117-s7p)", () => {
    const byId = new Map(MCP_CATALOG_ENTRIES.map((entry) => [entry.id, entry]));
    const verified: Array<[string, string]> = [
      ["0015", "https://bindings.mcp.cloudflare.com/mcp"],
      ["0016", "https://observability.mcp.cloudflare.com/mcp"],
      ["0018", "https://mcp.linear.app/mcp"],
      ["0019", "https://mcp.sentry.dev/mcp"],
      ["0025", "https://mcp.deepwiki.com/mcp"],
      ["0026", "https://docs.mcp.cloudflare.com/mcp"],
      ["0027", "https://mcp.semgrep.ai/mcp"],
    ];
    for (const [padded, url] of verified) {
      const entry = byId.get(`b1e3f4a2-${padded}-4000-8000-0000000000${padded.slice(-2)}`);
      expect(entry?.url).toBe(url);
      expect(entry?.transportType).toBe("streamable-http");
    }
    expect(MCP_CATALOG_ENTRIES).toHaveLength(15);
  });

  it("entries have no phone-home fields and headers='{}' (D-03 air-gap)", () => {
    for (const entry of MCP_CATALOG_ENTRIES) {
      expect(entry).not.toHaveProperty("installCount");
      expect(entry).not.toHaveProperty("healthStatus");
      expect(entry).not.toHaveProperty("consecutiveFailures");
      expect(entry).not.toHaveProperty("lastHealthCheck");
      expect(entry.headers).toBe("{}");
    }
  });

  it("upsert update branch does not include runtime fields (D-04)", async () => {
    const mockPrisma = makeMockPrisma();
    await seedCatalogEntries(mockPrisma);
    const calls = (mockPrisma.mcpCatalogEntry.upsert as jest.Mock).mock.calls;
    expect(calls.length).toBe(MCP_CATALOG_ENTRIES.length);
    for (const call of calls) {
      const update = call[0].update;
      expect(update).not.toHaveProperty("installCount");
      expect(update).not.toHaveProperty("healthStatus");
      expect(update).not.toHaveProperty("consecutiveFailures");
      expect(update).not.toHaveProperty("lastHealthCheck");
    }
  });

  it("is idempotent — upsert called once per entry per run", async () => {
    const mockPrisma = makeMockPrisma();
    await seedCatalogEntries(mockPrisma);
    expect(mockPrisma.mcpCatalogEntry.upsert).toHaveBeenCalledTimes(
      MCP_CATALOG_ENTRIES.length,
    );
    await seedCatalogEntries(mockPrisma);
    expect(mockPrisma.mcpCatalogEntry.upsert).toHaveBeenCalledTimes(
      MCP_CATALOG_ENTRIES.length * 2,
    );
  });
});

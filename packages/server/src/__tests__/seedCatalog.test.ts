// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for MCP catalog seed entries (MCP-06 / D-16 AUGMENT).
 *
 * quick 261117-mcp-catalog (debug marketplace-dead-mcp-entries) removed the 12
 * hand-written placeholder entries (11 NXDOMAIN hosts, one 404). Phase 293
 * (MCP-03, D-12/D-13/D-15) extends the catalog with:
 *  - the 15 curated entries (IDs 0013..0027) mapped to the canonical
 *    kebab-case category vocabulary and marked available;
 *  - 12 Wave 1 usable OAuth entries (IDs 0028..0039: Google Workspace family,
 *    Dropbox, Canva, Slack MCP, Zoom, Higgsfield, Lovable);
 *  - 10 Wave 2 honest non-available entries (IDs 0040..0049) with official
 *    documentation URLs and English availability notes.
 *
 * Verifies that:
 *  - the catalog contains exactly 37 entries with IDs 0013 through 0049
 *  - none of the 12 retired placeholder IDs/hosts comes back
 *  - every category belongs to the 16-id canonical vocabulary
 *  - Wave 1 entries are oauth + available with their expected oauthProvider
 *  - Wave 2 entries are non-available with a non-empty note, authType none and
 *    a documentation URL (never an installable MCP endpoint)
 *  - entries carry no runtime/phone-home fields (D-03 air-gap)
 *  - the upsert update branch persists the new seed-owned fields and does not
 *    clobber deletedAt or admin/runtime-owned fields (D-04/D-13)
 *  - the seed is idempotent (upsert called once per entry per run)
 */
import "./helpers/setupEnv";

import { MCP_CATALOG_ENTRIES, seedCatalogEntries } from "../../prisma/seed";

function catalogId(n: number): string {
  const padded = String(n).padStart(4, "0");
  return `b1e3f4a2-${padded}-4000-8000-0000000000${String(n).padStart(2, "0")}`;
}

const CURATED_IDS = Array.from({ length: 15 }, (_, i) => catalogId(i + 13));
const WAVE1_IDS = Array.from({ length: 12 }, (_, i) => catalogId(i + 28));
const WAVE2_IDS = Array.from({ length: 10 }, (_, i) => catalogId(i + 40));
const ALL_CATALOG_IDS = Array.from({ length: 37 }, (_, i) => catalogId(i + 13));
const REMOVED_PLACEHOLDER_IDS = Array.from({ length: 12 }, (_, i) => catalogId(i + 1));

const CANONICAL_CATEGORIES = [
  "productivity",
  "communication",
  "software-development",
  "design",
  "data-analytics",
  "marketing",
  "payments",
  "project-management",
  "storage-files",
  "observability",
  "database",
  "search",
  "documentation",
  "security",
  "ai-models",
  "other",
];

const WAVE1_EXPECTED: Record<string, { provider: string; url: string }> = {
  [catalogId(28)]: { provider: "google", url: "https://gmailmcp.googleapis.com/mcp/v1" },
  [catalogId(29)]: { provider: "google", url: "https://drivemcp.googleapis.com/mcp/v1" },
  [catalogId(30)]: { provider: "google", url: "https://docsmcp.googleapis.com/mcp/v1" },
  [catalogId(31)]: { provider: "google", url: "https://sheetsmcp.googleapis.com/mcp/v1" },
  [catalogId(32)]: { provider: "google", url: "https://slidesmcp.googleapis.com/mcp/v1" },
  [catalogId(33)]: { provider: "google", url: "https://calendarmcp.googleapis.com/mcp/v1" },
  [catalogId(34)]: { provider: "dropbox", url: "https://mcp.dropbox.com/mcp" },
  [catalogId(35)]: { provider: "canva", url: "https://api.canva.com/connect/v1/mcp" },
  [catalogId(36)]: { provider: "slack_mcp", url: "https://mcp.slack.com/mcp" },
  [catalogId(37)]: { provider: "zoom", url: "https://mcp.zoom.us/mcp/zoom/streamable" },
  [catalogId(38)]: { provider: "higgsfield", url: "https://mcp.higgsfield.ai/mcp" },
  [catalogId(39)]: { provider: "lovable", url: "https://mcp.lovable.dev" },
};

const WAVE2_EXPECTED: Record<string, string> = {
  [catalogId(40)]: "partner_gated", // Booking.com
  [catalogId(41)]: "self_hosted", // Google Analytics
  [catalogId(42)]: "self_hosted", // iCloud Calendar
  [catalogId(43)]: "self_hosted", // iCloud Mail
  [catalogId(44)]: "partner_gated", // Figma
  [catalogId(45)]: "partner_gated", // Skyscanner
  [catalogId(46)]: "partner_gated", // LinkedIn
  [catalogId(47)]: "unavailable", // Etsy
  [catalogId(48)]: "partner_gated", // Spotify
  [catalogId(49)]: "unavailable", // Trip.com (not live as OAuth provider)
};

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

  it("ships exactly 37 entries covering IDs 0013 through 0049", () => {
    const ids = MCP_CATALOG_ENTRIES.map((e) => e.id);
    expect(MCP_CATALOG_ENTRIES).toHaveLength(ALL_CATALOG_IDS.length);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ALL_CATALOG_IDS) {
      expect(ids).toContain(id);
    }
    for (const id of WAVE1_IDS) expect(ids).toContain(id);
    for (const id of WAVE2_IDS) expect(ids).toContain(id);
  });

  it("keeps the 15 curated entries (IDs 0013 through 0027) available with canonical categories", () => {
    const byId = new Map(MCP_CATALOG_ENTRIES.map((entry) => [entry.id, entry]));
    for (const id of CURATED_IDS) {
      const entry = byId.get(id);
      expect(entry).toBeDefined();
      expect(entry?.availabilityStatus).toBe("available");
      expect(entry?.availabilityNote).toBeNull();
      expect(CANONICAL_CATEGORIES).toContain(entry?.category);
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
  });

  it("seeds the 12 Wave 1 entries as available oauth entries with verified endpoints", () => {
    const byId = new Map(MCP_CATALOG_ENTRIES.map((entry) => [entry.id, entry]));
    for (const [id, expected] of Object.entries(WAVE1_EXPECTED)) {
      const entry = byId.get(id);
      expect(entry).toBeDefined();
      expect(entry?.authType).toBe("oauth");
      expect(entry?.oauthProvider).toBe(expected.provider);
      expect(entry?.availabilityStatus).toBe("available");
      expect(entry?.availabilityNote).toBeNull();
      expect(entry?.url).toBe(expected.url);
      expect(entry?.transportType).toBe("streamable-http");
      expect(entry?.verificationTier).toBe("official");
      expect(entry?.headers).toBe("{}");
      expect(CANONICAL_CATEGORIES).toContain(entry?.category);
    }
  });

  it("seeds the 10 Wave 2 entries with honest statuses, English notes and documentation URLs", () => {
    const byId = new Map(MCP_CATALOG_ENTRIES.map((entry) => [entry.id, entry]));
    for (const [id, status] of Object.entries(WAVE2_EXPECTED)) {
      const entry = byId.get(id);
      expect(entry).toBeDefined();
      expect(entry?.availabilityStatus).toBe(status);
      expect(entry?.availabilityStatus).not.toBe("available");
      expect(typeof entry?.availabilityNote).toBe("string");
      expect((entry?.availabilityNote ?? "").trim().length).toBeGreaterThan(0);
      expect(entry?.authType).toBe("none");
      expect(entry?.oauthProvider).toBeNull();
      // Pitfall 18: the URL is an official documentation page, never an
      // installable MCP endpoint.
      expect(entry?.url).toMatch(/^https:\/\//);
      expect(entry?.url.endsWith("/mcp")).toBe(false);
      expect(entry?.url.endsWith("/mcp/")).toBe(false);
      expect(entry?.url.includes("googleapis.com/mcp")).toBe(false);
      expect(entry?.headers).toBe("{}");
      expect(CANONICAL_CATEGORIES).toContain(entry?.category);
    }
  });

  it("uses only canonical category ids across the whole catalog", () => {
    for (const entry of MCP_CATALOG_ENTRIES) {
      expect(CANONICAL_CATEGORIES).toContain(entry.category);
    }
  });

  it("entries have no phone-home/runtime fields and headers='{}' (D-03 air-gap)", () => {
    for (const entry of MCP_CATALOG_ENTRIES) {
      expect(entry).not.toHaveProperty("installCount");
      expect(entry).not.toHaveProperty("healthStatus");
      expect(entry).not.toHaveProperty("consecutiveFailures");
      expect(entry).not.toHaveProperty("lastHealthCheck");
      expect(entry).not.toHaveProperty("lastHealthError");
      expect(entry).not.toHaveProperty("deletedAt");
      expect(entry.headers).toBe("{}");
    }
  });

  it("upsert update branch persists the seed-owned fields and never deletedAt/runtime fields (D-04/D-13)", async () => {
    const mockPrisma = makeMockPrisma();
    await seedCatalogEntries(mockPrisma);
    const calls = (mockPrisma.mcpCatalogEntry.upsert as jest.Mock).mock.calls;
    expect(calls.length).toBe(MCP_CATALOG_ENTRIES.length);
    for (const call of calls) {
      const update = call[0].update;
      const create = call[0].create;
      for (const field of [
        "category",
        "authType",
        "oauthProvider",
        "availabilityStatus",
        "availabilityNote",
      ]) {
        expect(update).toHaveProperty(field);
        expect(create).toHaveProperty(field);
      }
      expect(update).not.toHaveProperty("deletedAt");
      expect(update).not.toHaveProperty("installCount");
      expect(update).not.toHaveProperty("healthStatus");
      expect(update).not.toHaveProperty("consecutiveFailures");
      expect(update).not.toHaveProperty("lastHealthCheck");
      expect(update).not.toHaveProperty("lastHealthError");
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

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { MCP_CATEGORY_IDS } from "@simmetric-chat/shared/constants/mcpCategories";
import {
  availabilityVariant,
  buildCreateEntryBody,
  buildInstallBody,
  buildUninstallBody,
  catalogCategories,
  filterCatalog,
  normalizeMarketplaceCatalog,
} from "@/lib/marketplace-normalize";

const ROW = {
  id: "e1",
  name: "Calendar Scheduler",
  url: "https://calendar.example/sse",
  transportType: "sse",
  description: "Gestisci eventi.",
  category: "Productivity",
  version: "0.5.0",
  author: "TimeWizard",
  authType: "none",
  oauthProvider: null,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
  verificationTier: "unverified",
  healthStatus: "stale",
  lastHealthError: null,
  isInstalled: false,
};

function entryWith(fields: Record<string, unknown>) {
  return normalizeMarketplaceCatalog([{ ...ROW, ...fields }])?.[0];
}

describe("canonical category vocabulary", () => {
  // Phase 293 (MCP-04, D-15): the exact 16 canonical ids, `other` last. The
  // same literals are enforced on every seeded entry by 293-03's
  // seedCatalog.test.ts — this pin keeps the shared constant and the seed
  // vocabulary from drifting independently.
  it("pins the shared constant to the canonical 16-id array with other last", () => {
    expect([...MCP_CATEGORY_IDS]).toEqual([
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
    ]);
  });
});

describe("normalizeMarketplaceCatalog", () => {
  it("reads the catalog and keeps the documented fields", () => {
    const catalog = normalizeMarketplaceCatalog([ROW]);
    expect(catalog).toHaveLength(1);
    expect(catalog?.[0]?.name).toBe("Calendar Scheduler");
  });

  it("drops a row that cannot be opened or installed", () => {
    const catalog = normalizeMarketplaceCatalog([ROW, { id: "e2", name: "Senza URL" }]);
    expect(catalog).toHaveLength(1);
  });

  it("defaults the missing enums instead of printing undefined", () => {
    const [entry] = normalizeMarketplaceCatalog([{ id: "e1", name: "N", url: "u" }]) ?? [];
    expect(entry?.transportType).toBe("sse");
    expect(entry?.verificationTier).toBe("unverified");
    expect(entry?.healthStatus).toBe("unknown");
    expect(entry?.isInstalled).toBe(false);
    expect(entry?.categoryId).toBe("other");
    expect(entry?.categoryRaw).toBeNull();
    expect(entry?.availabilityStatus).toBe("available");
    expect(entry?.availabilityNote).toBeNull();
  });

  it("returns null when the body is not a catalog", () => {
    expect(normalizeMarketplaceCatalog(null)).toBeNull();
    expect(normalizeMarketplaceCatalog({ entries: [] })).toBeNull();
  });
});

describe("category normalization (D-15)", () => {
  it("passes a canonical id through and keeps the raw value", () => {
    const entry = entryWith({ category: "software-development" });
    expect(entry?.categoryId).toBe("software-development");
    expect(entry?.categoryRaw).toBe("software-development");
  });

  it("trims a canonical id with surrounding whitespace", () => {
    const entry = entryWith({ category: "  design  " });
    expect(entry?.categoryId).toBe("design");
    expect(entry?.categoryRaw).toBe("design");
  });

  it("maps a legacy free-form category to other while preserving the raw label", () => {
    const entry = entryWith({ category: "Productivity" });
    expect(entry?.categoryId).toBe("other");
    expect(entry?.categoryRaw).toBe("Productivity");
  });

  it("maps an unknown value to other, keeping the trimmed raw string", () => {
    const entry = entryWith({ category: "  Zeta Tools  " });
    expect(entry?.categoryId).toBe("other");
    expect(entry?.categoryRaw).toBe("Zeta Tools");
  });

  it("maps absent, null and empty categories to other with a null raw value", () => {
    const absent = entryWith({ category: undefined });
    expect(absent?.categoryId).toBe("other");
    expect(absent?.categoryRaw).toBeNull();

    const nulled = entryWith({ category: null });
    expect(nulled?.categoryId).toBe("other");
    expect(nulled?.categoryRaw).toBeNull();

    const empty = entryWith({ category: "   " });
    expect(empty?.categoryId).toBe("other");
    expect(empty?.categoryRaw).toBeNull();
  });

  it("maps a non-string raw category to other with a null raw value", () => {
    const numeric = entryWith({ category: 42 });
    expect(numeric?.categoryId).toBe("other");
    expect(numeric?.categoryRaw).toBeNull();

    const structured = entryWith({ category: { id: "design" } });
    expect(structured?.categoryId).toBe("other");
    expect(structured?.categoryRaw).toBeNull();
  });
});

describe("availability normalization (D-11/D-14)", () => {
  it("defaults an absent availabilityStatus to available", () => {
    const entry = entryWith({ availabilityStatus: undefined });
    expect(entry?.availabilityStatus).toBe("available");
  });

  it.each(["available", "partner_gated", "self_hosted", "unavailable"] as const)(
    "passes the valid status %s through",
    (status) => {
      expect(entryWith({ availabilityStatus: status })?.availabilityStatus).toBe(status);
    },
  );

  it.each([
    ["unknown string", "coming_soon"],
    ["null", null],
    ["number", 1],
    ["object", { status: "available" }],
    ["boolean", true],
  ])("fails closed to unavailable for a present %s value", (_label, value) => {
    expect(entryWith({ availabilityStatus: value })?.availabilityStatus).toBe("unavailable");
  });

  it("trims the availabilityNote and drops blank values", () => {
    expect(entryWith({ availabilityNote: "  Needs a partner agreement.  " })?.availabilityNote).toBe(
      "Needs a partner agreement.",
    );
    expect(entryWith({ availabilityNote: "   " })?.availabilityNote).toBeNull();
    expect(entryWith({ availabilityNote: 42 })?.availabilityNote).toBeNull();
  });
});

describe("catalogCategories", () => {
  it("lists only the canonical categories present, in vocabulary order with other last", () => {
    const catalog = normalizeMarketplaceCatalog([
      { ...ROW, id: "a", category: "other" },
      { ...ROW, id: "b", category: "design" },
      { ...ROW, id: "c", category: "productivity" },
      { ...ROW, id: "d", category: "productivity" },
      { ...ROW, id: "e", category: "Legacy Free Form" },
    ]);
    expect(catalogCategories(catalog ?? [])).toEqual(["productivity", "design", "other"]);
  });

  it("returns an empty list for an empty catalog", () => {
    expect(catalogCategories([])).toEqual([]);
  });
});

describe("filterCatalog", () => {
  const catalog =
    normalizeMarketplaceCatalog([
      { ...ROW, id: "a", name: "Alfa", category: "documentation" },
      { ...ROW, id: "b", name: "Beta", category: "productivity", author: "TimeWizard" },
      { ...ROW, id: "c", name: "Gamma", category: "Legacy Label" },
    ]) ?? [];

  it("matches name, description and author", () => {
    expect(filterCatalog(catalog, "alfa", null)).toHaveLength(1);
    expect(filterCatalog(catalog, "gestisci", null)).toHaveLength(3);
    expect(filterCatalog(catalog, "timewizard", null)).toHaveLength(3);
  });

  it("combines the search with the canonical category id", () => {
    expect(filterCatalog(catalog, "", "productivity")).toHaveLength(1);
    expect(filterCatalog(catalog, "alfa", "productivity")).toHaveLength(0);
    expect(filterCatalog(catalog, "beta", "productivity")).toHaveLength(1);
    expect(filterCatalog(catalog, "", "other")).toHaveLength(1);
  });
});

describe("availabilityVariant", () => {
  it("maps each closed status to its badge variant", () => {
    expect(availabilityVariant("available")).toBe("secondary");
    expect(availabilityVariant("partner_gated")).toBe("outline");
    expect(availabilityVariant("self_hosted")).toBe("outline");
    expect(availabilityVariant("unavailable")).toBe("destructive");
  });
});

describe("request bodies", () => {
  it("always sends the workspace on install, and a name only when asked", () => {
    expect(buildInstallBody("w1")).toEqual({ workspaceId: "w1" });
    expect(buildInstallBody("w1", "  ")).toEqual({ workspaceId: "w1" });
    expect(buildInstallBody("w1", " Nuovo nome ")).toEqual({
      workspaceId: "w1",
      name: "Nuovo nome",
    });
  });

  // quick 261117-stu: the write-only credential travels only when non-empty.
  it("adds the credential only when it is non-empty", () => {
    expect(buildInstallBody("w1", undefined, "  ")).toEqual({ workspaceId: "w1" });
    expect(buildInstallBody("w1", undefined, " s3cr3t ")).toEqual({
      workspaceId: "w1",
      credential: "s3cr3t",
    });
  });

  it("normalizes the static entry injection shape with the server defaults", () => {
    const [entry] = normalizeMarketplaceCatalog([ROW]) ?? [];
    expect(entry?.authHeaderName).toBe("Authorization");
    expect(entry?.authValuePrefix).toBe("Bearer ");
    const [custom] =
      normalizeMarketplaceCatalog([
        { ...ROW, authType: "static", authHeaderName: "X-Api-Key", authValuePrefix: "" },
      ]) ?? [];
    expect(custom?.authType).toBe("static");
    expect(custom?.authHeaderName).toBe("X-Api-Key");
    expect(custom?.authValuePrefix).toBe("");
  });

  it("sends the workspace on uninstall", () => {
    expect(buildUninstallBody("w1")).toEqual({ workspaceId: "w1" });
  });

  it("omits empty optional fields on create", () => {
    const body = buildCreateEntryBody({
      name: " N ",
      url: " u ",
      transportType: "sse",
      description: "",
      category: "",
      version: "1.0",
      author: "",
      verificationTier: "official",
    });
    expect(body).toEqual({
      name: "N",
      url: "u",
      transportType: "sse",
      verificationTier: "official",
      version: "1.0",
    });
  });
});

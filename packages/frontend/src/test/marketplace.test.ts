// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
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
  });

  it("returns null when the body is not a catalog", () => {
    expect(normalizeMarketplaceCatalog(null)).toBeNull();
    expect(normalizeMarketplaceCatalog({ entries: [] })).toBeNull();
  });
});

describe("catalogCategories", () => {
  it("lists the real categories once, alphabetically", () => {
    const catalog = normalizeMarketplaceCatalog([
      { ...ROW, id: "a", category: "Zeta" },
      { ...ROW, id: "b", category: "Alfa" },
      { ...ROW, id: "c", category: "Alfa" },
      { ...ROW, id: "d", category: null },
    ]);
    expect(catalogCategories(catalog ?? [])).toEqual(["Alfa", "Zeta"]);
  });
});

describe("filterCatalog", () => {
  const catalog =
    normalizeMarketplaceCatalog([
      { ...ROW, id: "a", name: "Alfa", category: "Docs" },
      { ...ROW, id: "b", name: "Beta", category: "Calendar", author: "TimeWizard" },
    ]) ?? [];

  it("matches name, description and author", () => {
    expect(filterCatalog(catalog, "alfa", null)).toHaveLength(1);
    expect(filterCatalog(catalog, "gestisci", null)).toHaveLength(2);
    expect(filterCatalog(catalog, "timewizard", null)).toHaveLength(2);
  });

  it("combines the search with the category", () => {
    expect(filterCatalog(catalog, "", "Calendar")).toHaveLength(1);
    expect(filterCatalog(catalog, "alfa", "Calendar")).toHaveLength(0);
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

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  canManageLicense,
  canUninstall,
  isManageable,
  normalizePluginList,
} from "@/lib/plugin-normalize";

const NATIVE = {
  id: "native:@acme/plugin",
  slug: "acme+plugin",
  packageName: "@acme/plugin",
  displayName: "acme",
  version: null,
  apiVersion: 0,
  enabled: true,
  status: "loaded",
  lastError: null,
  licenseMode: "self",
  licenseStatus: null,
  licenseCheckedAt: null,
  source: "native",
  createdAt: "2026-11-05T10:00:00.000Z",
  updatedAt: "2026-11-05T10:00:00.000Z",
};

const MANAGED = {
  ...NATIVE,
  id: "p1",
  slug: "acme",
  packageName: "acme-plugin",
  source: "managed",
  status: "installed",
  licenseMode: "platform",
  licenseStatus: null,
};

describe("normalizePluginList", () => {
  it("reads the envelope and keeps the restart mode", () => {
    const list = normalizePluginList({ restartMode: "supervisor", plugins: [NATIVE, MANAGED] });
    expect(list?.restartMode).toBe("supervisor");
    expect(list?.plugins).toHaveLength(2);
  });

  it("falls back to manual when the mode is unknown", () => {
    expect(normalizePluginList({ restartMode: "altro", plugins: [] })?.restartMode).toBe("manual");
  });

  it("drops a row that cannot be addressed", () => {
    const list = normalizePluginList({
      restartMode: "manual",
      plugins: [NATIVE, { id: "p2", slug: "s" }],
    });
    expect(list?.plugins).toHaveLength(1);
  });

  it("returns null when the body is not the list envelope", () => {
    expect(normalizePluginList(null)).toBeNull();
    expect(normalizePluginList({ plugins: "niente" })).toBeNull();
  });
});

describe("management rules", () => {
  const native = normalizePluginList({ restartMode: "manual", plugins: [NATIVE] })?.plugins[0];
  const managed = normalizePluginList({ restartMode: "manual", plugins: [MANAGED] })?.plugins[0];

  it("never manages a detected plugin", () => {
    expect(native && isManageable(native)).toBe(false);
    expect(managed && isManageable(managed)).toBe(true);
  });

  it("uninstalls only a managed, disabled row", () => {
    expect(managed && canUninstall(managed)).toBe(false);
    expect(managed && canUninstall({ ...managed, enabled: false })).toBe(true);
    expect(native && canUninstall({ ...native, enabled: false })).toBe(false);
  });

  it("offers a licence only for platform-mode managed rows", () => {
    expect(managed && canManageLicense(managed)).toBe(true);
    expect(managed && canManageLicense({ ...managed, licenseMode: "self" })).toBe(false);
    expect(native && canManageLicense(native)).toBe(false);
  });
});

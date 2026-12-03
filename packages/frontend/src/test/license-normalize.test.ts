// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import {
  licenseReasonMessageKey,
  licenseRejectReasonFrom,
  normalizeInstanceLicenseStatus,
  normalizeLicenseSaveResult,
} from "@/lib/license-normalize";

describe("normalizeInstanceLicenseStatus", () => {
  it("legge uno stato completo", () => {
    expect(
      normalizeInstanceLicenseStatus({
        source: "slot",
        tier: "enterprise",
        licensee: "ACME Srl",
        expiresAt: "2027-01-31T00:00:00.000Z",
        reason: "ok",
        envLicenseKeyPresent: false,
      }),
    ).toEqual({
      source: "slot",
      tier: "enterprise",
      licensee: "ACME Srl",
      expiresAt: "2027-01-31T00:00:00.000Z",
      expiresAtUnreadable: false,
      reason: "ok",
      envLicenseKeyPresent: false,
    });
  });

  it("una data illeggibile diventa null ma resta distinguibile da un'assenza", () => {
    const status = normalizeInstanceLicenseStatus({
      source: "slot",
      tier: "enterprise",
      licensee: "ACME",
      expiresAt: "non una data",
      reason: "ok",
    });
    expect(status?.expiresAt).toBeNull();
    // "no expiry" and "an expiry we cannot read" are two different claims.
    expect(status?.expiresAtUnreadable).toBe(true);

    expect(
      normalizeInstanceLicenseStatus({
        source: "community",
        tier: "community",
        expiresAt: null,
        reason: "missing",
      })?.expiresAtUnreadable,
    ).toBe(false);
  });

  it("una sorgente o un tier sconosciuti degradano a community", () => {
    const status = normalizeInstanceLicenseStatus({ source: "boh", tier: "boh" });
    expect(status?.source).toBe("community");
    expect(status?.tier).toBe("community");
    expect(status?.reason).toBe("missing");
  });

  it("un corpo non oggetto restituisce null", () => {
    expect(normalizeInstanceLicenseStatus(null)).toBeNull();
    expect(normalizeInstanceLicenseStatus("nope")).toBeNull();
  });
});

describe("normalizeLicenseSaveResult", () => {
  it("legge l'esito del salvataggio", () => {
    expect(
      normalizeLicenseSaveResult({
        licenseStatus: "verified",
        tier: "enterprise",
        licensee: "ACME",
        expiresAt: "2027-01-31T00:00:00.000Z",
      }),
    ).toEqual({ tier: "enterprise", licensee: "ACME", expiresAt: "2027-01-31T00:00:00.000Z" });
  });

  it("non inventa un licenziato quando il corpo è vuoto", () => {
    expect(normalizeLicenseSaveResult({})).toEqual({
      tier: "community",
      licensee: null,
      expiresAt: null,
    });
  });
});

describe("licenseRejectReasonFrom", () => {
  it("estrae il motivo del rifiuto da ApiError.details", () => {
    const error = new ApiError(400, "License key rejected", {
      error: "License key rejected",
      reason: "expired",
    });
    expect(licenseRejectReasonFrom(error)).toBe("expired");
  });

  it("non inventa un motivo quando non c'è", () => {
    expect(licenseRejectReasonFrom(new Error("boom"))).toBeNull();
    expect(licenseRejectReasonFrom(new ApiError(500, "boom"))).toBeNull();
  });
});

describe("licenseReasonMessageKey", () => {
  it("distingue i motivi che una persona può correggere", () => {
    expect(licenseReasonMessageKey("expired")).toBe("settings.license.reasonExpired");
    expect(licenseReasonMessageKey("plugin_bound")).toBe("settings.license.reasonPluginBound");
    expect(licenseReasonMessageKey("community_tier")).toBe("settings.license.reasonCommunityTier");
    expect(licenseReasonMessageKey("invalid")).toBe("settings.license.reasonInvalid");
    expect(licenseReasonMessageKey("qualcosa")).toBe("settings.license.reasonInvalid");
  });
});

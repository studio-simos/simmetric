// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ApiError } from "./api";
import {
  LICENSE_REJECT_REASONS,
  LICENSE_SOURCES,
  type InstanceLicenseRejectReason,
  type InstanceLicenseSource,
  type LicenseReason,
  type LicenseSaveProjection,
  type LicenseTier,
  type NormalizedInstanceLicenseStatus,
} from "@simmetric-chat/shared/types/license";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** An unreadable date is reported as absent rather than printed as "Invalid Date". */
function asTimestamp(value: unknown): string | null {
  return readTimestamp(value).value;
}

/** Tells "absent" apart from "present but unreadable" — the caller renders them differently. */
function readTimestamp(value: unknown): { value: string | null; unreadable: boolean } {
  const text = asString(value);
  if (!text) return { value: null, unreadable: false };
  return Number.isNaN(Date.parse(text))
    ? { value: null, unreadable: true }
    : { value: text, unreadable: false };
}

function asSource(value: unknown): InstanceLicenseSource {
  return LICENSE_SOURCES.includes(value as InstanceLicenseSource)
    ? (value as InstanceLicenseSource)
    : "community";
}

function asTier(value: unknown): LicenseTier {
  return value === "enterprise" ? "enterprise" : "community";
}

function asReason(value: unknown): LicenseReason {
  if (value === "ok") return "ok";
  return LICENSE_REJECT_REASONS.includes(value as InstanceLicenseRejectReason)
    ? (value as InstanceLicenseRejectReason)
    : "missing";
}

/**
 * `null` when the body is not an object at all: the caller says the state is
 * unknown instead of pretending the installation is Community.
 */
export function normalizeInstanceLicenseStatus(
  raw: unknown,
): NormalizedInstanceLicenseStatus | null {
  const record = asRecord(raw);
  if (!record) return null;
  const expiry = readTimestamp(record["expiresAt"]);
  return {
    source: asSource(record["source"]),
    tier: asTier(record["tier"]),
    licensee: asString(record["licensee"]),
    expiresAt: expiry.value,
    expiresAtUnreadable: expiry.unreadable,
    reason: asReason(record["reason"]),
    envLicenseKeyPresent: record["envLicenseKeyPresent"] === true,
  };
}

export function normalizeLicenseSaveResult(raw: unknown): LicenseSaveProjection {
  const record = asRecord(raw);
  if (!record) return { tier: "community", licensee: null, expiresAt: null };
  return {
    tier: asTier(record["tier"]),
    licensee: asString(record["licensee"]),
    expiresAt: asTimestamp(record["expiresAt"]),
  };
}

/**
 * A rejected key answers `400 { error, reason }`, and `handleResponse` keeps
 * that legacy body in `ApiError.details` — not as a field of the error.
 */
export function licenseRejectReasonFrom(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return asString(asRecord(error.details)?.["reason"]);
}

/** Every reject reason gets its own sentence: they need different fixes. */
export function licenseReasonMessageKey(reason: string): string {
  switch (reason) {
    case "expired":
      return "settings.license.reasonExpired";
    case "plugin_bound":
      return "settings.license.reasonPluginBound";
    case "community_tier":
      return "settings.license.reasonCommunityTier";
    default:
      return "settings.license.reasonInvalid";
  }
}

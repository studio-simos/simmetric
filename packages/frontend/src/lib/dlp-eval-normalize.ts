// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The DLP evaluation gate and the legacy backfill. Every number here is the
 * server's: a malformed reply is `null`, never a row of zeroes.
 */
export interface DlpEvalClassRow {
  entityClass: string;
  detected: number;
  expected: number;
  falsePositives: number;
}

export type DlpEvalResult =
  | { noRun: true; passed: false }
  | {
      noRun: false;
      passed: boolean;
      fpRate: number;
      totalChecks: number;
      perClass: DlpEvalClassRow[];
      lastRun: string;
      nerMode: "live" | "stub" | "skipped";
    };

export interface DlpBackfillResult {
  enqueued: number;
  skipped: number;
  totalEligible: number;
  /** Every entry the server reported, string or not: the count decides the outcome. */
  errorCount: number;
}

const NER_MODES = ["live", "stub", "skipped"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function classRow(raw: unknown): DlpEvalClassRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const entityClass = record["entityClass"];
  const detected = count(record["detected"]);
  const expected = count(record["expected"]);
  const falsePositives = count(record["falsePositives"]);
  if (typeof entityClass !== "string" || entityClass === "") return null;
  if (detected === null || expected === null || falsePositives === null) return null;
  return { entityClass, detected, expected, falsePositives };
}

export function normalizeDlpEvalResult(raw: unknown): DlpEvalResult | null {
  const record = asRecord(raw);
  if (!record) return null;

  const noRun = record["noRun"];
  if (noRun === true) {
    return record["passed"] === false ? { noRun: true, passed: false } : null;
  }
  if (noRun !== undefined && noRun !== false) return null;

  const passed = record["passed"];
  const fpRate = record["fpRate"];
  const totalChecks = count(record["totalChecks"]);
  const perClassRaw = record["perClass"];
  const lastRun = record["lastRun"];
  const nerMode = record["nerMode"];

  if (typeof passed !== "boolean") return null;
  if (typeof fpRate !== "number" || !Number.isFinite(fpRate) || fpRate < 0) return null;
  if (totalChecks === null) return null;
  if (!Array.isArray(perClassRaw)) return null;
  if (typeof lastRun !== "string" || lastRun === "") return null;
  if (typeof nerMode !== "string" || !NER_MODES.includes(nerMode as (typeof NER_MODES)[number])) {
    return null;
  }

  const perClass = perClassRaw.flatMap((row) => {
    const parsed = classRow(row);
    return parsed ? [parsed] : [];
  });

  return {
    noRun: false,
    passed,
    fpRate,
    totalChecks,
    perClass,
    lastRun,
    nerMode: nerMode as (typeof NER_MODES)[number],
  };
}

export function normalizeDlpBackfill(raw: unknown): DlpBackfillResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const enqueued = count(record["enqueued"]);
  const skipped = count(record["skipped"]);
  const totalEligible = count(record["totalEligible"]);
  const errors = record["errors"];
  if (enqueued === null || skipped === null || totalEligible === null) return null;
  if (!Array.isArray(errors)) return null;
  return { enqueued, skipped, totalEligible, errorCount: errors.length };
}

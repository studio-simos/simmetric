// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * A five-field cron expression the server's scheduler can actually run.
 * Every field is range-checked: a typo like `0 25 * * *` must be refused here,
 * because the job would log a warning and silently fall back to the default
 * cadence while the UI reported a successful save.
 */
const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

interface FieldSpec {
  min: number;
  max: number;
  names?: readonly string[];
  nameOffset?: number;
}

const FIELDS: readonly FieldSpec[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12, names: MONTH_NAMES, nameOffset: 1 },
  { min: 0, max: 7, names: DAY_NAMES, nameOffset: 0 },
];

function toNumber(token: string, spec: FieldSpec): number | null {
  if (spec.names) {
    const index = spec.names.indexOf(token.toLowerCase());
    if (index !== -1) return (spec.nameOffset ?? 0) + index;
  }
  if (!/^\d+$/.test(token)) return null;
  return Number(token);
}

function isField(expression: string, spec: FieldSpec): boolean {
  return expression.split(",").every((item) => {
    if (item === "") return false;

    const parts = item.split("/");
    if (parts.length > 2) return false;
    const base = parts[0] ?? "";
    const step = parts[1];
    if (step !== undefined) {
      if (!/^\d+$/.test(step) || Number(step) < 1) return false;
    }
    if (base === "*") return true;

    const range = base.split("-");
    if (range.length > 2) return false;
    const start = toNumber(range[0] ?? "", spec);
    if (start === null || start < spec.min || start > spec.max) return false;
    if (range[1] === undefined) return true;

    const end = toNumber(range[1], spec);
    return end !== null && end >= spec.min && end <= spec.max && end >= start;
  });
}

export function isCronExpression(value: string): boolean {
  const fields = value.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((field, index) => isField(field, FIELDS[index]!));
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  isSynthesisStatus,
  type SynthesisAction,
  type SynthesisBudget,
  type SynthesisChange,
  type SynthesisClaim,
  type SynthesisConfidence,
  type SynthesisContradiction,
  type SynthesisContradictionConfidence,
  type SynthesisPreview,
  type SynthesisRun,
  type SynthesisSource,
} from "./synthesis-types";

const ACTIONS: readonly SynthesisAction[] = ["create", "update", "skip"];
const CONFIDENCES: readonly SynthesisConfidence[] = ["HIGH", "MEDIUM", "LOW", "UNVERIFIED"];
const CONTRADICTION_CONFIDENCES: readonly SynthesisContradictionConfidence[] = [
  "HIGH",
  "MEDIUM",
  "LOW",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRequired(value: unknown): string | null {
  const text = readString(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readCount(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function readNumberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function readAction(value: unknown): SynthesisAction {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value)
    ? (value as SynthesisAction)
    : "skip";
}

function readConfidence(value: unknown): SynthesisConfidence {
  return typeof value === "string" && (CONFIDENCES as readonly string[]).includes(value)
    ? (value as SynthesisConfidence)
    : "UNVERIFIED";
}

function readContradictionConfidence(value: unknown): SynthesisContradictionConfidence {
  return typeof value === "string" &&
    (CONTRADICTION_CONFIDENCES as readonly string[]).includes(value)
    ? (value as SynthesisContradictionConfidence)
    : "LOW";
}

function readSources(raw: unknown): SynthesisSource[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const record = asRecord(item);
    const fileName = readString(record?.["fileName"]);
    if (!record || fileName === null) return [];
    return [{ fileName, ingestDate: readString(record["ingestDate"]) ?? "" }];
  });
}

function normalizeChange(raw: unknown): SynthesisChange | null {
  const record = asRecord(raw);
  if (!record) return null;
  const pageSlug = readRequired(record["pageSlug"]);
  const title = readRequired(record["title"]);
  if (pageSlug === null || title === null) return null;

  return {
    pageSlug,
    action: readAction(record["action"]),
    category: readString(record["category"]) ?? "",
    title,
    currentContent: readString(record["currentContent"]),
    proposedContent: readString(record["proposedContent"]) ?? "",
    confidence: readConfidence(record["confidence"]),
    sources: readSources(record["sources"]),
    approved: record["approved"] === true,
  };
}

function readClaim(raw: unknown): SynthesisClaim {
  const record = asRecord(raw);
  return {
    text: readString(record?.["text"]) ?? "",
    source: readString(record?.["source"]) ?? "",
    date: readString(record?.["date"]) ?? "",
  };
}

function normalizeContradiction(raw: unknown): SynthesisContradiction | null {
  const record = asRecord(raw);
  if (!record) return null;
  const pageSlug = readRequired(record["pageSlug"]);
  if (pageSlug === null) return null;
  return {
    pageSlug,
    claimA: readClaim(record["claimA"]),
    claimB: readClaim(record["claimB"]),
    confidence: readContradictionConfidence(record["confidence"]),
  };
}

function normalizePreview(raw: unknown, fallback: SynthesisBudget): SynthesisPreview | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const record = asRecord(value);
  if (!record) return null;

  const changes = Array.isArray(record["changes"])
    ? record["changes"].flatMap((item) => {
        const change = normalizeChange(item);
        return change ? [change] : [];
      })
    : [];
  const contradictions = Array.isArray(record["contradictions"])
    ? record["contradictions"].flatMap((item) => {
        const contradiction = normalizeContradiction(item);
        return contradiction ? [contradiction] : [];
      })
    : [];

  const budgetRecord = asRecord(record["budgetUsed"]);
  return {
    changes,
    contradictions,
    budget: {
      pagesRead: readNumberOr(budgetRecord?.["pagesRead"], fallback.pagesRead),
      pagesWritten: readNumberOr(budgetRecord?.["pagesWritten"], fallback.pagesWritten),
      tokensUsed: readNumberOr(budgetRecord?.["tokensUsed"], fallback.tokensUsed),
      llmCallsUsed: readNumberOr(budgetRecord?.["llmCallsUsed"], fallback.llmCallsUsed),
    },
  };
}

/** A run is dropped only when it cannot be identified at all. */
export function normalizeSynthesisRun(raw: unknown): SynthesisRun | null {
  const record = asRecord(raw);
  if (!record) return null;

  const id = readRequired(record["id"]);
  const archiveId = readRequired(record["archiveId"]);
  if (id === null || archiveId === null) return null;

  const counts: SynthesisBudget = {
    pagesRead: readCount(record["pagesRead"]),
    pagesWritten: readCount(record["pagesWritten"]),
    tokensUsed: readCount(record["tokensUsed"]),
    llmCallsUsed: readCount(record["llmCallsUsed"]),
  };
  const archive = asRecord(record["archive"]);

  return {
    id,
    archiveId,
    name: readString(record["name"]) ?? "",
    archiveName: readString(archive?.["name"]),
    status: isSynthesisStatus(record["status"]) ? record["status"] : "PENDING",
    counts: {
      ...counts,
      contradictions: readCount(record["contradictionsFound"]),
    },
    preview: normalizePreview(record["previewJson"], counts),
    error: readString(record["error"]),
    createdAt: readString(record["createdAt"]) ?? "",
    updatedAt: readString(record["updatedAt"]) ?? "",
  };
}

export function normalizeSynthesisRuns(raw: unknown): SynthesisRun[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const run = normalizeSynthesisRun(item);
    return run ? [run] : [];
  });
}

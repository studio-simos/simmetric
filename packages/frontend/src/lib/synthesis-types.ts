// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Wire model of the synthesis runs (`/synthesis` API of simmetric-chat). A run
 * proposes wiki pages derived from the documents of an archive; a person
 * approves or rejects them.
 */

export const SYNTHESIS_STATUSES = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "APPROVED",
  "REJECTED",
  "PARTIAL",
  "FAILED",
] as const;

export type SynthesisStatus = (typeof SYNTHESIS_STATUSES)[number];

export function isSynthesisStatus(value: unknown): value is SynthesisStatus {
  return typeof value === "string" && (SYNTHESIS_STATUSES as readonly string[]).includes(value);
}

export type SynthesisConfidence = "HIGH" | "MEDIUM" | "LOW" | "UNVERIFIED";
export type SynthesisContradictionConfidence = "HIGH" | "MEDIUM" | "LOW";
export type SynthesisAction = "create" | "update" | "skip";

export interface SynthesisSource {
  fileName: string;
  ingestDate: string;
}

export interface SynthesisChange {
  pageSlug: string;
  action: SynthesisAction;
  category: string;
  title: string;
  currentContent: string | null;
  proposedContent: string;
  confidence: SynthesisConfidence;
  sources: SynthesisSource[];
  approved: boolean;
}

export interface SynthesisClaim {
  text: string;
  source: string;
  date: string;
}

export interface SynthesisContradiction {
  pageSlug: string;
  claimA: SynthesisClaim;
  claimB: SynthesisClaim;
  confidence: SynthesisContradictionConfidence;
}

export interface SynthesisBudget {
  pagesRead: number;
  pagesWritten: number;
  tokensUsed: number;
  llmCallsUsed: number;
}

export interface SynthesisPreview {
  changes: SynthesisChange[];
  contradictions: SynthesisContradiction[];
  budget: SynthesisBudget;
}

interface SynthesisCounts extends SynthesisBudget {
  contradictions: number;
}

/** One run from `GET /synthesis/status` or `GET /synthesis/:id`. */
export interface SynthesisRun {
  id: string;
  archiveId: string;
  name: string;
  /** `archive.name` when the server includes the relation. */
  archiveName: string | null;
  status: SynthesisStatus;
  counts: SynthesisCounts;
  preview: SynthesisPreview | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

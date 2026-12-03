// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  destinationToAssignBody,
  hasInFlightDraft,
  isDraftInFlight,
  isDraftSettled,
  isLegInFlight,
  isLegTerminal,
  normalizeUploadDrafts,
} from "@/lib/upload-draft-normalize";
import type { UploadDraft } from "@/lib/upload-draft-types";

const draft: UploadDraft = {
  id: "d0",
  parseStatus: "uploaded",
  originalName: "base.pdf",
  fileSize: 10,
  mimeType: "application/pdf",
  expiresAt: "2026-11-04T10:00:00Z",
  ragStatus: null,
  kbStatus: null,
  ragProgress: null,
  kbProgress: null,
  ragEnabled: false,
  kbEnabled: false,
  assignedArchiveId: null,
  ragJobId: null,
};

describe("normalizeUploadDrafts", () => {
  it("normalizza un draft completo", () => {
    expect(
      normalizeUploadDrafts([
        {
          id: "d1",
          parseStatus: "assigned",
          originalName: "a.pdf",
          fileSize: 10,
          mimeType: "application/pdf",
          expiresAt: "2026-11-04T10:00:00Z",
          ragStatus: "processing",
          kbStatus: null,
          ragProgress: 40,
          kbProgress: null,
          ragEnabled: true,
          kbEnabled: false,
          assignedArchiveId: null,
          ragJobId: null,
        },
      ]),
    ).toEqual([expect.objectContaining({ id: "d1", ragProgress: 40 })]);
  });

  it("distingue payload illeggibile da elenco vuoto", () => {
    expect(normalizeUploadDrafts({ nope: true })).toBeNull();
    expect(normalizeUploadDrafts([])).toEqual([]);
  });

  it("scarta le righe senza id o nome", () => {
    expect(
      normalizeUploadDrafts([
        { id: "", originalName: "a.pdf" },
        { id: "d1", originalName: "" },
        { id: "d2", originalName: "b.pdf" },
      ]),
    ).toEqual([expect.objectContaining({ id: "d2" })]);
  });

  it("riempie i campi mancanti senza inventare stati", () => {
    expect(normalizeUploadDrafts([{ id: "d1", originalName: "a.pdf" }])).toEqual([
      {
        ...draft,
        id: "d1",
        originalName: "a.pdf",
        parseStatus: "",
        fileSize: 0,
        mimeType: "",
        expiresAt: "",
      },
    ]);
  });

  it("mappa le destinazioni sul corpo assign", () => {
    expect(destinationToAssignBody("unassigned")).toEqual({ rag: false, kb: false });
    expect(destinationToAssignBody("rag")).toEqual({ rag: true, kb: false });
    expect(destinationToAssignBody("kb", "a1")).toEqual({ rag: false, kb: true, archiveId: "a1" });
    expect(destinationToAssignBody("both", "a1")).toEqual({
      rag: true,
      kb: true,
      archiveId: "a1",
    });
    expect(() => destinationToAssignBody("kb")).toThrow();
  });

  it("sa quando una gamba è ancora in volo", () => {
    expect(
      hasInFlightDraft([
        { ...draft, parseStatus: "assigned", ragEnabled: true, ragStatus: "processing" },
      ]),
    ).toBe(true);
    expect(
      hasInFlightDraft([
        {
          ...draft,
          parseStatus: "assigned",
          ragEnabled: true,
          kbEnabled: true,
          ragStatus: "completed",
          kbStatus: "COMPLETED",
        },
      ]),
    ).toBe(false);
  });

  it("considera in volo un draft assegnato con una gamba abilitata non terminale", () => {
    expect(hasInFlightDraft([{ ...draft, parseStatus: "assigned", ragEnabled: true }])).toBe(true);
    expect(
      hasInFlightDraft([
        { ...draft, parseStatus: "assigned", kbEnabled: true, kbStatus: "PROCESSING" },
      ]),
    ).toBe(true);
    expect(hasInFlightDraft([])).toBe(false);
    expect(hasInFlightDraft(undefined)).toBe(false);
  });

  it("conclude un draft le cui gambe sono fallite o annullate", () => {
    const failedRag: UploadDraft = {
      ...draft,
      parseStatus: "assigned",
      ragEnabled: true,
      ragStatus: "failed",
    };
    expect(isDraftInFlight(failedRag)).toBe(false);
    expect(isDraftSettled(failedRag)).toBe(true);
    expect(hasInFlightDraft([failedRag])).toBe(false);

    const cancelled: UploadDraft = {
      ...draft,
      parseStatus: "assigned",
      ragEnabled: true,
      kbEnabled: true,
      ragStatus: "failed",
      kbStatus: "CANCELLED",
    };
    expect(isDraftInFlight(cancelled)).toBe(false);
    expect(isDraftSettled(cancelled)).toBe(true);
  });

  it("tiene in volo un draft con una gamba ancora attiva accanto a una fallita", () => {
    const mixed: UploadDraft = {
      ...draft,
      parseStatus: "assigned",
      ragEnabled: true,
      kbEnabled: true,
      ragStatus: "failed",
      kbStatus: "PROCESSING",
    };
    expect(isDraftInFlight(mixed)).toBe(true);
    expect(isDraftSettled(mixed)).toBe(false);
  });

  it("usa gli stati non nulli per le righe legacy senza flag", () => {
    expect(isDraftInFlight({ ...draft, parseStatus: "assigned", ragStatus: "processing" })).toBe(
      true,
    );
    expect(isDraftInFlight({ ...draft, parseStatus: "assigned", ragStatus: "failed" })).toBe(false);
    expect(isDraftInFlight({ ...draft, parseStatus: "assigned" })).toBe(false);
  });

  it("un draft done è concluso", () => {
    expect(isDraftSettled({ ...draft, parseStatus: "done" })).toBe(true);
    expect(isDraftInFlight({ ...draft, parseStatus: "done" })).toBe(false);
  });

  it("tratta uno stato di gamba vuoto come non avviato", () => {
    expect(
      normalizeUploadDrafts([{ id: "d1", originalName: "a.pdf", ragStatus: "", kbStatus: "" }]),
    ).toEqual([expect.objectContaining({ ragStatus: null, kbStatus: null })]);
    expect(isLegInFlight("")).toBe(false);
    expect(isLegTerminal("")).toBe(false);
  });

  it("riconosce una gamba terminale senza distinguere maiuscole e minuscole", () => {
    expect(isLegTerminal("completed")).toBe(true);
    expect(isLegTerminal("COMPLETED")).toBe(true);
    expect(isLegTerminal("failed")).toBe(true);
    expect(isLegTerminal("FAILED")).toBe(true);
    expect(isLegTerminal("cancelled")).toBe(true);
    expect(isLegTerminal("CANCELLED")).toBe(true);
    expect(isLegTerminal("processing")).toBe(false);
    expect(isLegTerminal("PROCESSING")).toBe(false);
    expect(isLegTerminal(null)).toBe(false);
  });

  it("riconosce le gambe senza distinguere maiuscole e minuscole", () => {
    expect(isLegInFlight("processing")).toBe(true);
    expect(isLegInFlight("PROCESSING")).toBe(true);
    expect(isLegInFlight("completed")).toBe(false);
    expect(isLegInFlight("COMPLETED")).toBe(false);
    expect(isLegInFlight("failed")).toBe(false);
    expect(isLegInFlight("CANCELLED")).toBe(false);
    expect(isLegInFlight(null)).toBe(false);
    expect(isLegInFlight("")).toBe(false);
  });
});

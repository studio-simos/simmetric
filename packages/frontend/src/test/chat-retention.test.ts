// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { parseRetentionDays, parseStoredRetention, retentionIsShorter } from "@/lib/chat-retention";

describe("parseRetentionDays", () => {
  it("legge un intero positivo anche con spazi", () => {
    expect(parseRetentionDays("30")).toBe(30);
    expect(parseRetentionDays(" 30 ")).toBe(30);
  });

  it("vuoto, zero, negativo, non numerico e frazionario sono spento", () => {
    expect(parseRetentionDays("")).toBeNull();
    expect(parseRetentionDays("0")).toBeNull();
    expect(parseRetentionDays("-5")).toBeNull();
    expect(parseRetentionDays("abc")).toBeNull();
    expect(parseRetentionDays("1.5")).toBeNull();
  });
});

describe("parseStoredRetention", () => {
  it("un valore positivo frazionario è una finestra per il reaper, non spento", () => {
    expect(parseStoredRetention("1.5")).toBe(1.5);
  });

  it("vuoto, zero, negativo e non numerico sono spento", () => {
    expect(parseStoredRetention("")).toBeNull();
    expect(parseStoredRetention("0")).toBeNull();
    expect(parseStoredRetention("-5")).toBeNull();
    expect(parseStoredRetention("abc")).toBeNull();
  });
});

describe("retentionIsShorter", () => {
  it("accendere da spento elimina di più", () => {
    expect(retentionIsShorter(null, 30)).toBe(true);
  });

  it("accorciare elimina di più", () => {
    expect(retentionIsShorter(30, 10)).toBe(true);
  });

  it("allungare, confermare lo stesso valore o spegnere non eliminano di più", () => {
    expect(retentionIsShorter(10, 30)).toBe(false);
    expect(retentionIsShorter(30, 30)).toBe(false);
    expect(retentionIsShorter(30, null)).toBe(false);
    expect(retentionIsShorter(null, null)).toBe(false);
  });
});

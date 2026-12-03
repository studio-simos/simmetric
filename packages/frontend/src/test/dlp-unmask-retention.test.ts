// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { expect, it } from "vitest";

import {
  retentionIsUnset,
  retentionSubmission,
  retentionWarningFor,
  storedRetentionDays,
} from "@/lib/dlp-unmask-retention";

it("un valore vuoto o non numerico si invia come 365 con esito fallback", () => {
  expect(retentionSubmission("")).toEqual({ value: "365", expected: "fallback" });
  expect(retentionSubmission("   ")).toEqual({ value: "365", expected: "fallback" });
  expect(retentionSubmission("abc")).toEqual({ value: "365", expected: "fallback" });
  expect(retentionSubmission("12px")).toEqual({ value: "365", expected: "fallback" });
  expect(retentionSubmission("Infinity")).toEqual({ value: "365", expected: "fallback" });
});

it("un valore sotto il minimo si invia come digitato e si aspetta il clamp", () => {
  expect(retentionSubmission("30")).toEqual({ value: "30", expected: "clamped" });
  expect(retentionSubmission("0")).toEqual({ value: "0", expected: "clamped" });
  expect(retentionSubmission("-5")).toEqual({ value: "-5", expected: "clamped" });
  expect(retentionSubmission("89")).toEqual({ value: "89", expected: "clamped" });
});

it("un valore al minimo o sopra si invia in forma canonica senza avviso", () => {
  expect(retentionSubmission("90")).toEqual({ value: "90", expected: null });
  expect(retentionSubmission(" 120 ")).toEqual({ value: "120", expected: null });
  expect(retentionSubmission("365")).toEqual({ value: "365", expected: null });
  // L'esponente non è canonico: il parser condiviso col server lo tratta come
  // non numerico, quindi il pannello invia il default (mai un valore che il
  // server interpreterebbe diversamente).
  expect(retentionSubmission("1e3")).toEqual({ value: "365", expected: "fallback" });
  // Sopra il tetto il pannello invia il tetto: il server memorizza lo stesso
  // valore, la rilettura coincide e non scatta un avviso fuorviante.
  expect(retentionSubmission("999999")).toEqual({ value: "3650", expected: null });
});

it("l'avviso scatta solo quando il valore riletto è quello che la regola produce", () => {
  expect(retentionWarningFor("abc", "365")).toBe("fallback");
  expect(retentionWarningFor("", "365")).toBe("fallback");
  expect(retentionWarningFor("abc", "90")).toBeNull();
  expect(retentionWarningFor("30", "90")).toBe("clamped");
  expect(retentionWarningFor("30", "30")).toBeNull();
  expect(retentionWarningFor("120", "120")).toBeNull();
  expect(retentionWarningFor("120", "365")).toBeNull();
});

it("la sentinella vuota e il testo illeggibile valgono «non impostato»", () => {
  expect(retentionIsUnset("")).toBe(true);
  expect(retentionIsUnset("   ")).toBe(true);
  expect(retentionIsUnset("abc")).toBe(true);
  expect(retentionIsUnset("0")).toBe(false);
  expect(retentionIsUnset("90")).toBe(false);
});

it("il valore mostrato è quello che il server applica, mai una finestra che il job non onora", () => {
  expect(storedRetentionDays("")).toBe(365);
  expect(storedRetentionDays("abc")).toBe(365);
  expect(storedRetentionDays("30")).toBe(90);
  expect(storedRetentionDays("0")).toBe(90);
  expect(storedRetentionDays("-5")).toBe(90);
  expect(storedRetentionDays("120")).toBe(120);
  expect(storedRetentionDays("365")).toBe(365);
  expect(storedRetentionDays("999999")).toBe(3650);
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { BUNDLED_OCR_LANGS, formatOcrLangs, parseOcrLangs } from "@/lib/ocr-langs";

describe("BUNDLED_OCR_LANGS", () => {
  it("elenca i set di dati presenti nell'installazione", () => {
    expect([...BUNDLED_OCR_LANGS]).toEqual(["deu", "eng", "fra", "ita", "por", "rus", "spa"]);
  });
});

describe("parseOcrLangs", () => {
  it("divide una stringa composta", () => {
    expect(parseOcrLangs("eng+ita")).toEqual(["eng", "ita"]);
  });

  it("scarta un codice che non ha i dati per funzionare", () => {
    expect(parseOcrLangs("eng+jpn")).toEqual(["eng"]);
  });

  it("una stringa vuota ricade sull'inglese", () => {
    expect(parseOcrLangs("")).toEqual(["eng"]);
    expect(parseOcrLangs("++")).toEqual(["eng"]);
  });

  it("restituisce i codici nell'ordine del pool, non in quello della stringa", () => {
    expect(parseOcrLangs("spa+deu")).toEqual(["deu", "spa"]);
  });
});

describe("formatOcrLangs", () => {
  it("unisce con il più e ricade sull'inglese se non resta niente", () => {
    expect(formatOcrLangs(["eng", "fra"])).toBe("eng+fra");
    expect(formatOcrLangs([])).toBe("eng");
  });
});

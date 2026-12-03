// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 211 (DOCS-01, D-01/D-03): the shared deriveDocumentName seam —
// upload/connector arms ship the EXACT source file name (spaces/accents
// preserved), control characters neutralized once, 255 cap preserving the
// extension, placeholder rejection (createPage D-12 idiom) at the seam.
// sanitizeFileName (fileName.ts) stays the path-safety authority — these
// tests pin that the seam does NOT sanitize.

import { deriveDocumentName, isGenericPlaceholder } from "../utils/naming";

describe("Phase 211 deriveDocumentName — exact-name fidelity (DOCS-01, D-01)", () => {
  it("passes the exact source file name through (spaces preserved, not dash-mangled)", () => {
    expect(deriveDocumentName({ fileName: "Bilancio 2024.pdf" }, "upload")).toBe("Bilancio 2024.pdf");
  });

  it("preserves accents and typographic characters (D-01 rationale: Italian filenames)", () => {
    expect(deriveDocumentName({ fileName: "Rapporto Finale — N.3.pdf" }, "upload")).toBe(
      "Rapporto Finale — N.3.pdf",
    );
    expect(deriveDocumentName({ fileName: "Bilancio àèìòù.pdf" }, "upload")).toBe(
      "Bilancio àèìòù.pdf",
    );
  });

  it("strips control characters (U+0000–U+001F, U+007F) to single spaces — single-line output (T-211-01)", () => {
    expect(deriveDocumentName({ fileName: "Rapporto\nFinale\t2026.pdf" }, "upload")).toBe(
      "Rapporto Finale 2026.pdf",
    );
    // ANSI escape (U+001B) is in the stripped range — each ESC becomes one
    // space, interior ones survive the collapse, leading/trailing are trimmed.
    expect(deriveDocumentName({ fileName: "\u001B[31mRed\u001B[0m.txt" }, "upload")).toBe(
      "[31mRed [0m.txt",
    );
    // U+007F (DEL) is in the stripped range → single space (contract: control
    // chars are REPLACED, not deleted).
    expect(deriveDocumentName({ fileName: "Del\u007Fete.txt" }, "upload")).toBe("Del ete.txt");
  });

  it("collapses repeated spaces produced by control-char replacement", () => {
    expect(deriveDocumentName({ fileName: "Rapporto   \n  Finale.txt" }, "upload")).toBe(
      "Rapporto Finale.txt",
    );
  });

  it("caps at 255 characters preserving the file extension (fileName.ts truncation shape)", () => {
    const longBase = "B".repeat(300);
    const out = deriveDocumentName({ fileName: `${longBase}.pdf` }, "upload");
    expect(out).toHaveLength(255);
    expect(out.endsWith(".pdf")).toBe(true);
    expect(out.startsWith("B".repeat(251))).toBe(true);
  });

  it("flat-caps when no plausible extension is present", () => {
    const out = deriveDocumentName({ fileName: "a".repeat(300) }, "upload");
    expect(out).toHaveLength(255);
    expect(out).toBe("a".repeat(255));
  });

  it("returns 'untitled' for control-chars-only input", () => {
    expect(deriveDocumentName({ fileName: "\n\t\r\u0000" }, "upload")).toBe("untitled");
  });

  it("returns 'untitled' for empty/whitespace-only input", () => {
    expect(deriveDocumentName({ fileName: "" }, "upload")).toBe("untitled");
    expect(deriveDocumentName({ fileName: "   " }, "upload")).toBe("untitled");
    expect(deriveDocumentName({}, "upload")).toBe("untitled");
  });
});

describe("Phase 211 deriveDocumentName — placeholder rejection (D-03)", () => {
  const UUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

  it("rejects a bare UUID → 'untitled' (never a generic identifier)", () => {
    expect(deriveDocumentName({ fileName: UUID }, "upload")).toBe("untitled");
  });

  it("rejects the generated-<uuid> placeholder literal", () => {
    expect(deriveDocumentName({ fileName: `generated-${UUID}` }, "upload")).toBe("untitled");
  });

  it("keeps a UUID-like name when it carries a real extension (anchor semantics)", () => {
    // "…3301.pdf" is no longer a bare UUID — the anchored regex stops matching.
    expect(deriveDocumentName({ fileName: `${UUID}.pdf` }, "upload")).toBe(`${UUID}.pdf`);
  });
});

describe("Phase 211 deriveDocumentName — connector arm (Plan 01 file-derived arms)", () => {
  it("behaves identically to the upload arm (both produce the exact file name)", () => {
    expect(deriveDocumentName({ fileName: "Bilancio 2024.pdf" }, "connector")).toBe(
      "Bilancio 2024.pdf",
    );
    expect(deriveDocumentName({ fileName: "Rapporto\nFinale.pdf" }, "connector")).toBe(
      "Rapporto Finale.pdf",
    );
    expect(deriveDocumentName({ fileName: "   " }, "connector")).toBe("untitled");
    expect(deriveDocumentName({ fileName: "3f2504e0-4f89-11d3-9a0c-0305e82c3301" }, "connector")).toBe(
      "untitled",
    );
  });
});

describe("Phase 211 isGenericPlaceholder — seam-level rejection idiom (createPage D-12)", () => {
  it("empty / whitespace-only → true", () => {
    expect(isGenericPlaceholder("")).toBe(true);
    expect(isGenericPlaceholder("   ")).toBe(true);
  });

  it("bare UUID → true; UUID-like with extension → false", () => {
    expect(isGenericPlaceholder("3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toBe(true);
    expect(isGenericPlaceholder("3f2504e0-4f89-11d3-9a0c-0305e82c3301.pdf")).toBe(false);
  });

  it("generated- prefix → true (case-insensitive)", () => {
    expect(isGenericPlaceholder("generated-abc123")).toBe(true);
    expect(isGenericPlaceholder("GENERATED-abc123")).toBe(true);
  });

  it("a real display name → false", () => {
    expect(isGenericPlaceholder("Bilancio 2024.pdf")).toBe(false);
  });
});
// =========================================================================
// Phase 211 Plan 02 (DOCS-02, D-04) — the content-derived chain: first hit
// wins, every arm placeholder-rejected, 80-char chain caps / 60-char
// terminal, word-boundary cuts, frontmatter skipped, kind+date terminal for
// empty content. The seam stays pure: llmTitle is CALLER-supplied only.
// =========================================================================
describe("Phase 211 Plan 02 deriveDocumentName — content-derived chain (D-04)", () => {
  it("arm 1: extractedTitle wins when provided (and is placeholder-checked)", () => {
    expect(
      deriveDocumentName(
        { extractedTitle: "Bilancio consolidato 2026", content: "# Altro titolo\nTesto." },
        "ocr",
      ),
    ).toBe("Bilancio consolidato 2026");
  });

  it("arm 2: first markdown H1 (frontmatter skipped via --- fence and --- closer)", () => {
    const content = "---\ntitle: yaml-not-a-name\ncreated: 2026-09-26\n---\n# Verbale di Giunta\n\nCorpo.";
    expect(deriveDocumentName({ content }, "ocr")).toBe("Verbale di Giunta");
  });

  it("arm 3: first non-empty sentence — abbreviations (Dr.) do not terminate the sentence", () => {
    const content = "Dr. Rossi ha approvato il bilancio. La delibera è stata trascritta.";
    expect(deriveDocumentName({ content }, "ocr")).toBe("Dr. Rossi ha approvato il bilancio.");
  });

  it("arm 3 falls through when the H1 is a bare UUID (placeholder rejection at every arm)", () => {
    const content = "# 3f2504e0-4f89-11d3-9a0c-0305e82c3301\n\nLa prima frase utile del documento. Segue altro testo.";
    expect(deriveDocumentName({ content }, "ocr")).toBe(
      "La prima frase utile del documento.",
    );
  });

  it("arm 4: llmTitle consumed ONLY when the caller supplies it (never an LLM call inside the seam)", () => {
    const content = "Testo senza terminatori che continua e continua oltre gli ottanta caratteri senza mai fermarsi in modo pulito";
    expect(
      deriveDocumentName({ content, llmTitle: "Sintesi del consiglio" }, "synthesis"),
    ).toBe("Sintesi del consiglio");
    // Sentence arm (3) precedes arm 4 when it produces a usable name.
    expect(deriveDocumentName({ content: "Frase breve.", llmTitle: "Titolo LLM" }, "synthesis")).toBe(
      "Frase breve.",
    );
  });

  it("arm 5: terminal truncation — first 60 chars, word-boundary cut, when no sentence terminator exists", () => {
    const content =
      "Questo documento non contiene alcun punto esclamativo o interrogativo e proseguie per molte parole senza mai concludersi dentro il limite di ottanta caratteri richiesto dal contratto";
    const name = deriveDocumentName({ content }, "url");
    expect(name.length).toBeLessThanOrEqual(60);
    // Word-boundary cut: never mid-word.
    expect(name.endsWith(" ")).toBe(false);
    expect(content.trimStart().startsWith(name.slice(0, 40))).toBe(true);
  });

  it("terminal: content entirely empty → '<kind> <ISO date>' (honest, rare)", () => {
    const name = deriveDocumentName({ content: "" }, "ocr");
    expect(name).toMatch(/^ocr \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(deriveDocumentName({ content: "   \n  " }, "archive-import")).toMatch(
      /^archive-import \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    );
  });

  it("kind+date arm also fires when the content is ONLY frontmatter (no prose)", () => {
    const name = deriveDocumentName({ content: "---\ntitle: x\n---\n" }, "url");
    expect(name).toMatch(/^url \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("all chain arms are single-line (control chars neutralized)", () => {
    const name = deriveDocumentName(
      { extractedTitle: "Titolo\nmultiriga\tcon TAB", content: "Corpo." },
      "ocr",
    );
    expect(name).toBe("Titolo multiriga con TAB");
    expect(name.includes("\n")).toBe(false);
  });

  it("generated-<uuid> H1 falls through to the sentence arm (D-05)", () => {
    const content = "# generated-3f2504e0-4f89-11d3-9a0c-0305e82c3301\n\nContenuto reale del documento. Fine.";
    expect(deriveDocumentName({ content }, "ocr")).toBe("Contenuto reale del documento.");
  });

  it("upload/connector arms are byte-identical to Plan 01 (chain does not leak into file kinds)", () => {
    expect(deriveDocumentName({ fileName: "Bilancio 2024.pdf", content: "x" }, "upload")).toBe(
      "Bilancio 2024.pdf",
    );
    expect(deriveDocumentName({ fileName: "   " }, "connector")).toBe("untitled");
  });
});

// =========================================================================
// quick 261006-s8v — arm 4b: the fileName fallback inside the content
// chain. A file ingest whose content yields NO structured name (no
// extractedTitle/H1/sentence, no llmTitle) still shows the file that
// generated it; it loses ONLY to the structured arms above. The raw 60-char
// truncation and the kind+date terminal fire strictly after it.
// =========================================================================
describe("Phase 211 arm 4b — fileName fallback in the content chain (quick 261006-s8v)", () => {
  it("content WITHOUT H1/sentence terminator → fileName (not the raw 60-char truncation)", () => {
    // Comma-run: no terminator, no H1 — the old chain fell to the 60-char
    // raw truncation; with a fileName present the generating file wins.
    const content = "parola uno, due, tre, quattro, cinque, sei, sette, otto, nove, dieci, undici, dodici";
    expect(
      deriveDocumentName({ fileName: "Tabella ricavi.md", content }, "archive-import"),
    ).toBe("Tabella ricavi.md");
  });

  it("entirely empty content → fileName instead of the kind+date fallback", () => {
    expect(deriveDocumentName({ fileName: "Scan anagrafica.pdf", content: "" }, "ocr")).toBe(
      "Scan anagrafica.pdf",
    );
    expect(deriveDocumentName({ fileName: "vuoto.md", content: "   \n  " }, "archive-import")).toBe(
      "vuoto.md",
    );
  });

  it("loses to EVERY structured arm: extractedTitle > H1 > sentence > llmTitle > fileName", () => {
    const content = "Frase iniziale del documento.\n# Titolo interno";
    expect(deriveDocumentName({ fileName: "file.md", content: "# Titolo interno\nFrase." }, "ocr")).toBe(
      "Titolo interno",
    );
    expect(
      deriveDocumentName({ fileName: "file.md", content: "Frase breve.", llmTitle: "LLM" }, "ocr"),
    ).toBe("Frase breve.");
    expect(
      deriveDocumentName({ fileName: "file.md", extractedTitle: "Esplicito", content }, "ocr"),
    ).toBe("Esplicito");
  });

  it("placeholder fileName falls through — raw truncation / kind+date still yield", () => {
    const UUID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
    const content = "parola uno, due, tre, quattro, cinque, sei, sette, otto, nove, dieci, undici, dodici";
    expect(deriveDocumentName({ fileName: UUID, content }, "ocr")).not.toBe(UUID);
    expect(deriveDocumentName({ fileName: UUID, content }, "ocr").length).toBeLessThanOrEqual(60);
    // Empty content + placeholder fileName → the honest kind+date arm.
    expect(
      deriveDocumentName({ fileName: `generated-${UUID}`, content: "" }, "ocr"),
    ).toMatch(/^ocr \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("the fileName arm caps at 255 preserving the extension (file-arm parity)", () => {
    const longName = `${"n".repeat(300)}.pdf`;
    const out = deriveDocumentName({ fileName: longName, content: "" }, "archive-import");
    expect(out).toHaveLength(255);
    expect(out.endsWith(".pdf")).toBe(true);
  });

  it("file kinds still ignore the chain entirely (Plan 01 byte-identical)", () => {
    expect(deriveDocumentName({ fileName: "Bilancio.pdf", content: "# H1" }, "upload")).toBe(
      "Bilancio.pdf",
    );
  });
});

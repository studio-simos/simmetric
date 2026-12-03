// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  buildImportForm,
  filenameFromContentDisposition,
  normalizeChatImportPreview,
  normalizeChatImportResult,
} from "@/lib/chat-transfer";

describe("filenameFromContentDisposition", () => {
  it("legge il filename tra virgolette", () => {
    expect(
      filenameFromContentDisposition('attachment; filename="Ops_2026-11-16.json"', "fallback.json"),
    ).toBe("Ops_2026-11-16.json");
  });

  it("legge il filename senza virgolette", () => {
    expect(filenameFromContentDisposition("attachment; filename=Ops.json", "fallback.json")).toBe(
      "Ops.json",
    );
  });

  it("decodifica la forma RFC 5987", () => {
    expect(
      filenameFromContentDisposition(
        "attachment; filename*=UTF-8''Ops%20%C3%A8.json",
        "fallback.json",
      ),
    ).toBe("Ops è.json");
  });

  it("senza header usa il fallback", () => {
    expect(filenameFromContentDisposition(null, "fallback.json")).toBe("fallback.json");
  });

  it("un header senza filename usa il fallback", () => {
    expect(filenameFromContentDisposition("attachment", "fallback.json")).toBe("fallback.json");
  });

  it("scarta ogni componente di percorso", () => {
    expect(
      filenameFromContentDisposition('attachment; filename="../../etc/passwd"', "fallback.json"),
    ).toBe("passwd");
    expect(
      filenameFromContentDisposition('attachment; filename="C:\\temp\\x.json"', "fallback.json"),
    ).toBe("x.json");
  });

  it("rimuove i caratteri di controllo e le virgolette", () => {
    expect(
      filenameFromContentDisposition('attachment; filename=ab\u0001c"d.json', "fallback.json"),
    ).toBe("abcd.json");
  });

  it("un nome vuoto usa il fallback", () => {
    expect(filenameFromContentDisposition('attachment; filename=""', "fallback.json")).toBe(
      "fallback.json",
    );
  });
});

describe("normalizeChatImportPreview", () => {
  it("legge formato, conteggi e avvisi", () => {
    const preview = normalizeChatImportPreview({
      format: "chatgpt",
      chats: [
        { title: "a", messageCount: 2 },
        { title: "b", messageCount: 3 },
      ],
      warnings: [
        { type: "attachments_skipped", count: 4 },
        { type: "invalid_structure", count: 1 },
      ],
    });

    expect(preview).toEqual({
      format: "chatgpt",
      chats: 2,
      messages: 5,
      warnings: [
        { type: "attachments_skipped", count: 4 },
        { type: "invalid_structure", count: 1 },
      ],
    });
  });

  it("conta zero messaggi quando i conteggi mancano o non sono interi", () => {
    const preview = normalizeChatImportPreview({
      format: "generic",
      chats: [{ title: "a" }, { messageCount: -1 }, { messageCount: 1.5 }, { messageCount: "3" }],
      warnings: [{ type: "attachments_skipped", count: -2 }, { type: "x" }],
    });

    expect(preview).toEqual({
      format: "generic",
      chats: 4,
      messages: 0,
      warnings: [],
    });
  });

  it("una risposta illeggibile è null, mai zeri", () => {
    expect(normalizeChatImportPreview(null)).toBeNull();
    expect(normalizeChatImportPreview([])).toBeNull();
    expect(normalizeChatImportPreview({})).toBeNull();
    expect(normalizeChatImportPreview({ format: "", chats: [] })).toBeNull();
    expect(normalizeChatImportPreview({ format: "chatgpt" })).toBeNull();
  });
});

describe("normalizeChatImportResult", () => {
  it("legge imported e skipped", () => {
    expect(normalizeChatImportResult({ imported: 3, skipped: 1 })).toEqual({
      imported: 3,
      skipped: 1,
    });
  });

  it("rifiuta contatori negativi, non interi o assenti", () => {
    expect(normalizeChatImportResult({ imported: -1, skipped: 0 })).toBeNull();
    expect(normalizeChatImportResult({ imported: 1.5, skipped: 0 })).toBeNull();
    expect(normalizeChatImportResult({ imported: "1", skipped: 0 })).toBeNull();
    expect(normalizeChatImportResult({ imported: 1 })).toBeNull();
    expect(normalizeChatImportResult(null)).toBeNull();
  });
});

describe("buildImportForm", () => {
  it("porta sempre il file e il formato solo quando richiesto", () => {
    const file = new File(["{}"], "chats.json", { type: "application/json" });

    const previewForm = buildImportForm(file);
    expect(previewForm.get("file")).toBe(file);
    expect(previewForm.get("format")).toBeNull();

    const confirmForm = buildImportForm(file, "chatgpt");
    expect(confirmForm.get("file")).toBe(file);
    expect(confirmForm.get("format")).toBe("chatgpt");
  });
});

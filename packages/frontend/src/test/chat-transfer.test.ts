// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildImportForm,
  downloadChatFile,
  exportFilenameFor,
  filenameFromContentDisposition,
  importWarningKey,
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

describe("exportFilenameFor", () => {
  it("sostituisce i caratteri non ammessi con underscore", () => {
    expect(exportFilenameFor("Ops 2026/11")).toBe("Ops_2026_11.json");
  });

  it("tronca la base a 50 caratteri", () => {
    expect(exportFilenameFor("a".repeat(60))).toBe(`${"a".repeat(50)}.json`);
  });

  it("usa chat.json quando il titolo è vuoto", () => {
    expect(exportFilenameFor("")).toBe("chat.json");
  });

  it("un titolo di sola punteggiatura diventa underscore", () => {
    expect(exportFilenameFor("!!!")).toBe("___.json");
  });

  it("non emette separatori di percorso, caratteri di controllo né virgolette", () => {
    const name = exportFilenameFor('a\\b/c:d"e\nf');

    expect(name).toBe("a_b_c_d_e_f.json");
    expect(name).not.toMatch(/[\\/"\u0000-\u001f\u007f]/);
  });
});

describe("downloadChatFile", () => {
  const createObjectURL = vi.fn(() => "blob:mock");
  const revokeObjectURL = vi.fn();
  const downloadedNames: string[] = [];

  beforeEach(() => {
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    downloadedNames.length = 0;
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadedNames.push(this.download);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const CHAT = { id: "c1", workspaceId: "w1", name: "My chat" };

  function mockDownload(filename: string | null, blob = new Blob(["{}"])) {
    return vi.fn(async (_path: string) => ({ blob, filename }));
  }

  it("chiama il downloader con il percorso di export della chat", async () => {
    const download = mockDownload(null);

    await downloadChatFile(download, CHAT);

    expect(download).toHaveBeenCalledWith("/workspaces/w1/chats/c1/export");
  });

  it("preferisce il filename del Content-Disposition e avvia il download", async () => {
    const blob = new Blob(["{}"], { type: "application/json" });
    const download = mockDownload('attachment; filename="export.json"', blob);

    await downloadChatFile(download, CHAT);

    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(downloadedNames).toEqual(["export.json"]);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
  });

  it("senza Content-Disposition usa il titolo sanificato", async () => {
    const download = mockDownload(null);

    await downloadChatFile(download, CHAT);

    expect(downloadedNames).toEqual(["My_chat.json"]);
  });

  it("propaga un download rifiutato senza scaricare nulla", async () => {
    const download = vi.fn(async (): Promise<{ blob: Blob; filename: string | null }> => {
      throw new Error("network");
    });

    await expect(downloadChatFile(download, CHAT)).rejects.toThrow("network");
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(downloadedNames).toEqual([]);
  });
});

describe("importWarningKey", () => {
  it("mappa ogni tipo noto alla propria chiave", () => {
    expect(importWarningKey("attachments_skipped")).toBe(
      "knowledge.workspaces.chatData.importWarningAttachments",
    );
    expect(importWarningKey("messages_skipped")).toBe(
      "knowledge.workspaces.chatData.importWarningMessagesSkipped",
    );
    expect(importWarningKey("chats_skipped")).toBe(
      "knowledge.workspaces.chatData.importWarningChatsSkipped",
    );
    expect(importWarningKey("dlp_redacted")).toBe(
      "knowledge.workspaces.chatData.importWarningDlp",
    );
    expect(importWarningKey("invalid_structure")).toBe(
      "knowledge.workspaces.chatData.importInvalidWarning",
    );
  });

  it("un tipo sconosciuto ricade sul warning generico", () => {
    expect(importWarningKey("some_future_warning")).toBe(
      "knowledge.workspaces.chatData.importWarningOther",
    );
    expect(importWarningKey("")).toBe("knowledge.workspaces.chatData.importWarningOther");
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

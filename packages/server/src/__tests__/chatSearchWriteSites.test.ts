// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Source-pin coverage for chat search write sites (Phase 276, SEARCH-01, D-02).
 *
 * Pins that every content write in the chat routes (the four chatMessage.create
 * sites in routes/chat.ts and the content-changing PUT update in routes/chatCrud.ts)
 * invokes the single indexChatMessageVector helper, while metadata-only updates
 * (postProcessingService, privacyLedgerService) never touch the vector.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(__dirname, "..");

function read(relativePath: string): string {
  return readFileSync(resolve(SRC, relativePath), "utf8");
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("chat search write sites (source pin)", () => {
  it("routes/chat.ts wires the helper after all four logical chatMessage.create flows", () => {
    const source = read("routes/chat.ts");
    // Phase 291 (DLP-01, D-05): the four logical persist sites gained vault
    // degradation fallback arms (8 create calls total), while each flow still
    // funnels through one indexChatMessageVector call (4).
    expect(countOccurrences(source, "prisma.chatMessage.create(")).toBe(8);
    expect(countOccurrences(source, "indexChatMessageVector(")).toBe(4);
  });

  it("routes/chatCrud.ts reindexes after the content-changing message update", () => {
    const source = read("routes/chatCrud.ts");
    expect(source).toContain("indexChatMessageVector(updated.id)");
    // Phase 281 (D-05/D-12): the edit update runs inside the vault-replacement
    // transaction, then the reindex follows the transaction.
    const txStart = source.indexOf("prisma.$transaction(");
    const updateStart = source.indexOf("tx.chatMessage.update(");
    const indexStart = source.indexOf("indexChatMessageVector(updated.id)");
    expect(txStart).toBeGreaterThan(-1);
    expect(updateStart).toBeGreaterThan(txStart);
    expect(indexStart).toBeGreaterThan(updateStart);
  });

  it("connectorChatService.ts indexes both created rows (user + assistant)", () => {
    const source = read("services/connectors/connectorChatService.ts");
    expect(countOccurrences(source, "prisma.chatMessage.create(")).toBe(2);
    expect(countOccurrences(source, "indexChatMessageVector(")).toBe(2);
    expect(source).toMatch(
      /import\s*\{[^}]*\bindexChatMessageVector\b[^}]*\}\s*from\s*["']\.\.\/chatSearchService["']/,
    );
  });

  it("chatImportService.ts imports the helper and indexes after $transaction", () => {
    const source = read("services/chatImportService.ts");
    expect(source).toMatch(
      /import\s*\{[^}]*\bindexChatMessageVector\b[^}]*\}\s*from\s*["']\.\/chatSearchService["']/,
    );
    const txIndex = source.indexOf("prisma.$transaction(");
    const indexCallIndex = source.indexOf("indexChatMessageVector(");
    expect(txIndex).toBeGreaterThan(-1);
    expect(indexCallIndex).toBeGreaterThan(txIndex);
    expect(source).toContain("for (const messageId of importedMessageIds)");
  });

  it("metadata-only updates do not touch the search vector", () => {
    expect(read("services/postProcessingService.ts")).not.toContain("indexChatMessageVector");
    expect(read("services/privacyLedgerService.ts")).not.toContain("indexChatMessageVector");
  });

  it("chatSearchService.ts imports the shared constant and has no to_tsvector literal", () => {
    const source = read("services/chatSearchService.ts");
    expect(source).toMatch(
      /import\s*\{[^}]*\bMULTI_CONFIG_TSVECTOR\b[^}]*\}\s*from\s*["']\.\/ftsService["']/,
    );
    expect(source).not.toContain("to_tsvector(");
  });
});

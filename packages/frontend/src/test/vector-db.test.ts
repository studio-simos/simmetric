// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  VECTOR_DB_PROVIDERS,
  isVectorDbProvider,
  validateVectorDbUrl,
  vectorDbSpec,
} from "@/lib/vector-db";

describe("VECTOR_DB_PROVIDERS", () => {
  it("sono i cinque che il server sa risolvere", () => {
    expect([...VECTOR_DB_PROVIDERS]).toEqual(["lancedb", "qdrant", "pgvector", "chroma", "milvus"]);
  });
});

describe("vectorDbSpec", () => {
  it("il database incluso non vuole indirizzo né chiave", () => {
    expect(vectorDbSpec("lancedb")).toEqual({
      needsUrl: false,
      needsApiKey: false,
      defaultUrl: "",
      supportsTest: false,
      usesServerDatabaseUrl: false,
    });
  });

  it("i servizi esterni vogliono entrambi e suggeriscono un indirizzo", () => {
    for (const provider of ["qdrant", "chroma", "milvus"] as const) {
      const spec = vectorDbSpec(provider);
      expect(spec.needsUrl).toBe(true);
      expect(spec.needsApiKey).toBe(true);
      expect(spec.defaultUrl).not.toBe("");
    }
  });

  it("pgvector non prende indirizzo né chiave da qui: il server usa DATABASE_URL", () => {
    expect(vectorDbSpec("pgvector")).toMatchObject({
      needsUrl: false,
      needsApiKey: false,
      usesServerDatabaseUrl: true,
    });
  });

  it("solo Milvus ha una prova di connessione", () => {
    expect(vectorDbSpec("milvus").supportsTest).toBe(true);
    expect(vectorDbSpec("qdrant").supportsTest).toBe(false);
    expect(vectorDbSpec("lancedb").supportsTest).toBe(false);
  });
});

describe("isVectorDbProvider", () => {
  it("riconosce i valori ammessi e rifiuta gli altri", () => {
    expect(isVectorDbProvider("qdrant")).toBe(true);
    expect(isVectorDbProvider("pinecone")).toBe(false);
    expect(isVectorDbProvider("")).toBe(false);
  });
});

describe("validateVectorDbUrl", () => {
  it("un servizio esterno senza indirizzo non può funzionare", () => {
    expect(validateVectorDbUrl("qdrant", "")).toBe(false);
    expect(validateVectorDbUrl("qdrant", "http://qdrant:6333")).toBe(true);
  });

  it("pgvector non ha un indirizzo da validare: lo decide il server", () => {
    expect(validateVectorDbUrl("pgvector", "")).toBe(true);
  });

  it("uno schema senza host non è un indirizzo", () => {
    expect(validateVectorDbUrl("qdrant", "http://")).toBe(false);
  });

  it("il database incluso non ha un indirizzo da validare", () => {
    expect(validateVectorDbUrl("lancedb", "")).toBe(true);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export const VECTOR_DB_PROVIDERS = ["lancedb", "qdrant", "pgvector", "chroma", "milvus"] as const;
export type VectorDbProvider = (typeof VECTOR_DB_PROVIDERS)[number];

export interface VectorDbSpec {
  /** A service the install has to reach has an address; the bundled one does not. */
  needsUrl: boolean;
  needsApiKey: boolean;
  /** Prefilled when a provider is chosen — visible in the field, not hidden. */
  defaultUrl: string;
  /** The server only knows how to probe Milvus; anything else is a refused 400. */
  supportsTest: boolean;
  /**
   * `pgvector` reads the connection string from the server's own
   * `DATABASE_URL` and ignores `VECTOR_DB_URL`/`VECTOR_DB_API_KEY` entirely:
   * offering those fields would let an operator believe they configured a
   * dedicated database while ingestion kept writing to the app's own one.
   */
  usesServerDatabaseUrl: boolean;
}

export function isVectorDbProvider(value: string): value is VectorDbProvider {
  return (VECTOR_DB_PROVIDERS as readonly string[]).includes(value);
}

export function vectorDbSpec(provider: VectorDbProvider): VectorDbSpec {
  switch (provider) {
    case "lancedb":
      return {
        needsUrl: false,
        needsApiKey: false,
        defaultUrl: "",
        supportsTest: false,
        usesServerDatabaseUrl: false,
      };
    case "pgvector":
      return {
        needsUrl: false,
        needsApiKey: false,
        defaultUrl: "",
        supportsTest: false,
        usesServerDatabaseUrl: true,
      };
    case "chroma":
      return {
        needsUrl: true,
        needsApiKey: true,
        defaultUrl: "http://chroma:8000",
        supportsTest: false,
        usesServerDatabaseUrl: false,
      };
    case "milvus":
      // gRPC endpoint: 9091 is health/metrics only.
      return {
        needsUrl: true,
        needsApiKey: true,
        defaultUrl: "http://milvus:19530",
        supportsTest: true,
        usesServerDatabaseUrl: false,
      };
    case "qdrant":
      return {
        needsUrl: true,
        needsApiKey: true,
        defaultUrl: "http://qdrant:6333",
        supportsTest: false,
        usesServerDatabaseUrl: false,
      };
  }
}

/**
 * A service provider without an address cannot be reached; `pgvector` needs a
 * database connection string specifically, not an http endpoint.
 */
export function validateVectorDbUrl(provider: VectorDbProvider, url: string): boolean {
  const spec = vectorDbSpec(provider);
  if (!spec.needsUrl) return true;
  const value = url.trim();
  if (value === "") return false;
  // A scheme with no host (`http://`) parses as a URL but reaches nothing.
  try {
    const parsed = new URL(value);
    if (parsed.hostname === "") return false;
    return spec.usesServerDatabaseUrl
      ? true
      : parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

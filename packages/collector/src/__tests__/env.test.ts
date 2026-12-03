// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * env schema pins (Phase 223) — the collector's env surface mirrors the
 * shared single-source: VECTOR_DB_PROVIDERS widened additively with
 * "milvus" (Rule 3 — default "lancedb" invariant) and the MILVUS_URL
 * optional key accepted.
 */
import { vectorDbProviderSchema, milvusUrlSchema } from "@simmetric-chat/shared";
import { envSchema } from "../config/env";

describe("collector env — Phase 223 widening", () => {
  it("vectorDbProviderSchema accepts milvus (additive append; default lancedb invariant)", () => {
    expect(vectorDbProviderSchema.safeParse("milvus").success).toBe(true);
    expect(vectorDbProviderSchema.parse(undefined)).toBe("lancedb");
    expect(vectorDbProviderSchema.safeParse("weaviate").success).toBe(false); // others stay out
  });

  it("MILVUS_URL is optional (absent → undefined; present → passed through)", () => {
    expect(milvusUrlSchema.parse(undefined)).toBeUndefined();
    expect(milvusUrlSchema.safeParse("http://milvus:19530").success).toBe(true);
    expect(milvusUrlSchema.safeParse(42).success).toBe(false);
  });

  it("the env schema declares the MILVUS_URL key (optional — absent env → undefined value)", () => {
    // Zod omits absent optional keys from the PARSED object; the contract is
    // the SCHEMA shape (the type surface), not runtime key presence.
    expect(envSchema.shape.MILVUS_URL).toBe(milvusUrlSchema);
  });
});

/**
 * Phase 252 (SEC-06 / S-251-09) — the collector rejects the scaffolding
 * COLLECTOR_SECRET in production. The refine reads NODE_ENV /
 * ALLOW_PLACEHOLDER_SECRETS live, so each case saves and restores them.
 */
describe("collector env — placeholder secrets (SEC-06 / S-251-09)", () => {
  const COMPOSE_PLACEHOLDER = "change-me-in-production";
  const REAL_SECRET = "a-real-collector-secret-0d7e";

  function withEnv<T>(
    overrides: Record<string, string | undefined>,
    fn: () => T,
  ): T {
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(overrides)) {
      saved.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return fn();
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  function parse() {
    return envSchema.safeParse(process.env);
  }

  it("rejects the compose placeholder in production, naming the key and never the value", () => {
    withEnv(
      {
        NODE_ENV: "production",
        COLLECTOR_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: undefined,
      },
      () => {
        const result = parse();
        expect(result.success).toBe(false);
        if (!result.success) {
          const text = JSON.stringify(result.error.issues);
          expect(text).toContain("COLLECTOR_SECRET");
          expect(text).not.toContain(COMPOSE_PLACEHOLDER);
        }
      },
    );
  });

  it("the override is inert in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        COLLECTOR_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: "1",
      },
      () => {
        expect(parse().success).toBe(false);
      },
    );
  });

  it("the explicit override accepts the placeholder outside production", () => {
    withEnv(
      {
        NODE_ENV: "test",
        COLLECTOR_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: "1",
      },
      () => {
        expect(parse().success).toBe(true);
      },
    );
  });

  it("a real secret is accepted in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        COLLECTOR_SECRET: REAL_SECRET,
        ALLOW_PLACEHOLDER_SECRETS: undefined,
      },
      () => {
        expect(parse().success).toBe(true);
      },
    );
  });

  it("the override is fail-closed when NODE_ENV is unset", () => {
    withEnv(
      {
        NODE_ENV: undefined,
        COLLECTOR_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: "1",
      },
      () => {
        expect(parse().success).toBe(false);
      },
    );
  });
});
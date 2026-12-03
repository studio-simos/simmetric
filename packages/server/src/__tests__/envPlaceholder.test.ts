// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-09) — scaffolding secrets are rejected at boot.
 *
 * The refine reads NODE_ENV / ALLOW_PLACEHOLDER_SECRETS live from the process
 * environment, so every case saves and restores the keys it touches (the suite
 * stays order-independent). Nothing here logs or asserts a real secret value.
 */
import { envSchema } from "../config/env";

const COMPOSE_PLACEHOLDER = "change-me-in-production";
const EXAMPLE_PLACEHOLDER = "<sostituire-con-valore-generato>";
const REAL_SECRET = "a-real-secret-6f1d0c2b4e8a";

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

function issuesText(result: ReturnType<typeof envSchema.safeParse>): string {
  return result.success ? "" : JSON.stringify(result.error.issues);
}

describe("server env — placeholder secrets (SEC-06 / S-251-09)", () => {
  it("rejects the compose placeholder in production, naming the key and never the value", () => {
    withEnv(
      {
        NODE_ENV: "production",
        JWT_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: undefined,
      },
      () => {
        const result = envSchema.safeParse(process.env);
        expect(result.success).toBe(false);
        const text = issuesText(result);
        expect(text).toContain("JWT_SECRET");
        expect(text).not.toContain(COMPOSE_PLACEHOLDER);
      },
    );
  });

  it("rejects the .env.example placeholder in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        JWT_SECRET: EXAMPLE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: undefined,
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(false);
      },
    );
  });

  it("the override is inert in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        JWT_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: "1",
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(false);
      },
    );
  });

  it("the explicit override accepts the placeholder outside production", () => {
    withEnv(
      {
        NODE_ENV: "test",
        JWT_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: "1",
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(true);
      },
    );
  });

  it("a real secret is accepted in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        JWT_SECRET: REAL_SECRET,
        ALLOW_PLACEHOLDER_SECRETS: undefined,
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(true);
      },
    );
  });

  it("the override is fail-closed when NODE_ENV is unset", () => {
    withEnv(
      {
        NODE_ENV: undefined,
        JWT_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: "1",
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(false);
      },
    );
  });

  it("guards the server's COLLECTOR_SECRET with the same rule", () => {
    withEnv(
      {
        NODE_ENV: "production",
        JWT_SECRET: REAL_SECRET,
        COLLECTOR_SECRET: COMPOSE_PLACEHOLDER,
        ALLOW_PLACEHOLDER_SECRETS: undefined,
      },
      () => {
        const result = envSchema.safeParse(process.env);
        expect(result.success).toBe(false);
        expect(issuesText(result)).toContain("COLLECTOR_SECRET");
      },
    );
  });
});

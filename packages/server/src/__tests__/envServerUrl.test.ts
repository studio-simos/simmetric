// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 267 (DEBT-04, D-02) — SERVER_URL is one public apex truth.
 *
 * The schema defaults to http://localhost:3000, strips trailing slashes (callers
 * concatenate paths), and rejects a production `www.` host. A production `www`
 * origin would send OAuth redirects, password-reset links, Telegram webhooks
 * and the embed's public origin to the Resend email link-tracking host instead
 * of the reachable apex. The refine reads NODE_ENV live, so every case saves
 * and restores the keys it touches (the suite stays order-independent).
 *
 * No https requirement is asserted: the all-in-one image is a supported
 * production deployment and ships http://localhost:3000.
 */
import { envSchema } from "../config/env";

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

describe("server env — SERVER_URL apex posture (DEBT-04 / D-02)", () => {
  it("rejects a production www host, naming SERVER_URL", () => {
    withEnv(
      {
        NODE_ENV: "production",
        SERVER_URL: "https://www.simmetric.chat",
      },
      () => {
        const result = envSchema.safeParse(process.env);
        expect(result.success).toBe(false);
        expect(issuesText(result)).toContain("SERVER_URL");
      },
    );
  });

  it("normalizes trailing slashes away", () => {
    withEnv({ SERVER_URL: "https://simmetric.chat///" }, () => {
      const result = envSchema.safeParse(process.env);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.SERVER_URL).toBe("https://simmetric.chat");
      }
    });
  });

  it("accepts the all-in-one http://localhost:3000 in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        SERVER_URL: "http://localhost:3000",
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(true);
      },
    );
  });

  it("accepts a non-www apex in production", () => {
    withEnv(
      {
        NODE_ENV: "production",
        SERVER_URL: "https://simmetric.chat",
      },
      () => {
        const result = envSchema.safeParse(process.env);
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data.SERVER_URL).toBe("https://simmetric.chat");
        }
      },
    );
  });

  it("keeps the www rejection scoped to production", () => {
    withEnv(
      {
        NODE_ENV: "test",
        SERVER_URL: "https://www.simmetric.chat",
      },
      () => {
        expect(envSchema.safeParse(process.env).success).toBe(true);
      },
    );
  });
});

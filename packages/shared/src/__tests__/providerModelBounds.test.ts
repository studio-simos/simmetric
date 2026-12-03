// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The per-model output cap is written by an admin and then forwarded to the
 * provider on every chat request, so the schema must refuse an absurd value
 * instead of storing it (security review, 2026-11-16).
 */
import {
  updateProviderModelSchema,
  PROVIDER_MODEL_MAX_TOKENS_LIMIT,
} from "../schemas/provider.schema";

describe("updateProviderModelSchema — maxTokens bound", () => {
  it("accepts the limit itself", () => {
    const result = updateProviderModelSchema.safeParse({
      maxTokens: PROVIDER_MODEL_MAX_TOKENS_LIMIT,
    });
    expect(result.success).toBe(true);
  });

  it("rejects one token above the limit", () => {
    const result = updateProviderModelSchema.safeParse({
      maxTokens: PROVIDER_MODEL_MAX_TOKENS_LIMIT + 1,
    });
    expect(result.success).toBe(false);
  });

  it("still rejects zero and non-integers", () => {
    expect(updateProviderModelSchema.safeParse({ maxTokens: 0 }).success).toBe(false);
    expect(updateProviderModelSchema.safeParse({ maxTokens: 1.5 }).success).toBe(false);
  });

  it("keeps the field optional", () => {
    expect(updateProviderModelSchema.safeParse({}).success).toBe(true);
  });
});

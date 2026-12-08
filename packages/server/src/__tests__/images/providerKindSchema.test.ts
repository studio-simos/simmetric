// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-01, D-03/D-04) — provider kind and image-engine contract.
 *
 * Pins the cross-field rules the admin API relies on: an image provider needs
 * one of the three closed engines, is exempt from the generic-endpointType
 * rule (it has no chat protocol), a generic TEXT provider still needs one, and
 * the model pricing contract carries an optional nonnegative pricePerImage.
 */

import {
  createProviderSchema,
  updateProviderSchema,
  updateModelPricingSchema,
} from "@simmetric-chat/shared";

const imageBase = {
  name: "Local A1111",
  type: "generic" as const,
  baseUrl: "http://127.0.0.1:7860",
  kind: "image" as const,
};

describe("createProviderSchema — kind + imageEngine (D-03/D-04)", () => {
  it("accepts an image provider for each of the three engines", () => {
    for (const imageEngine of ["openai", "gemini", "a1111"]) {
      const result = createProviderSchema.safeParse({ ...imageBase, imageEngine });
      expect(result.success).toBe(true);
    }
  });

  it("rejects an image provider with no image engine on the imageEngine field", () => {
    const result = createProviderSchema.safeParse(imageBase);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) =>
            issue.path.join(".") === "imageEngine" &&
            issue.message === "Image engine is required for an image provider",
        ),
      ).toBe(true);
    }
  });

  it("accepts a generic image provider with no endpointType", () => {
    expect(
      createProviderSchema.safeParse({ ...imageBase, imageEngine: "a1111" }).success,
    ).toBe(true);
  });

  it("still rejects a generic text provider with no endpointType", () => {
    const result = createProviderSchema.safeParse({
      name: "Custom endpoint",
      type: "generic",
      baseUrl: "https://api.openai.com/v1",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "endpointType")).toBe(
        true,
      );
    }
  });

  it("defaults an omitted kind to text", () => {
    const result = createProviderSchema.safeParse({
      name: "Local Ollama",
      type: "ollama",
      baseUrl: "http://localhost:11434",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.kind).toBe("text");
    }
  });

  it("rejects a kind outside the two-value vocabulary", () => {
    expect(
      createProviderSchema.safeParse({
        ...imageBase,
        kind: "video",
        imageEngine: "a1111",
      }).success,
    ).toBe(false);
  });

  it("rejects an image engine outside the closed three-value vocabulary", () => {
    expect(
      createProviderSchema.safeParse({ ...imageBase, imageEngine: "stable-diffusion" }).success,
    ).toBe(false);
  });
});

describe("updateProviderSchema — kind + imageEngine", () => {
  it("accepts an optional kind and a nullable imageEngine", () => {
    expect(updateProviderSchema.safeParse({ kind: "image" }).success).toBe(true);
    expect(updateProviderSchema.safeParse({ kind: "text" }).success).toBe(true);
    expect(updateProviderSchema.safeParse({ imageEngine: null }).success).toBe(true);
    expect(updateProviderSchema.safeParse({ imageEngine: "a1111" }).success).toBe(true);
  });

  it("rejects an unknown image engine", () => {
    expect(updateProviderSchema.safeParse({ imageEngine: "comfyui" }).success).toBe(false);
  });
});

describe("updateModelPricingSchema — pricePerImage (D-03)", () => {
  it("accepts an optional nonnegative price", () => {
    expect(updateModelPricingSchema.safeParse({}).success).toBe(true);
    expect(updateModelPricingSchema.safeParse({ pricePerImage: 0 }).success).toBe(true);
    expect(updateModelPricingSchema.safeParse({ pricePerImage: 0.015 }).success).toBe(true);
  });

  it("rejects a negative or non-finite price", () => {
    expect(updateModelPricingSchema.safeParse({ pricePerImage: -0.01 }).success).toBe(false);
    expect(updateModelPricingSchema.safeParse({ pricePerImage: Infinity }).success).toBe(false);
  });
});

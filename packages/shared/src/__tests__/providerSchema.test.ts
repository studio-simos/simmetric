// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Provider endpoint contract: the scheme allowlist.
//
// `baseUrl` is handed straight to an outbound HTTP client, and
// `z.string().url()` on its own accepts any scheme. The HOST stays
// operator-trusted by design (air-gapped LAN model servers), but the scheme
// must be http(s) — `ftp:`, `file:` and `javascript:` are never a provider.

import {
  createProviderSchema,
  updateProviderSchema,
  probeProviderSchema,
  chatCostResponseSchema,
} from "../schemas/provider.schema";

const genericBase = {
  name: "Custom endpoint",
  type: "generic",
  baseUrl: "https://api.openai.com/v1",
} as const;

const base = {
  name: "Local Ollama",
  type: "ollama" as const,
};

describe("createProviderSchema.baseUrl", () => {
  it("accepts http and https endpoints", () => {
    for (const baseUrl of [
      "http://localhost:11434",
      "http://llmster:1234/v1",
      "https://api.openai.com/v1",
    ]) {
      expect(createProviderSchema.safeParse({ ...base, baseUrl }).success).toBe(true);
    }
  });

  it("rejects non-HTTP schemes", () => {
    for (const baseUrl of [
      "ftp://internal.example/pub",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/plain,hello",
    ]) {
      const result = createProviderSchema.safeParse({ ...base, baseUrl });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.some((i) => i.message === "Base URL must use http or https")).toBe(
          true,
        );
      }
    }
  });

  it("keeps the required and well-formed checks ahead of the scheme check", () => {
    expect(createProviderSchema.safeParse({ ...base }).success).toBe(false);
    const empty = createProviderSchema.safeParse({ ...base, baseUrl: "" });
    expect(empty.success).toBe(false);
  });
});

describe("createProviderSchema (generic + endpointType)", () => {
  it("requires endpointType for a generic provider", () => {
    const result = createProviderSchema.safeParse(genericBase);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "endpointType")).toBe(
        true,
      );
    }
  });

  it("accepts a generic provider with a valid endpointType", () => {
    const result = createProviderSchema.safeParse({ ...genericBase, endpointType: "openai" });
    expect(result.success).toBe(true);
  });

  it("rejects an endpointType outside the three-value vocabulary", () => {
    const result = createProviderSchema.safeParse({ ...genericBase, endpointType: "azure" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join(".") === "endpointType")).toBe(
        true,
      );
    }
  });

  it("still rejects non-HTTP schemes on an otherwise valid generic provider", () => {
    const result = createProviderSchema.safeParse({
      ...genericBase,
      endpointType: "openai",
      baseUrl: "ftp://internal.example/pub",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.message === "Base URL must use http or https"),
      ).toBe(true);
    }
  });
});

describe("updateProviderSchema.baseUrl", () => {
  it("accepts http and https, and stays optional", () => {
    expect(updateProviderSchema.safeParse({}).success).toBe(true);
    expect(updateProviderSchema.safeParse({ baseUrl: "http://ollama:11434" }).success).toBe(true);
    expect(updateProviderSchema.safeParse({ baseUrl: "https://api.example.com" }).success).toBe(true);
  });

  it("rejects non-HTTP schemes on update too", () => {
    expect(updateProviderSchema.safeParse({ baseUrl: "ftp://example.com" }).success).toBe(false);
    expect(updateProviderSchema.safeParse({ baseUrl: "file:///tmp/x" }).success).toBe(false);
  });
});

describe("probeProviderSchema (Phase 258 — PROV-07, D-06)", () => {
  const valid = {
    endpointType: "openai" as const,
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-live-secret",
  };

  it("accepts a well-formed dry-run body", () => {
    expect(probeProviderSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects an endpointType outside the three-value vocabulary", () => {
    expect(probeProviderSchema.safeParse({ ...valid, endpointType: "azure" }).success).toBe(false);
  });

  it("rejects non-HTTP schemes", () => {
    for (const baseUrl of ["ftp://internal.example/pub", "file:///etc/passwd"]) {
      const result = probeProviderSchema.safeParse({ ...valid, baseUrl });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some((issue) => issue.message === "Base URL must use http or https"),
        ).toBe(true);
      }
    }
  });

  it("requires a non-empty API key", () => {
    expect(probeProviderSchema.safeParse({ ...valid, apiKey: "" }).success).toBe(false);
    const missing = probeProviderSchema.safeParse({ endpointType: "openai", baseUrl: valid.baseUrl });
    expect(missing.success).toBe(false);
  });
});

describe("chatCostResponseSchema.billedByCurrency (Phase 269 — D-04)", () => {
  const valid = {
    costs: [
      { promptCost: 0.1, completionCost: 0.2, totalCost: 0.3, currency: "USD" },
    ],
    totalByCurrency: { USD: 0.3 },
    billedByCurrency: { USD: 0.4 },
    breakdown: [
      {
        messageId: "msg-1",
        promptCost: 0.1,
        completionCost: 0.2,
        totalCost: 0.3,
        currency: "USD",
      },
    ],
  };

  it("accepts a payload carrying totalByCurrency and billedByCurrency", () => {
    const result = chatCostResponseSchema.safeParse(valid);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.billedByCurrency).toEqual({ USD: 0.4 });
    }
  });

  it("rejects a payload missing billedByCurrency", () => {
    const { billedByCurrency: _billedByCurrency, ...withoutBilled } = valid;
    const result = chatCostResponseSchema.safeParse(withoutBilled);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some((issue) => issue.path.join(".") === "billedByCurrency"),
      ).toBe(true);
    }
  });
});

describe("updateProviderSchema (Phase 258 — D-09: type + endpointType)", () => {
  it("accepts a type change, with or without endpointType", () => {
    expect(updateProviderSchema.safeParse({ type: "anthropic" }).success).toBe(true);
    expect(updateProviderSchema.safeParse({ type: "generic", endpointType: "openai" }).success).toBe(
      true,
    );
  });

  it("accepts an explicit null endpointType (leaving generic — the route validates the pair)", () => {
    expect(updateProviderSchema.safeParse({ endpointType: null }).success).toBe(true);
  });

  it("rejects a type outside the provider vocabulary", () => {
    expect(updateProviderSchema.safeParse({ type: "nope" }).success).toBe(false);
  });

  it("rejects an endpointType outside the three-value vocabulary", () => {
    expect(updateProviderSchema.safeParse({ endpointType: "azure" }).success).toBe(false);
  });
});

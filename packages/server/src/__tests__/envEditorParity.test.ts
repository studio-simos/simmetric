// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ENV_EDITOR_CLASSIFICATION } from "@simmetric-chat/shared";
import { envSchema } from "../config/env";

describe("server envSchema ↔ shared env classification parity", () => {
  const schemaKeys = Object.keys(envSchema.shape);
  const classification = ENV_EDITOR_CLASSIFICATION as Record<string, string>;

  it("keeps the 148-key server envSchema pin unchanged", () => {
    // Phase 293 (MCP-02, D-09): 136 → 148 with the 12 optional Wave 1 provider
    // <PROVIDER>_CLIENT_ID/SECRET keys (envExampleParity pins the same count).
    expect(schemaKeys.length).toBe(148);
  });

  it("classifies every server envSchema key", () => {
    const missing = schemaKeys.filter(
      (key) => !Object.prototype.hasOwnProperty.call(classification, key),
    );
    expect(missing).toEqual([]);
  });
});

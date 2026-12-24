// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ENV_EDITOR_CLASSIFICATION } from "@simmetric-chat/shared";
import { envSchema } from "../config/env";

describe("server envSchema ↔ shared env classification parity", () => {
  const schemaKeys = Object.keys(envSchema.shape);
  const classification = ENV_EDITOR_CLASSIFICATION as Record<string, string>;

  it("keeps the 136-key server envSchema pin unchanged", () => {
    expect(schemaKeys.length).toBe(136);
  });

  it("classifies every server envSchema key", () => {
    const missing = schemaKeys.filter(
      (key) => !Object.prototype.hasOwnProperty.call(classification, key),
    );
    expect(missing).toEqual([]);
  });
});

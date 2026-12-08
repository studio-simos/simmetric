// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { imagePollInterval } from "@/queries/use-images";

const row = (status: string) => ({ imageId: "i", status }) as never;

describe("imagePollInterval (D-05/WR-06)", () => {
  it("keeps polling before the first successful fetch (transient error)", () => {
    expect(imagePollInterval(0, undefined)).toBe(1500);
  });

  it("stops on an empty list and on all-terminal rows", () => {
    expect(imagePollInterval(0, [])).toBe(false);
    expect(imagePollInterval(3, [row("succeeded")])).toBe(false);
    expect(imagePollInterval(3, [row("failed"), row("cancelled")])).toBe(false);
  });

  it("backs off doubling to the 8s cap", () => {
    expect(imagePollInterval(1, [row("queued")])).toBe(1500);
    expect(imagePollInterval(2, [row("running")])).toBe(3000);
    expect(imagePollInterval(3, [row("running")])).toBe(6000);
    expect(imagePollInterval(9, [row("running")])).toBe(8000);
  });
});

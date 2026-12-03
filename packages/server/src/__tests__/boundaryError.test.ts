// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 18 (HARDEN-02, D-04/D-05) — the community boundary-error leaf pin.
 *
 * Fixture table: only a standard error `name` may survive; anything else
 * becomes `UnknownError`, and the message never reaches the rendered
 * fragment.
 */

import { boundaryErrorClass, describeBoundaryError } from "../utils/boundaryError";

describe("boundaryError — fixed vocabulary (HARDEN-02, D-04/D-05)", () => {
  it("renders the name of a plain Error", () => {
    expect(boundaryErrorClass(new Error("host=db.internal secret=abc"))).toBe("Error");
  });

  it("renders a standard Prisma error class name", () => {
    const err = new Error("Unique constraint failed on the fields: (`email`)");
    err.name = "PrismaClientKnownRequestError";
    expect(boundaryErrorClass(err)).toBe("PrismaClientKnownRequestError");
  });

  it("renders UnknownError for a non-Error object, a string, null and undefined", () => {
    expect(boundaryErrorClass({ name: "Error" })).toBe("UnknownError");
    expect(boundaryErrorClass("boom")).toBe("UnknownError");
    expect(boundaryErrorClass(null)).toBe("UnknownError");
    expect(boundaryErrorClass(undefined)).toBe("UnknownError");
  });

  it("renders UnknownError for an over-long or space-bearing name", () => {
    const long = new Error("x");
    long.name = "A".repeat(65);
    expect(boundaryErrorClass(long)).toBe("UnknownError");

    const spaced = new Error("x");
    spaced.name = "Prisma Client Error";
    expect(boundaryErrorClass(spaced)).toBe("UnknownError");

    const leadingDigit = new Error("x");
    leadingDigit.name = "1Error";
    expect(boundaryErrorClass(leadingDigit)).toBe("UnknownError");
  });

  it("describeBoundaryError emits code + class and never the message", () => {
    const rendered = describeBoundaryError("cost_read_failed", new Error("host secret"));
    expect(rendered).toBe("code=cost_read_failed class=Error");
    expect(rendered).not.toContain("host secret");
  });
});

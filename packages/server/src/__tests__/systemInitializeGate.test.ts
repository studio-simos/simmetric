// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Desktop first-run authorization pins (security review, 2026-12-09):
 *   1. `POST /api/system/initialize` requires the per-launch nonce whenever
 *      SIM_INSTANCE_NONCE is set, so a co-located process cannot claim the
 *      owner's fresh install.
 *   2. An empty `setup_wizard_mode` row is open only before an admin exists;
 *      an initialized instance gets the same uniform 404.
 *
 * Source pins only — the route is mounted inside the full app.
 */

import fs from "node:fs";
import path from "node:path";

const SOURCE = fs.readFileSync(
  path.resolve(__dirname, "../routes/system.ts"),
  "utf8",
);

describe("POST /api/system/initialize — desktop authorization", () => {
  it("requires the per-launch nonce when the desktop sets one", () => {
    expect(SOURCE).toContain("process.env.SIM_INSTANCE_NONCE");
    expect(SOURCE).toContain('req.get("x-sim-instance-nonce") !== instanceNonce');
  });

  it("opens an empty wizard row only before an admin exists", () => {
    expect(SOURCE).toContain("modeMissing ? await isInitialized() : wizardMode.value");
  });
});

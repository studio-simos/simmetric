// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit self-test for `readJsonOrFail` (run with `node --test`).
 *
 * The filename deliberately avoids `.test` / `.spec` so Playwright does not
 * collect it. Run: `pnpm selftest:preflight-json` (part of `pnpm check:scripts`,
 * which CI's lint-and-typecheck job invokes).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { readJsonOrFail } from "./preflight-json.ts";

test("a throwing json() becomes { ok: false } instead of rejecting", async () => {
  const read = await readJsonOrFail({
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON at position 0");
    },
  });
  assert.deepEqual(read, { ok: false });
});

test("a valid body is returned as { ok: true, body }", async () => {
  const read = await readJsonOrFail({ json: async () => ({ token: "t" }) });
  assert.deepEqual(read, { ok: true, body: { token: "t" } });
});

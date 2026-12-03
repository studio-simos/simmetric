// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * server-functional-audit — body-parser client-error contract.
 *
 * A malformed JSON body is a CLIENT mistake and must answer 400 with the
 * canonical `{ error: { code: "invalid_json" } }` envelope. Before the fix it
 * fell through the catch-all error handler and surfaced as a 500
 * `internal_error` (reproduced live: POST /api/auth/login with `{"bad`).
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  const mock = createMockPrisma();
  return { __esModule: true, default: mock.prisma };
});

import { createApp, mountCatchAlls } from "../index";
import request from "supertest";

// The 404 + error catch-alls are mounted after the plugin loaders in the real
// boot sequence (index.ts); mount them here so this test sees the same stack.
const app = createApp();
mountCatchAlls(app);

describe("malformed JSON body → 400, never 500", () => {
  it("POST /api/auth/login with broken JSON → 400 invalid_json", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"username":');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "invalid_json",
      message: "Invalid JSON body",
    });
  });
});

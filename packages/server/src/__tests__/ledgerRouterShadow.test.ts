// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Regression: ledger-router mount-order shadow (ledger-router-jwt-shadow,
 * 2026-10-13).
 *
 * The Phase 222 ledger routers (668b1e7088 → documentPrivacyLedgerRoutes /
 * ocrJobPrivacyLedgerRoutes / synthesisRunPrivacyLedgerRoutes, mounted at bare
 * "/api" in index.ts:811-813; chatPrivacyLedgerRoutes at "/api/workspaces"
 * index.ts:810) originally carried ROUTER-LEVEL authMiddleware. Express runs
 * router-level middleware for EVERY request entering the router — with no
 * Bearer the middleware 401-ENDS the request, so every route mounted AFTER
 * those mounts became unreachable without a JWT: the collector's
 * X-Collector-Secret archive-import callback (PUT /api/archives/import/:jobId/
 * callback) and the unauthenticated-by-design system-settings collector config
 * fetches (GET /api/system/settings/{embedding,vector-db}-config) died 401
 * "Missing or invalid authorization header" on every deploy since 2026-10-07.
 *
 * Why the existing suites never caught it: archiveImport.test.ts jest.mocks
 * middleware/auth as a passthrough — the shadow's auth ALWAYS passed there.
 * These tests intentionally use the REAL middleware chain (no auth mock).
 *
 * INVARIANTS:
 *   1. ANTI-SHADOW: routes mounted AFTER the ledger routers are reachable
 *      without an Authorization header (collector callback contract).
 *   2. ANTI-SHADOW: the system-settings collector fetch reaches its route.
 *   3. GUARD PRESERVED: ledger reads still 401 without Bearer (per-route
 *      auth chain — byte-identical posture to the pre-fix router arms).
 */

import express, { type Express } from "express";
import request from "supertest";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {}, // never touched: these probes run no DB calls
  withSoftDelete: (w: unknown) => w,
}));

import {
  chatPrivacyLedgerRoutes,
  documentPrivacyLedgerRoutes,
  ocrJobPrivacyLedgerRoutes,
  synthesisRunPrivacyLedgerRoutes,
} from "../routes/chatPrivacyLedger";

/**
 * Mount-order fixture mirroring index.ts's REAL registration order for the
 * shadowed paths (ledger routers at "/api" + "/api/workspaces", then the
 * collector-facing mounts). Routes inside are inert stubs — the test asserts
 * REACHABILITY and the 401 posture, not handler semantics.
 */
function buildShadowApp(): Express {
  const app = express();
  // index.ts:810-813 — the ledger mounts (REAL routers, no mocks).
  app.use("/api/workspaces", chatPrivacyLedgerRoutes);
  app.use("/api", documentPrivacyLedgerRoutes);
  app.use("/api", ocrJobPrivacyLedgerRoutes);
  app.use("/api", synthesisRunPrivacyLedgerRoutes);
  // The later mounts that were shadowed pre-fix (index.ts:867/874):
  app.put("/api/archives/import/:jobId/callback", (_req, res) => {
    res.json({ ok: true, reached: "collector-callback" });
  });
  app.get("/api/system/settings/embedding-config", (_req, res) => {
    res.json({ status: "no-provider" });
  });
  return app;
}

describe("ledger-router mount-order shadow (ledger-router-jwt-shadow)", () => {
  test("1. unauthenticated collector callback REACHES the later-mounted route (no JWT 401 shadow)", async () => {
    const res = await request(buildShadowApp())
      .put("/api/archives/import/880e8400-e29b-41d4-a716-446655440400/callback")
      .set({ "x-collector-secret": "irrelevant-at-the-shadow-layer" })
      .send({ status: "completed", extractedText: "x", title: "x" });
    // Pre-fix this was 401 "Missing or invalid authorization header" — the
    // ledger router's router-level authMiddleware ending the request.
    expect(res.status).toBe(200);
    expect(res.body.reached).toBe("collector-callback");
  });

  test("2. unauthenticated collector config fetch reaches the later-mounted route", async () => {
    const res = await request(buildShadowApp()).get(
      "/api/system/settings/embedding-config",
    );
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("no-provider");
  });

  test("3. ledger reads stay JWT-guarded (per-route chain preserved)", async () => {
    const res = await request(buildShadowApp())
      .get("/api/documents/660e8400-e29b-41d4-a716-446655440200/privacy-ledger");
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Missing or invalid authorization header");
  });
});
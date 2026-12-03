// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06) — keep zod out of the CSP's way.
 *
 * zod v4's object schemas JIT-compile their parser and feature-detect that
 * path with `new Function("")` at the FIRST object-schema construction
 * (`zod/v4/core/util.js` → `allowsEval`, read by `schemas.js`). Under the
 * enforced app CSP — `script-src 'self' 'nonce-…' 'wasm-unsafe-eval'`, which
 * deliberately does NOT grant `'unsafe-eval'` — the browser reports that probe
 * as a `script-src` violation on every page (`e2e/csp-app.spec.ts`).
 *
 * `globalConfig.jitless` makes `fastEnabled = jit && allowsEval.value`
 * short-circuit, so the probe never runs; validation keeps the same semantics
 * without the codegen. This module MUST be the first import of each entry
 * (server.ts, router.tsx, start.ts) so it runs before any schema is built.
 */

import { z } from "zod";

z.config({ jitless: true });

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 235 (HARD-01) declared-isolation belt (D-01 fallback arm) wired via the
// jest.config.js moduleNameMapper entry `^pgpass$`.
//
// PLAIN CJS — MANDATORY: the consumer is pg (NOT transformed by jest), which
// runs `const pgPass = require('pgpass'); pgPass(connInfo, cb)` — the real
// pgpass package sets `module.exports = function(connInfo, cb)`. A TS mock
// with `export default` would ship an exports OBJECT and pg's untransformed
// require would explode with `pgPass is not a function` (the exact TypeError
// this stub exists to prevent — live-proven by the 235 full battery at
// stack-up before this shape correction).
//
// CAUSA (documented — 235-RESEARCH.md Level C): the jest sandboxed require
// returns undefined after the environment teardown; pg@8.23 then throws
// `pgPass is not a function` on a passwordless retry connection (an unmocked
// pg Pool left in some suite's import chain) and the Client emits `error`
// with no listener → ERR_UNHANDLED_ERROR → the jest worker dies (exit 1,
// zero test results). Returning a no-op callable degrades EVERY residual
// pgpass consult to a standard no-password connection failure — the same
// shape as the canonical DB-down posture, never a worker crash. The treated
// suites never reach this stub: their env-mocks carry DATABASE_URL (SASL
// reads the password from the URL; `_getPassword` consults pgpass only when
// password === null) and prisma is mocked — this is the residual-risk net.
//
// Signature parity with the real package (pgpass@1.0.5 lib/index.js):
// module.exports = fn, plus fn.pgPass and fn.default aliasing the fn.
function pgPassStub(_connInfo, cb) {
  if (typeof cb === "function") cb(undefined);
}
module.exports = pgPassStub;
module.exports.pgPass = pgPassStub;
module.exports.default = pgPassStub;
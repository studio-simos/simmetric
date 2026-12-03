// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

/**
 * module-init cycle guard — COMM-01 / Phase 21 D-02.
 *
 * Symptom: under `jest.requireActual` the module-init cycle left authService's
 * const exports in the temporal dead zone, and five community suites failed with
 * `Cannot access 'MFA_SSO_DEFERRED_CODE' before initialization`.
 *
 * The cycle was broken by commit 65b74e6cf (*fix(auth): break the
 * authService->agencyUserService import cycle*, 2026-11-20), an ancestor of the
 * CI pin. `agencyUserService.ts` imports `invalidateAuthCache` from
 * `authService.ts` and re-exports `AgencyError`; `authService.ts` used to import
 * `AgencyError` from `agencyUserService.ts`, completing
 * `authService → agencyUserService → authService`.
 *
 * The current direction is safe because `agencyError.ts` is a leaf module that
 * imports only `type { QuotaBreachPayload }` from `@simmetric-chat/shared`.
 *
 * Scope (D-02, deliberately exact-edge): the two matchers anchor on ES `from`
 * clauses, so a side-effect import, a `require(...)` call or a `.js`-suffixed
 * specifier is out of this guard by the exact-edge decision; the six named
 * community suites remain the implicit backstop for those forms.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";

// The file the guard protects — resolved from __tests__/, one level below src/.
const AUTH_SERVICE = path.resolve(__dirname, "../services/authService.ts");

// Positive control: authService must keep importing AgencyError from the leaf
// module. Anchored on the `from` keyword so prose mentions do not match.
const REQUIRED_EDGE = /from\s+["']\.\/agencyError["']/;

// The forbidden edge that completed the cycle. Anchored on `from` so the
// explanatory comment in authService.ts (which names the file) does not match.
const FORBIDDEN_EDGE = /from\s+["']\.\/agencyUserService["']/;

// The pre-fix line, held as a STRING — never an import. The real edge is fixed
// at the pin (D-01) and must not be reintroduced just to show the guard red.
const SYNTHETIC_PRE_FIX_IMPORT = 'import { AgencyError } from "./agencyUserService";';

describe("module-init cycle guard: authService must not import agencyUserService", () => {
  it("authService.ts exists and still imports AgencyError from the leaf module ./agencyError", () => {
    const content = readFileSync(AUTH_SERVICE, "utf8");
    // A renamed or moved file throws ENOENT here and fails loud; the non-empty
    // arm keeps a truncated read from passing vacuously.
    expect({ path: AUTH_SERVICE, nonEmpty: content.length > 0 }).toEqual({
      path: AUTH_SERVICE,
      nonEmpty: true,
    });
    // Object assertion so a negative result prints the resolved path.
    expect({ path: AUTH_SERVICE, requiredEdge: REQUIRED_EDGE.test(content) }).toEqual({
      path: AUTH_SERVICE,
      requiredEdge: true,
    });
  });

  it("authService.ts has no import of ./agencyUserService (the edge that formed the TDZ cycle)", () => {
    const content = readFileSync(AUTH_SERVICE, "utf8");
    const violations: string[] = [];
    if (FORBIDDEN_EDGE.test(content)) {
      violations.push(
        `${AUTH_SERVICE}: authService.ts must not import ./agencyUserService — that edge completed the authService → agencyUserService → authService cycle behind the MFA_SSO_DEFERRED_CODE TDZ.`,
      );
    }
    expect(violations).toEqual([]);
  });

  it("the forbidden-edge matcher is non-vacuous: it matches the synthetic pre-fix import line", () => {
    // Synthetic red arm by design: the real edge is already fixed at the pin
    // (D-01) and must not be reintroduced to demonstrate red.
    expect(FORBIDDEN_EDGE.test(SYNTHETIC_PRE_FIX_IMPORT)).toBe(true);
  });
});

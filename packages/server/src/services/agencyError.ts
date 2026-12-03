// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 206 — the agency typed service error lives in its OWN module.
//
// It used to live in `agencyUserService.ts`, which imports
// `invalidateAuthCache` from `authService.ts`; `authService.ts` threw this
// error on the registration ceiling, so importing it created a cycle
// authService → agencyUserService → authService. Under `jest.requireActual`
// the cycle left `authService`'s const exports in the temporal dead zone
// (`Cannot access 'MFA_SSO_DEFERRED_CODE' before initialization`) and took
// five suites down with it. Moving the class here removes the edge
// authService → agencyUserService without changing identity: agencyUserService
// re-exports it, so every existing import keeps the same class.

import type { QuotaBreachPayload } from "@simmetric-chat/shared";

/** Typed service error — the route maps status+payload 1:1 (roles.ts 500
 * catch-all stays the fallback for unexpected throws). */
/** Same payload contract as QuotaError: a `quota` field, when present, must be
 * a member of QUOTA_BREACH_KINDS. Plain agency errors carry only `error`. */
export type AgencyErrorPayload = { error: string } & Partial<QuotaBreachPayload> & Record<string, unknown>;

export class AgencyError extends Error {
  status: number;
  payload: AgencyErrorPayload;

  constructor(status: number, payload: AgencyErrorPayload) {
    super(String(payload.error ?? "Agency error"));
    this.status = status;
    this.payload = payload;
  }
}

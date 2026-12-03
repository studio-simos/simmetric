// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { randomUUID } from "node:crypto";

import { getEnv } from "../config/env";

/**
 * One identity per process (Phase 249 / D-09).
 *
 * Distributed-lock logs and connector lease values must agree on who "this
 * replica" is: two independent `randomUUID()` calls in one process would make
 * every log line uncorrelatable with the lease it describes. The value is
 * resolved lazily — `getEnv()` is only safe after the schema parse — and
 * memoized for the process lifetime, so an operator-supplied `INSTANCE_ID`
 * wins and an absent one becomes a boot UUID that never changes mid-process.
 */
let cached: string | null = null;

/** Stable for the process lifetime: env override, else a boot UUID (D-09). */
export function getInstanceId(): string {
  if (cached === null) cached = getEnv().INSTANCE_ID ?? randomUUID();
  return cached;
}

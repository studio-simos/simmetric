// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CR-01) — per-process identity shared by the public
 * `/system/is-initialized` read and the admin `/system/restart` 202 body.
 *
 * One module instance per Node process, so both routers observe the same
 * values. Deliberately NOT derived from INSTANCE_ID, which an operator may
 * pin across restarts.
 */

import crypto from "crypto";

/** Random UUID generated once at process start. */
export const BOOT_ID = crypto.randomUUID();

/**
 * Epoch milliseconds at module load. Returned alongside `bootId` so the
 * restart UI can accept a post-restart answer only when the responding
 * process started AFTER the restart request — rejecting untouched older
 * replicas behind a load balancer (WR-01).
 */
export const PROCESS_STARTED_AT = Date.now();

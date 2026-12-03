// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useLicenseFeature } from "@/queries/use-license-feature";

type LicenseGateStatus = "loading" | "on" | "off" | "unknown" | "error";

/**
 * One licensed surface's gate. `off` is the only state that disables writes:
 * an unreadable body (`unknown`) must not make the UI refuse something the
 * server allows — the server's 402 remains the backstop.
 */
export function useLicenseGate(flag: string, enabled = true) {
  const query = useLicenseFeature(flag, enabled);
  const status: LicenseGateStatus = query.isError
    ? "error"
    : query.isLoading
      ? "loading"
      : query.data === true
        ? "on"
        : query.data === false
          ? "off"
          : "unknown";
  return { status, off: status === "off", query };
}

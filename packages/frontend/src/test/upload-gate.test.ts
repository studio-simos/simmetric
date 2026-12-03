// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { resolveUploadGate } from "@/lib/upload-gate";

describe("resolveUploadGate", () => {
  it.each([
    [
      {
        isAdmin: true,
        allowNonAdminUpload: undefined,
        workspaceAllowMemberUploads: undefined,
        canWrite: true,
      },
      "allowed",
    ],
    [
      {
        isAdmin: false,
        allowNonAdminUpload: "true",
        workspaceAllowMemberUploads: false,
        canWrite: true,
      },
      "allowed",
    ],
    [
      {
        isAdmin: false,
        allowNonAdminUpload: "false",
        workspaceAllowMemberUploads: true,
        canWrite: true,
      },
      "allowed",
    ],
    [
      {
        isAdmin: false,
        allowNonAdminUpload: "false",
        workspaceAllowMemberUploads: false,
        canWrite: true,
      },
      "denied",
    ],
    [
      {
        isAdmin: false,
        allowNonAdminUpload: undefined,
        workspaceAllowMemberUploads: false,
        canWrite: true,
      },
      "unknown",
    ],
    [
      {
        isAdmin: true,
        allowNonAdminUpload: "true",
        workspaceAllowMemberUploads: true,
        canWrite: false,
      },
      "denied",
    ],
  ])("risolve %o in %s", (input, expected) => {
    expect(resolveUploadGate(input)).toBe(expected);
  });
});

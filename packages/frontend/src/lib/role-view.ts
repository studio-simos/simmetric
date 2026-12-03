// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The role response shape and the edit patch. Shared exports the request
 * validators (`role.schema.ts`), not this response view, so these stay
 * frontend-local.
 */
export interface RoleView {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  permissions: string[];
  menuSections: string[];
}

export interface RolePatch {
  name?: string;
  description?: string | null;
  permissionNames?: string[];
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMe } from "@/queries/use-auth";
import { LanguagesPolicyPanel } from "./languages-policy-panel";

const ADMIN_PERMISSION = "admin:settings";

/**
 * One panel at slug `lingue`, one section (D-16): the instance language policy.
 *
 * The admin policy form is ABSENT from the DOM for everyone who lacks
 * `admin:settings` (hide, never disable; T-255-10), so a non-admin deep link
 * renders the section shell with no panel and no invented copy. The personal
 * interface language lives in the header, for every user, and has no surface
 * here.
 *
 * The wrapper, not the policy panel, owns the permission read.
 */
export function LanguagesSettingsPanel() {
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);

  if (!isAdmin) return null;

  return (
    <div className="space-y-6">
      <LanguagesPolicyPanel />
    </div>
  );
}

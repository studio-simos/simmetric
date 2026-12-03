// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute, redirect } from "@tanstack/react-router";

import type { OauthReturn } from "@/lib/settings-panel-props";
import { parseOauthReturn } from "@/lib/settings-panel-props";

/** Only the two fields this route maps; anything else is not carried over. */
function validateSettingsReturn(search: Record<string, unknown>): {
  tab?: string | undefined;
  oauth?: OauthReturn | undefined;
} {
  return {
    tab: typeof search["tab"] === "string" ? search["tab"] : undefined,
    oauth: parseOauthReturn(search["oauth"]),
  };
}

export const Route = createFileRoute("/settings/")({
  validateSearch: validateSettingsReturn,
  beforeLoad: ({ search }) => {
    // The provider callback redirects to `/settings?tab=connectors&oauth=…`.
    // An OAuth return is always about connectors, with or without `tab`; every
    // other entry keeps landing on the profile as before.
    const section =
      search.oauth !== undefined || search.tab === "connectors"
        ? "connettori"
        : "informazioni-personali";
    throw redirect({
      to: "/settings/$section",
      params: { section },
      search: search.oauth !== undefined ? { oauth: search.oauth } : {},
    });
  },
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { i18n } from "@/i18n";

import { appName } from "./app-name";

/**
 * The `head` of an ordinary page: "<page> · <app>" and its description. Routes
 * call this instead of writing copy inline, so a new page cannot ship a
 * hardcoded title and the tab follows the interface language at every match.
 */
export function pageMeta(titleKey: string, descriptionKey: string) {
  const app = appName();
  const title = `${i18n.t(titleKey)} · ${app}`;
  const description = i18n.t(descriptionKey, { app });
  return {
    meta: [{ title }, { name: "description", content: description }],
  };
}

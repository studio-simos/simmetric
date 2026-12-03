// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import i18n from "i18next";
import { expect, it } from "vitest";

// The app entry must initialize i18n itself; the test setup deliberately does
// not, so this catches a missing import in the route tree.
it("initializes i18n from the app root", async () => {
  expect(i18n.isInitialized ?? false).toBe(false);

  await import("@/routes/__root");

  expect(i18n.isInitialized).toBe(true);
  expect(i18n.t("login.title")).toBe("Accedi");
});

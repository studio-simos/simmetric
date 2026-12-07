// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";

import { i18n } from "@/i18n";
import { OfflineNotice } from "@/components/pwa/offline-notice";

let online = true;

beforeEach(async () => {
  online = true;
  await i18n.changeLanguage("en");
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
});

afterEach(() => {
  Reflect.deleteProperty(window.navigator, "onLine");
});

it("renders the neutral notice with the English copy when offline", () => {
  online = false;

  render(<OfflineNotice />);

  const status = screen.getByRole("status");
  expect(status.textContent).toContain(
    "You're offline. Messages can't be sent until the connection returns.",
  );
  expect(status.getAttribute("aria-live")).toBe("polite");
});

it("renders nothing while the browser reports a connection", () => {
  online = true;

  render(<OfflineNotice />);

  expect(screen.queryByRole("status")).toBeNull();
});

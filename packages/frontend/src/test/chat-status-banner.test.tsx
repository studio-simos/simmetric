// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import "@/i18n";
import { ChatStatusBanner } from "@/components/chat/chat-status-banner";

it("renders the status when present", () => {
  render(<ChatStatusBanner statusMessage="Cerco nei documenti" />);
  expect(screen.getByText("Cerco nei documenti")).toBeTruthy();
});

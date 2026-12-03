// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";
import { getInitials } from "@/lib/profile";
import { exportFileName, formatDateTime } from "@/lib/export-chats";

describe("getInitials", () => {
  it("uses first and last name", () => expect(getInitials("Mario Rossi")).toBe("MR"));
  it("handles a single name", () => expect(getInitials("mario")).toBe("M"));
});

describe("export formatting", () => {
  const ts = new Date(2026, 10, 3, 9, 5).getTime();
  it("formats dates as DD/MM/YYYY", () => expect(formatDateTime(ts)).toBe("03/11/2026 09:05"));
  it("names the file with the date", () =>
    expect(exportFileName(ts, "md")).toBe("simmetric-chat-03-11-2026.md"));
});

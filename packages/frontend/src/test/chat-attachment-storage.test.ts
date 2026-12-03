// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it } from "vitest";

import {
  adoptAttachment,
  clearAttachment,
  readAttachment,
  writeAttachment,
} from "@/lib/chat-attachment-storage";

beforeEach(() => localStorage.clear());

describe("chat attachment storage", () => {
  it("round-trips per workspace and chat", () => {
    writeAttachment("w1", "c1", { id: "d1", name: "Manuale.pdf" });
    expect(readAttachment("w1", "c1")).toEqual({ id: "d1", name: "Manuale.pdf" });
    expect(readAttachment("w1", "c2")).toBeNull();
    expect(readAttachment("w2", "c1")).toBeNull();
  });

  it("uses a dedicated slot for a new chat", () => {
    writeAttachment("w1", null, { id: "d1", name: "Manuale.pdf" });
    expect(readAttachment("w1", null)).toEqual({ id: "d1", name: "Manuale.pdf" });
  });

  it("never adopts the new-chat slot implicitly", () => {
    writeAttachment("w1", null, { id: "d1", name: "Manuale.pdf" });
    expect(readAttachment("w1", "c9")).toBeNull();
    expect(readAttachment("w1", null)).toEqual({ id: "d1", name: "Manuale.pdf" });
  });

  it("adopts the new-chat slot only when asked", () => {
    writeAttachment("w1", null, { id: "d1", name: "Manuale.pdf" });
    adoptAttachment("w1", "c9");
    expect(readAttachment("w1", "c9")).toEqual({ id: "d1", name: "Manuale.pdf" });
    expect(readAttachment("w1", null)).toBeNull();
  });

  it("does not overwrite an existing chat slot on adoption", () => {
    writeAttachment("w1", "c9", { id: "d2", name: "Altro.pdf" });
    writeAttachment("w1", null, { id: "d1", name: "Manuale.pdf" });
    adoptAttachment("w1", "c9");
    expect(readAttachment("w1", "c9")).toEqual({ id: "d2", name: "Altro.pdf" });
  });

  it("clears the slot", () => {
    writeAttachment("w1", "c1", { id: "d1", name: "Manuale.pdf" });
    clearAttachment("w1", "c1");
    expect(readAttachment("w1", "c1")).toBeNull();
  });

  it("ignores malformed or missing data", () => {
    localStorage.setItem("chatAttachment:w1:c1", "{not json");
    expect(readAttachment("w1", "c1")).toBeNull();
    expect(readAttachment(null, null)).toBeNull();
  });
});

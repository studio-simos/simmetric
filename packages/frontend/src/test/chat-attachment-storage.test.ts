// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it } from "vitest";

import {
  MAX_ATTACHED_DOCUMENTS,
  adoptAttachments,
  clearAttachments,
  readAttachments,
  writeAttachments,
} from "@/lib/chat-attachment-storage";

const doc = (id: string, name = `${id}.pdf`) => ({ id, name });

beforeEach(() => localStorage.clear());

describe("chat attachment storage (multi-document)", () => {
  it("round-trips an array per workspace and chat", () => {
    writeAttachments("w1", "c1", [doc("d1"), doc("d2")]);
    expect(readAttachments("w1", "c1")).toEqual([doc("d1"), doc("d2")]);
    expect(readAttachments("w1", "c2")).toEqual([]);
    expect(readAttachments("w2", "c1")).toEqual([]);
  });

  it("uses a dedicated slot for a new chat", () => {
    writeAttachments("w1", null, [doc("d1")]);
    expect(readAttachments("w1", null)).toEqual([doc("d1")]);
  });

  it("reads a legacy single-object draft as a one-element array (D-05)", () => {
    localStorage.setItem("chatAttachment:w1:c1", JSON.stringify({ id: "d1", name: "Manuale.pdf" }));
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d1", name: "Manuale.pdf" }]);
  });

  it("deduplicates by id and clamps to the wire cap", () => {
    const many = [doc("d1"), doc("d1"), doc("d2"), doc("d3"), doc("d4"), doc("d5"), doc("d6")];
    writeAttachments("w1", "c1", many);
    const stored = readAttachments("w1", "c1");
    expect(stored.map((entry) => entry.id)).toEqual(["d1", "d2", "d3", "d4", "d5"]);
    expect(stored).toHaveLength(MAX_ATTACHED_DOCUMENTS);
  });

  it("never adopts the new-chat slot implicitly", () => {
    writeAttachments("w1", null, [doc("d1")]);
    expect(readAttachments("w1", "c9")).toEqual([]);
    expect(readAttachments("w1", null)).toEqual([doc("d1")]);
  });

  it("adopts the new-chat draft only when asked", () => {
    writeAttachments("w1", null, [doc("d1"), doc("d2")]);
    adoptAttachments("w1", "c9");
    expect(readAttachments("w1", "c9")).toEqual([doc("d1"), doc("d2")]);
    expect(readAttachments("w1", null)).toEqual([]);
  });

  it("does not overwrite an existing chat slot on adoption", () => {
    writeAttachments("w1", "c9", [doc("d2")]);
    writeAttachments("w1", null, [doc("d1")]);
    adoptAttachments("w1", "c9");
    expect(readAttachments("w1", "c9")).toEqual([doc("d2")]);
  });

  it("clears the slot", () => {
    writeAttachments("w1", "c1", [doc("d1")]);
    clearAttachments("w1", "c1");
    expect(readAttachments("w1", "c1")).toEqual([]);
  });

  it("ignores malformed or missing data", () => {
    localStorage.setItem("chatAttachment:w1:c1", "{not json");
    expect(readAttachments("w1", "c1")).toEqual([]);
    expect(readAttachments(null, null)).toEqual([]);
  });

  it("drops entries without a non-empty id and name", () => {
    localStorage.setItem(
      "chatAttachment:w1:c1",
      JSON.stringify([{ id: "d1", name: "ok" }, { id: "", name: "x" }, { id: "d2" }, "junk"]),
    );
    expect(readAttachments("w1", "c1")).toEqual([{ id: "d1", name: "ok" }]);
  });
});

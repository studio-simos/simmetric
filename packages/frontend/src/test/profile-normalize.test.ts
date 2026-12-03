// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeAvatarPath, normalizeProfileFields } from "@/lib/profile-normalize";

describe("normalizeProfileFields", () => {
  it("legge i campi modificabili del profilo", () => {
    const fields = normalizeProfileFields({
      id: "u1",
      username: "anna",
      email: "a@b.it",
      firstName: "Anna",
      lastName: "Rossi",
      avatar: "/api/avatars/128/x.webp",
      customInstructions: "Sii breve",
      roles: [{ id: "r1", name: "Editor", isDefault: false, permissions: ["archive:read"] }],
    });
    expect(fields).toEqual({
      firstName: "Anna",
      lastName: "Rossi",
      email: "a@b.it",
      customInstructions: "Sii breve",
      avatar: "/api/avatars/128/x.webp",
    });
  });

  it("tratta i campi assenti come null", () => {
    expect(normalizeProfileFields({ email: "a@b.it" })).toEqual({
      firstName: null,
      lastName: null,
      email: "a@b.it",
      customInstructions: null,
      avatar: null,
    });
  });

  it("normalizza le stringhe vuote a null", () => {
    const fields = normalizeProfileFields({
      email: "a@b.it",
      firstName: "   ",
      lastName: "",
      avatar: "",
      customInstructions: "",
    });
    expect(fields?.firstName).toBeNull();
    expect(fields?.lastName).toBeNull();
    expect(fields?.avatar).toBeNull();
    expect(fields?.customInstructions).toBeNull();
  });

  it("rifiuta un payload senza email", () => {
    expect(normalizeProfileFields({ id: "u1" })).toBeNull();
    expect(normalizeProfileFields({ email: "" })).toBeNull();
    expect(normalizeProfileFields({ email: 42 })).toBeNull();
    expect(normalizeProfileFields(null)).toBeNull();
    expect(normalizeProfileFields("x")).toBeNull();
    expect(normalizeProfileFields(undefined)).toBeNull();
  });
});

describe("normalizeAvatarPath", () => {
  it("legge il percorso dell'avatar", () => {
    expect(normalizeAvatarPath({ avatar: "/api/avatars/128/x.webp" })).toBe(
      "/api/avatars/128/x.webp",
    );
  });

  it("rifiuta un percorso mancante o vuoto", () => {
    expect(normalizeAvatarPath({ avatar: "" })).toBeNull();
    expect(normalizeAvatarPath({ avatar: "   " })).toBeNull();
    expect(normalizeAvatarPath({})).toBeNull();
    expect(normalizeAvatarPath(null)).toBeNull();
  });
});

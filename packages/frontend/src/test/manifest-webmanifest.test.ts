// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { buildManifest } from "../../vite/manifest-webmanifest";

describe("buildManifest", () => {
  it("keeps every URL root-relative at base /", () => {
    const manifest = buildManifest("/");
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.icons[0]?.src).toBe("/pwa-192x192.png");
    expect(manifest.icons[1]?.src).toBe("/pwa-512x512.png");
  });

  it("prefixes the URL fields for a trailing-slash base", () => {
    const manifest = buildManifest("/next/");
    expect(manifest.id).toBe("/next/");
    expect(manifest.start_url).toBe("/next/");
    expect(manifest.scope).toBe("/next/");
    expect(manifest.icons[0]?.src).toBe("/next/pwa-192x192.png");
    expect(manifest.icons[1]?.src).toBe("/next/pwa-512x512.png");
  });

  it("keeps the identity fields identical to the deleted static manifest", () => {
    expect(buildManifest("/")).toMatchObject({
      name: "Simmetric",
      short_name: "Simmetric",
      display: "standalone",
      background_color: "#3e3e3e",
      theme_color: "#3e3e3e",
      lang: "it",
      icons: [
        { sizes: "192x192", type: "image/png" },
        { sizes: "512x512", type: "image/png" },
      ],
    });
  });

  it("marks exactly the 512 icon as any maskable", () => {
    const manifest = buildManifest("/");
    expect(manifest.icons[1]).toMatchObject({
      sizes: "512x512",
      purpose: "any maskable",
    });
    // The 192 keeps the default `any`: a purpose here would claim maskable
    // artwork that does not exist.
    expect(manifest.icons[0]?.purpose).toBeUndefined();
  });
});

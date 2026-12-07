// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Connect, PluginOption } from "vite";

import { withBase } from "../src/lib/base-path";

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  /** Omitted for the 192 icon (defaults to `any`). */
  purpose?: string;
}

interface WebManifest {
  name: string;
  short_name: string;
  id: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  lang: string;
  icons: ManifestIcon[];
}

/**
 * The PWA manifest as an object: the identity fields are fixed constants, and
 * only the URL fields (`id`, `start_url`, `scope`, icon `src`) follow the build
 * base. This is the one asset whose *content* carries absolute URLs, which is
 * why it is generated instead of copied from `public/`.
 */
export function buildManifest(base: string): WebManifest {
  return {
    name: "Simmetric",
    short_name: "Simmetric",
    id: withBase(base, "/"),
    start_url: withBase(base, "/"),
    scope: withBase(base, "/"),
    display: "standalone",
    background_color: "#3e3e3e",
    theme_color: "#3e3e3e",
    lang: "it",
    icons: [
      { src: withBase(base, "/pwa-192x192.png"), sizes: "192x192", type: "image/png" },
      {
        src: withBase(base, "/pwa-512x512.png"),
        sizes: "512x512",
        type: "image/png",
        // "any maskable", not "maskable": the 512 artwork is also the regular
        // icon. Measured max radius 182.6 px < 204.8 px safe circle (UI-SPEC §4).
        purpose: "any maskable",
      },
    ],
  };
}

/**
 * Emits `manifest.webmanifest` into the client build output (and therefore into
 * `.output/public`) and answers the same path in `vite dev`. Same `emitFile`
 * mechanism the `/plugin-runtime` facades already use; the client-environment
 * guard keeps the asset out of the server build.
 */
export function manifestWebmanifest(base: string): PluginOption {
  const body = JSON.stringify(buildManifest(base), null, 2);

  /**
   * Answers `/manifest.webmanifest` directly in `vite dev` and `vite preview`.
   * The extension is not in every static-server mime table: `vite preview`'s
   * sirv layer answered `application/octet-stream`, while the Nitro production
   * server (`node .output/server/index.mjs`) answers `application/manifest+json`
   * from its build metadata. Serving the same bytes with the manifest media
   * type keeps preview faithful to the shipped artifact and keeps the manifest
   * installable in the browser.
   */
  const serveManifest: Connect.NextHandleFunction = (req, res, next) => {
    const pathname = (req.url ?? "").split("?")[0] ?? "";
    if (pathname !== "/manifest.webmanifest") {
      next();
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", "application/manifest+json");
    res.end(body);
  };

  return {
    name: "simmetric-manifest-webmanifest",

    buildStart() {
      if (this.environment.name !== "client") return;
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: body });
    },

    configureServer(server) {
      server.middlewares.use(serveManifest);
    },

    configurePreviewServer(server) {
      server.middlewares.use(serveManifest);
    },
  };
}

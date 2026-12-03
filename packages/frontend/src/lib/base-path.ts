// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/** Normalizes Vite's `BASE_URL` into TanStack Router's `basepath`. */
export function routerBasepath(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * Joins a root-relative path onto a Vite base, normalizing the trailing slash:
 * `withBase("/next/", "/favicon.ico")` is `/next/favicon.ico` and
 * `withBase("/", "/favicon.ico")` is unchanged.
 */
export function withBase(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}

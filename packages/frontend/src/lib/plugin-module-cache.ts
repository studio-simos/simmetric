// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01) — the per-URL chunk caches shared by the lazy renderer
 * and the manifest reset path.
 *
 * Framework-free on purpose: `resetManifest()` (`lib/plugin-manifest.ts`) must
 * clear a failed import on logout WITHOUT importing React, so the maps live
 * here and the renderer
 * (`components/plugin/plugin-frontend-entry.tsx`) owns the component typing.
 *
 * A rejected import promise (and the `React.lazy` built on it) is permanent for
 * the browser session: keeping it after a transient chunk failure would make
 * the surface dead until a full page reload, even though `resetManifest()`
 * clears the entry's failure flag and a re-login issues a fresh asset cookie.
 */

/** Structural shape of a chunk's exports. */
export interface PluginModuleShape {
  default?: unknown;
  [key: string]: unknown;
}

export type PluginModuleLoader = (moduleUrl: string) => Promise<PluginModuleShape>;

/** One import promise per module URL for the whole session. */
const moduleCache = new Map<string, Promise<PluginModuleShape>>();

/** One lazy component per module URL — opaque here, the renderer owns the type. */
const componentCache = new Map<string, unknown>();

/** Test seam: the number of cached import promises (one entry per URL). */
export function getPluginModuleCacheSize(): number {
  return moduleCache.size;
}

export function getCachedPluginModule(
  moduleUrl: string,
): Promise<PluginModuleShape> | undefined {
  return moduleCache.get(moduleUrl);
}

export function cachePluginModule(
  moduleUrl: string,
  pending: Promise<PluginModuleShape>,
): void {
  moduleCache.set(moduleUrl, pending);
}

export function getCachedPluginComponent<T>(moduleUrl: string): T | undefined {
  return componentCache.get(moduleUrl) as T | undefined;
}

export function cachePluginComponent(moduleUrl: string, component: unknown): void {
  componentCache.set(moduleUrl, component);
}

/**
 * Drop the caches. With a URL, only that chunk (a failed import); without one,
 * every chunk (logout/reset — the next session must not inherit a rejection).
 */
export function clearPluginModuleCache(moduleUrl?: string): void {
  if (moduleUrl === undefined) {
    moduleCache.clear();
    componentCache.clear();
    return;
  }
  moduleCache.delete(moduleUrl);
  componentCache.delete(moduleUrl);
}

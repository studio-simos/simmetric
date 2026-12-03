// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, PLG-06) — lazy, failure-tolerant renderer for one plugin
 * UI unit.
 *
 * The manifest only names a same-origin URL; the chunk is imported on first
 * mount with the browser's native dynamic `import()` (no bundler plugin, no
 * new dependency). The import promise is cached per URL for the session, and
 * so is the lazy component — two entries on the same chunk share one import.
 *
 * Any failure — a rejected import, a module without a component, a render
 * throw inside the plugin — is caught by a small error boundary that reports
 * the entry id to `onFail` and renders NOTHING. It never leaves a blank panel
 * inside the settings shell and never crashes it; the only trace is
 * `console.error` (D-10: failure degrades to absence, no user-visible string).
 */

import {
  Component,
  Suspense,
  lazy,
  useMemo,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from "react";

import type { FrontendModuleEntry, FrontendSlot, FrontendSlotProps } from "@simmetric-chat/shared";

import {
  cachePluginComponent,
  cachePluginModule,
  clearPluginModuleCache,
  getCachedPluginComponent,
  getCachedPluginModule,
  type PluginModuleLoader,
  type PluginModuleShape,
} from "@/lib/plugin-module-cache";

/**
 * Import a chunk at most once per URL.
 *
 * `@vite-ignore` is load-bearing: the URL is runtime data (it comes from the
 * server-filtered manifest), so the bundler must not try to resolve it.
 */
export function importPluginModule(moduleUrl: string): Promise<PluginModuleShape> {
  const cached = getCachedPluginModule(moduleUrl);
  if (cached) return cached;
  const pending = import(/* @vite-ignore */ moduleUrl) as Promise<PluginModuleShape>;
  cachePluginModule(moduleUrl, pending);
  return pending;
}

/**
 * Normalize a chunk's exports to one component. The sibling build emits a
 * `default` export; a hand-built chunk may export `Entry`. Anything else is a
 * failure — never a silent empty panel.
 */
export function resolvePluginComponent(
  loaded: PluginModuleShape,
): ComponentType<Record<string, never>> | null {
  for (const candidate of [loaded.default, loaded["Entry"]]) {
    if (typeof candidate === "function") {
      return candidate as ComponentType<Record<string, never>>;
    }
  }
  return null;
}

function createLazyComponent(
  moduleUrl: string,
  loader: PluginModuleLoader,
): LazyExoticComponent<ComponentType<Record<string, never>>> {
  return lazy(async () => {
    try {
      const loaded = await loader(moduleUrl);
      const component = resolvePluginComponent(loaded);
      if (component === null) {
        throw new Error(`plugin module "${moduleUrl}" exports no component`);
      }
      return { default: component };
    } catch (error) {
      // A rejected promise / `React.lazy` is permanent for the session unless
      // it is evicted: drop both entries so the next mount (after a reset and
      // a fresh asset cookie) imports the chunk again instead of replaying the
      // cached rejection.
      clearPluginModuleCache(moduleUrl);
      throw error;
    }
  });
}

export interface PluginEntryBoundaryProps {
  onFail: () => void;
  children: ReactNode;
}

/** Renders nothing after a plugin component throws; reports the failure. */
export class PluginEntryBoundary extends Component<
  PluginEntryBoundaryProps,
  { failed: boolean }
> {
  constructor(props: PluginEntryBoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      "[PluginFrontendEntry] plugin module failed:",
      error.message,
      info.componentStack,
    );
    this.props.onFail();
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Props for one declared UI unit.
 *
 * `S` defaults to the whole slot union, so a caller that does not narrow keeps
 * compiling. A slot-aware caller passes the literal slot through its
 * partition's entry type and gets the exact `FrontendSlotProps[S]` shape.
 */
export interface PluginFrontendEntryProps<S extends FrontendSlot = FrontendSlot> {
  entry: FrontendModuleEntry & { slot: S };
  /** Per-slot props handed to the unit at render time (never cached). */
  props?: FrontendSlotProps[S];
  /** Called with the entry id when the module cannot be imported/rendered. */
  onFail?: (id: string) => void;
  /** Test seam: override the dynamic import. Production uses the native one. */
  loader?: PluginModuleLoader;
}

/**
 * Render one declared UI unit behind a `Suspense` boundary that renders `null`
 * while the chunk imports (no skeleton) and an error boundary that degrades to
 * nothing on failure.
 */
export default function PluginFrontendEntry<S extends FrontendSlot = FrontendSlot>({
  entry,
  props,
  onFail,
  loader = importPluginModule,
}: PluginFrontendEntryProps<S>) {
  const LazyModule = useMemo(() => {
    const cached = getCachedPluginComponent<
      LazyExoticComponent<ComponentType<Record<string, never>>>
    >(entry.moduleUrl);
    if (cached) return cached;
    const created = createLazyComponent(entry.moduleUrl, loader);
    cachePluginComponent(entry.moduleUrl, created);
    return created;
  }, [entry.moduleUrl, loader]);

  // Props live at render, NEVER in `componentCache`: the cache is keyed by
  // moduleUrl and shared across entries, so baking props into the lazy
  // component would hand the first entry's props to every sibling.
  const Entry = LazyModule as unknown as ComponentType<FrontendSlotProps[S]>;
  const handleFail = () => onFail?.(entry.id);

  return (
    <PluginEntryBoundary onFail={handleFail}>
      <Suspense fallback={null}>
        {props !== undefined ? <Entry {...props} /> : <LazyModule />}
      </Suspense>
    </PluginEntryBoundary>
  );
}

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, PLG-06) — the SSR-safe registry of the optional plugin
 * frontend manifest.
 *
 * The manifest is unobtainable during SSR (`getToken()` returns `null` on the
 * server), so a React context cannot seed it without a hydration mismatch.
 * The store is therefore framework-free — the same shape as `lib/auth-token.ts`
 * — and `hooks/use-plugin-manifest.ts` subscribes React to it through
 * `useSyncExternalStore`. `getServerManifestSnapshot()` returns the SAME frozen
 * `UNKNOWN` object on every call, so SSR and the first client render produce
 * byte-identical output (Community and Enterprise alike).
 *
 * Three states:
 *  - `unknown` — not fetched yet (no token, or still in flight);
 *  - `absent`  — the endpoint answered but carries no usable `frontend` block
 *                (Community: the route 404s), or the request/parse failed;
 *  - `ready`   — a validated manifest, partitioned by slot.
 *
 * A plugin chunk that fails to import or render is folded into `failedIds` on a
 * NEW snapshot object (failure degrades to absence, D-10). Because the
 * partition reads the failure set FROM the snapshot argument, the new identity
 * is what makes every memoized consumer recompute.
 */

import type {
  FrontendModuleEntry,
  FrontendSlot,
  PluginFrontendManifest,
} from "@simmetric-chat/shared";
// Runtime value: the source subpath, never the barrel (Phase 240 D-04a/D-08).
import { parsePluginFrontendManifest } from "@simmetric-chat/shared/schemas/plugin.schema";

import { apiGet } from "@/lib/api";
import { getToken } from "@/lib/auth-token";
import { clearPluginModuleCache } from "@/lib/plugin-module-cache";

type Listener = () => void;

/** Shared frozen empty failure set — the same reference in every empty state. */
const EMPTY_FAILED: ReadonlySet<string> = new Set<string>();

export type ManifestSnapshot =
  | { status: "unknown"; failedIds: ReadonlySet<string> }
  | { status: "absent"; failedIds: ReadonlySet<string> }
  | { status: "ready"; manifest: PluginFrontendManifest; failedIds: ReadonlySet<string> };

const UNKNOWN: ManifestSnapshot = Object.freeze({
  status: "unknown" as const,
  failedIds: EMPTY_FAILED,
});

const listeners = new Set<Listener>();

let snapshot: ManifestSnapshot = UNKNOWN;

/**
 * Bumped by `resetManifest()`. A fetch that settles after a logout must not
 * resurrect a `ready` snapshot — the captured generation no longer matches.
 */
let generation = 0;

/** One fetch at a time: every concurrent caller shares this promise. */
let inFlight: Promise<void> | null = null;

function notify(): void {
  // Iterate over a snapshot: a subscriber added during this pass must not
  // receive the notification it was not registered for.
  for (const listener of Array.from(listeners)) listener();
}

/** The current snapshot. Never a fresh object — identity is the change signal. */
export function getManifestSnapshot(): ManifestSnapshot {
  return snapshot;
}

/**
 * The server snapshot of `useSyncExternalStore`. The SAME frozen object on
 * every call, so hydration cannot loop and SSR HTML is installation-agnostic.
 */
export function getServerManifestSnapshot(): ManifestSnapshot {
  return UNKNOWN;
}

export function subscribeManifest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Logout (or a manual reset): back to `unknown`, failure set and chunk caches
 * cleared. Evicting the imported chunks is what lets a re-login (with a fresh
 * asset cookie) re-attempt a chunk whose import failed earlier in the session.
 */
export function resetManifest(): void {
  generation += 1;
  inFlight = null;
  clearPluginModuleCache();
  if (snapshot.status === "unknown" && snapshot.failedIds.size === 0) return;
  snapshot = UNKNOWN;
  notify();
}

/**
 * Remove an entry from every slot after its chunk failed to import or render.
 * Idempotent, and always a NEW snapshot object — that identity change is what
 * `useSyncExternalStore` observes.
 */
export function markPluginEntryFailed(id: string): void {
  if (snapshot.failedIds.has(id)) return;
  const failedIds = new Set(snapshot.failedIds);
  failedIds.add(id);
  snapshot = { ...snapshot, failedIds };
  notify();
}

/**
 * Fetch the optional manifest once, when a token exists.
 *
 * - no token, or a state other than `unknown` → no request, no notify;
 * - a defined `frontend` block → `ready`; a missing/invalid one → `absent`;
 * - a 404 / network / parse failure → `absent`, no retry (absence is the
 *   expected Community answer, not an error);
 * - the failure set survives every transition;
 * - a second concurrent call shares the in-flight promise.
 */
async function runManifestFetch(startedAt: number): Promise<void> {
  try {
    const raw = await apiGet<{ frontend?: unknown }>("/enterprise/modules");
    // A logout during the request must not be overwritten by a late answer:
    // discard the superseded response BEFORE touching any state.
    if (startedAt !== generation) return;
    const manifest = parsePluginFrontendManifest(raw.frontend);
    // A defined manifest with an EMPTY modules array is `ready` (no merge):
    // only an absent/invalid block is `absent`.
    snapshot = manifest
      ? { status: "ready", manifest, failedIds: snapshot.failedIds }
      : { status: "absent", failedIds: snapshot.failedIds };
  } catch {
    if (startedAt !== generation) return;
    snapshot = { status: "absent", failedIds: snapshot.failedIds };
  }
  notify();
}

export function ensureManifestFetched(): Promise<void> {
  if (snapshot.status !== "unknown" || getToken() === null) return Promise.resolve();
  if (inFlight) return inFlight;

  // Clear the reference only when it still points at THIS fetch: a reset (or a
  // newer fetch that started after it) must not be clobbered by a stale settle.
  const pending = runManifestFetch(generation).finally(() => {
    if (inFlight === pending) inFlight = null;
  });
  inFlight = pending;
  return pending;
}

/** A group whose entries are known to sit on one literal slot. */
type SlotGroup<S extends FrontendSlot> = readonly (FrontendModuleEntry & { slot: S })[];

/** The frozen community view — the same reference on every call. */
const EMPTY: readonly FrontendModuleEntry[] = Object.freeze([]);

function emptyGroup<S extends FrontendSlot>(): SlotGroup<S> {
  return EMPTY as unknown as SlotGroup<S>;
}

/** Ascending `order`, ties broken by `id` — the server's aggregate ordering. */
function sortEntries<T extends FrontendModuleEntry>(entries: readonly T[]): T[] {
  return entries
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function isSlot<S extends FrontendSlot>(
  entry: FrontendModuleEntry,
  slot: S,
): entry is FrontendModuleEntry & { slot: S } {
  return entry.slot === slot;
}

function bucket<S extends FrontendSlot>(
  entries: readonly FrontendModuleEntry[],
  slot: S,
): SlotGroup<S> {
  const matching: Array<FrontendModuleEntry & { slot: S }> = [];
  for (const entry of entries) if (isSlot(entry, slot)) matching.push(entry);
  return matching.length === 0 ? emptyGroup<S>() : sortEntries(matching);
}

/** The partitioned view every consumer renders from. */
export interface PluginManifestView {
  status: ManifestSnapshot["status"];
  routes: SlotGroup<"app.route">;
  settingsSections: SlotGroup<"settings.section">;
  settingsSubsections: SlotGroup<"settings.subsection">;
  adminNav: SlotGroup<"admin.nav">;
}

/**
 * Partition a snapshot by slot, dropping any entry whose chunk already failed.
 * The failure set is read from the ARGUMENT (never a module-level variable), so
 * the result depends on the snapshot identity and a memo recomputes.
 */
export function partitionManifest(snapshot: ManifestSnapshot): PluginManifestView {
  if (snapshot.status !== "ready") {
    return {
      status: snapshot.status,
      routes: emptyGroup<"app.route">(),
      settingsSections: emptyGroup<"settings.section">(),
      settingsSubsections: emptyGroup<"settings.subsection">(),
      adminNav: emptyGroup<"admin.nav">(),
    };
  }

  const entries = snapshot.manifest.modules.filter((entry) => !snapshot.failedIds.has(entry.id));

  return {
    status: "ready",
    routes: bucket(entries, "app.route"),
    settingsSections: bucket(entries, "settings.section"),
    settingsSubsections: bucket(entries, "settings.subsection"),
    adminNav: bucket(entries, "admin.nav"),
  };
}

/**
 * Exactly one trailing slash is redundant: `/sso/` addresses `/sso`, while `/`
 * stays `/`. Both sides are normalized so a plugin-declared trailing slash
 * cannot make a reachable route unreachable.
 */
function normalizePath(pathname: string): string {
  if (pathname.length > 1) {
    const trimmed = pathname.replace(/\/+$/, "");
    return trimmed === "" ? "/" : trimmed;
  }
  return pathname;
}

/** Exact match of a pathname against an `app.route` entry's `routePath`. */
export function findRouteEntry(
  routes: readonly FrontendModuleEntry[],
  pathname: string,
): FrontendModuleEntry | undefined {
  const normalized = normalizePath(pathname);
  return routes.find(
    (entry) => entry.routePath !== undefined && normalizePath(entry.routePath) === normalized,
  );
}

/**
 * Structural view of a settings registry row — deliberately import-free (no
 * React, no store, no `settings-sections` import) so the merge stays a pure
 * function any test can run.
 */
interface SettingsItemLike {
  slug: string;
  labelKey: string;
  descriptionKey: string;
}

export interface SettingsGroupLike {
  titleKey: string;
  items: readonly SettingsItemLike[];
}

type MergedSettingsItem = {
  slug: string;
  labelKey?: string;
  descriptionKey?: string;
  /** Present when the row is (or hosts) a plugin settings section. */
  pluginEntry?: FrontendModuleEntry;
};

export interface MergedSettingsGroup {
  titleKey: string;
  items: MergedSettingsItem[];
}

/**
 * Merge the plugin `settings.section` entries into the static settings rail.
 *
 * A plugin settings panel is addressed by its `slotParent` (the community
 * section whose body it replaces — `connettori`, `backup`, …), so an entry
 * whose parent row already exists must NOT add a second rail row: it attaches
 * as that row's `pluginEntry`. An entry with an unknown parent is appended to
 * the last group, sorted by `order` then `id`. No group is ever created, and a
 * slug that already exists is never duplicated.
 */
export function mergeSettingsGroups(
  groups: readonly SettingsGroupLike[],
  entries: readonly FrontendModuleEntry[],
): MergedSettingsGroup[] {
  const result: MergedSettingsGroup[] = groups.map((group) => ({
    titleKey: group.titleKey,
    items: group.items.map((item) => ({ ...item })),
  }));
  if (result.length === 0) return result;

  const existing = new Set<string>();
  for (const group of result) for (const item of group.items) existing.add(item.slug);

  const pending = sortEntries(entries.filter((entry) => entry.slot === "settings.section"));

  for (const entry of pending) {
    const parent = entry.slotParent;
    if (parent !== undefined) {
      let attached = false;
      for (const group of result) {
        for (let index = 0; index < group.items.length; index += 1) {
          const item = group.items[index];
          if (item === undefined || item.slug !== parent) continue;
          // The row already exists; it becomes the plugin panel's body host.
          if (item.pluginEntry === undefined) item.pluginEntry = entry;
          attached = true;
          break;
        }
        if (attached) break;
      }
      if (attached) continue;
    }

    // No parent row: append to the last group. Never create a group.
    if (existing.has(entry.id)) continue;
    const last = result[result.length - 1];
    if (last === undefined) continue;
    last.items.push({ slug: entry.id, pluginEntry: entry });
    existing.add(entry.id);
  }

  return result;
}

/**
 * Resolve the plugin entry that owns a settings host.
 *
 * A host is attached by `slotParent` — the community slug whose page body the
 * entry replaces (`connettori`, `prezzi-saas`, …). Both settings slots are
 * searched, so a `settings.subsection` entry attaches to a leaf host exactly
 * like a `settings.section` one (the SaaS sibling registers the former). When
 * no entry names the slug as its parent, an `id` match is the fallback: a
 * plugin-only `settings.section` is addressed by its own id. First by `order`,
 * then `id` — the server's aggregate ordering.
 */
export function findSettingsHostEntry(
  view: Pick<PluginManifestView, "settingsSections" | "settingsSubsections">,
  slug: string,
): FrontendModuleEntry | undefined {
  const candidates = [...view.settingsSections, ...view.settingsSubsections];
  const byParent = candidates.filter((entry) => entry.slotParent === slug);
  const pool = byParent.length > 0 ? byParent : candidates.filter((entry) => entry.id === slug);
  return sortEntries(pool)[0];
}

export interface ToolItemLike {
  slug: string;
}

export interface ToolSectionLike<T extends ToolItemLike> {
  labelKey: string;
  items: readonly T[];
}

/** A plugin `admin.nav` card merged into the Strumenti grid. */
export interface PluginToolItem {
  slug: string;
  pluginEntry: FrontendModuleEntry;
}

export interface MergedToolSection<T extends ToolItemLike> {
  labelKey: string;
  items: Array<T | PluginToolItem>;
}

/** The group that owns the plugin nav voices (UI-SPEC §5). */
export const TOOLS_SISTEMA_KEY = "tools.section.sistema";

/**
 * Append `admin.nav` entries to the "Sistema" tool group, ordered by `order`
 * then `id`. The entry is a nav-only link: no chunk is imported for it. When
 * the group is absent it is created (the only group the merge may create — its
 * key is core-owned, never plugin-supplied).
 */
export function mergeToolsSections<T extends ToolItemLike>(
  sections: readonly ToolSectionLike<T>[],
  entries: readonly FrontendModuleEntry[],
): MergedToolSection<T>[] {
  const result: MergedToolSection<T>[] = sections.map((section) => ({
    labelKey: section.labelKey,
    items: section.items.slice(),
  }));

  const navEntries = sortEntries(entries.filter((entry) => entry.slot === "admin.nav"));
  if (navEntries.length === 0) return result;

  let target = result.find((section) => section.labelKey === TOOLS_SISTEMA_KEY);
  if (target === undefined) {
    target = { labelKey: TOOLS_SISTEMA_KEY, items: [] };
    result.push(target);
  }
  for (const entry of navEntries) {
    if (target.items.some((item) => item.slug === entry.id)) continue;
    target.items.push({ slug: entry.id, pluginEntry: entry });
  }

  return result;
}

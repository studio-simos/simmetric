// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import * as api from "@/lib/api";
import {
  ensureManifestFetched,
  findRouteEntry,
  getManifestSnapshot,
  getServerManifestSnapshot,
  markPluginEntryFailed,
  mergeSettingsGroups,
  mergeToolsSections,
  partitionManifest,
  resetManifest,
  subscribeManifest,
  TOOLS_SISTEMA_KEY,
} from "@/lib/plugin-manifest";
import { settingsGroups } from "@/lib/settings-sections";

const VALID_SSO_ENTRY = {
  id: "sso-settings-panel",
  pluginId: "enterprise",
  slot: "app.route",
  moduleUrl: "/api/plugin-assets/enterprise/sso-settings-panel.js",
  routePath: "/sso",
  order: 10,
};

/** Invalid slot — the shared parser must drop THIS entry and keep its sibling. */
const MALFORMED_ENTRY = {
  id: "broken-entry",
  pluginId: "enterprise",
  slot: "not-a-real-slot",
  moduleUrl: "/api/plugin-assets/enterprise/broken-entry.js",
};

const ASSETS_BASE = "/api/plugin-assets/enterprise";

const CONNECTORS_ENTRY: FrontendModuleEntry = {
  id: "connectors-panel",
  pluginId: "enterprise",
  slot: "settings.section",
  slotParent: "connettori",
  moduleUrl: `${ASSETS_BASE}/connectors-panel.js`,
  order: 10,
};

const BRANDING_ENTRY: FrontendModuleEntry = {
  id: "branding-panel",
  pluginId: "enterprise",
  slot: "settings.subsection",
  slotParent: "aspetto",
  moduleUrl: `${ASSETS_BASE}/branding-panel.js`,
  order: 10,
};

const EVENT_LOG_NAV_ENTRY: FrontendModuleEntry = {
  id: "event-log-admin-nav",
  pluginId: "enterprise",
  slot: "admin.nav",
  moduleUrl: `${ASSETS_BASE}/event-log-page.js`,
  routePath: "/event-log",
  order: 20,
};

function withToken(): void {
  localStorage.setItem("token", "test-token");
}

function countSettingsRows(): number {
  return settingsGroups.reduce((total, group) => total + group.items.length, 0);
}

beforeEach(() => {
  localStorage.clear();
  resetManifest();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("plugin-manifest SSR identity", () => {
  it("returns the same frozen UNKNOWN object for every server snapshot", () => {
    expect(getServerManifestSnapshot()).toBe(getServerManifestSnapshot());
    expect(getServerManifestSnapshot()).toBe(getManifestSnapshot());
    expect(getServerManifestSnapshot().status).toBe("unknown");
  });

  it("partitions the UNKNOWN snapshot into the shared frozen empty groups", () => {
    const snapshot = getManifestSnapshot();
    const view = partitionManifest(snapshot);
    expect(view.status).toBe("unknown");
    expect(view.routes).toHaveLength(0);
    expect(view.settingsSections).toHaveLength(0);
    // The frozen community view: the SAME empty array identity every call.
    expect(partitionManifest(snapshot).routes).toBe(view.routes);
    expect(partitionManifest(snapshot).settingsSections).toBe(view.settingsSections);
  });
});

describe("ensureManifestFetched", () => {
  it("does not fetch and stays unknown without a token", async () => {
    const spy = vi.spyOn(api, "apiGet");

    await ensureManifestFetched();

    expect(spy).not.toHaveBeenCalled();
    expect(getManifestSnapshot().status).toBe("unknown");
  });

  it("maps a rejected request (404) to absent", async () => {
    withToken();
    vi.spyOn(api, "apiGet").mockRejectedValue(new api.ApiError(404, "Not Found"));

    await ensureManifestFetched();

    expect(getManifestSnapshot().status).toBe("absent");
  });

  it("maps a response without a frontend block to absent", async () => {
    withToken();
    vi.spyOn(api, "apiGet").mockResolvedValue({ modules: [] });

    await ensureManifestFetched();

    expect(getManifestSnapshot().status).toBe("absent");
  });

  it("keeps the two empty edges distinct: absent block vs empty modules", async () => {
    withToken();
    const spy = vi.spyOn(api, "apiGet");

    spy.mockResolvedValueOnce({ modules: [], frontend: undefined });
    await ensureManifestFetched();
    expect(getManifestSnapshot().status).toBe("absent");

    resetManifest();
    spy.mockResolvedValueOnce({
      modules: [],
      frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules: [] },
    });
    await ensureManifestFetched();

    const snapshot = getManifestSnapshot();
    expect(snapshot.status).toBe("ready");
    const view = partitionManifest(snapshot);
    expect(view.routes).toHaveLength(0);
    // The frozen community view: the SAME empty array identity every call.
    expect(view.settingsSections).toBe(partitionManifest(snapshot).settingsSections);
  });

  it("drops a malformed entry while its valid sibling survives", async () => {
    withToken();
    vi.spyOn(api, "apiGet").mockResolvedValue({
      modules: [],
      frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules: [VALID_SSO_ENTRY, MALFORMED_ENTRY] },
    });

    // Anti-vacuity: the fixture really carries two entries before the parse.
    expect([VALID_SSO_ENTRY, MALFORMED_ENTRY]).toHaveLength(2);

    await ensureManifestFetched();

    const snapshot = getManifestSnapshot();
    expect(snapshot.status).toBe("ready");
    if (snapshot.status !== "ready") return;
    expect(snapshot.manifest.modules).toHaveLength(1);
    expect(snapshot.manifest.modules[0]?.id).toBe("sso-settings-panel");

    const view = partitionManifest(snapshot);
    expect(view.routes).toHaveLength(1);
    expect(view.routes[0]?.id).toBe("sso-settings-panel");
  });

  it("notifies subscribers once after a transition", async () => {
    withToken();
    vi.spyOn(api, "apiGet").mockResolvedValue({ frontend: undefined });
    const listener = vi.fn();
    const unsubscribe = subscribeManifest(listener);

    await ensureManifestFetched();
    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("shares one request between concurrent callers", async () => {
    withToken();
    let release: (value: { frontend?: unknown }) => void = () => {};
    const gate = new Promise<{ frontend?: unknown }>((resolve) => {
      release = resolve;
    });
    const spy = vi.spyOn(api, "apiGet").mockImplementation(() => gate as never);

    const first = ensureManifestFetched();
    const second = ensureManifestFetched();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);

    release({ frontend: undefined });
    await first;
    expect(getManifestSnapshot().status).toBe("absent");
  });

  it("discards a response that settles after a reset and fetches again next session", async () => {
    withToken();
    let releaseStale: (value: { frontend?: unknown }) => void = () => {};
    const staleGate = new Promise<{ frontend?: unknown }>((resolve) => {
      releaseStale = resolve;
    });
    const spy = vi.spyOn(api, "apiGet").mockImplementationOnce(() => staleGate as never);

    const stale = ensureManifestFetched();
    resetManifest();

    releaseStale({
      frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules: [VALID_SSO_ENTRY] },
    });
    await stale;

    // The late answer must not resurrect a snapshot the reset already dropped.
    expect(getManifestSnapshot().status).toBe("unknown");
    expect(partitionManifest(getManifestSnapshot()).routes).toHaveLength(0);

    // A new session fetches again instead of replaying the previous one.
    spy.mockResolvedValueOnce({
      frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules: [VALID_SSO_ENTRY] },
    });
    await ensureManifestFetched();

    expect(spy).toHaveBeenCalledTimes(2);
    expect(getManifestSnapshot().status).toBe("ready");
  });

  it("keeps a newer in-flight fetch when a superseded one settles later", async () => {
    withToken();
    const gates: Array<(value: { frontend?: unknown }) => void> = [];
    const spy = vi.spyOn(api, "apiGet").mockImplementation(
      () =>
        new Promise<{ frontend?: unknown }>((resolve) => {
          gates.push(resolve);
        }) as never,
    );

    const stale = ensureManifestFetched();
    resetManifest();
    const fresh = ensureManifestFetched();
    expect(spy).toHaveBeenCalledTimes(2);

    // The old fetch settles first; the reference to the new one must survive.
    gates[0]?.({ frontend: undefined });
    await stale;
    expect(ensureManifestFetched()).toBe(fresh);
    expect(spy).toHaveBeenCalledTimes(2);

    gates[1]?.({ frontend: undefined });
    await fresh;
    expect(getManifestSnapshot().status).toBe("absent");
  });
});

describe("markPluginEntryFailed", () => {
  async function readySnapshot(): Promise<void> {
    withToken();
    vi.spyOn(api, "apiGet").mockResolvedValue({
      frontend: {
        seamVersion: 1,
        assetsBase: ASSETS_BASE,
        modules: [VALID_SSO_ENTRY, CONNECTORS_ENTRY, BRANDING_ENTRY, EVENT_LOG_NAV_ENTRY],
      },
    });
    await ensureManifestFetched();
    vi.restoreAllMocks();
  }

  it("removes the entry from every bucket and replaces the snapshot identity", async () => {
    await readySnapshot();
    const before = getManifestSnapshot();
    const listener = vi.fn();
    const unsubscribe = subscribeManifest(listener);

    markPluginEntryFailed("sso-settings-panel");
    const after = getManifestSnapshot();
    unsubscribe();

    expect(after).not.toBe(before);
    expect(listener).toHaveBeenCalledTimes(1);

    const view = partitionManifest(after);
    expect(view.routes).toHaveLength(0);
    expect(view.settingsSections.map((entry) => entry.id)).not.toContain("sso-settings-panel");
    expect(view.settingsSubsections.map((entry) => entry.id)).not.toContain("sso-settings-panel");
    expect(view.adminNav.map((entry) => entry.id)).not.toContain("sso-settings-panel");
  });

  it("is idempotent: a duplicate id notifies once and keeps the same identity", async () => {
    await readySnapshot();
    const listener = vi.fn();
    const unsubscribe = subscribeManifest(listener);

    markPluginEntryFailed("connectors-panel");
    const first = getManifestSnapshot();
    markPluginEntryFailed("connectors-panel");

    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(getManifestSnapshot()).toBe(first);
    expect(partitionManifest(first).settingsSections).toHaveLength(0);
  });

  it("does not notify a subscriber added during the same iteration", async () => {
    await readySnapshot();
    const late = vi.fn();
    let lateUnsubscribe: (() => void) | undefined;
    const early = vi.fn(() => {
      lateUnsubscribe = subscribeManifest(late);
    });
    const unsubscribe = subscribeManifest(early);

    markPluginEntryFailed("event-log-admin-nav");

    unsubscribe();
    lateUnsubscribe?.();

    expect(early).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();
  });
});

describe("resetManifest", () => {
  it("returns to unknown and clears the failure set", async () => {
    withToken();
    vi.spyOn(api, "apiGet").mockResolvedValue({
      frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules: [CONNECTORS_ENTRY] },
    });
    await ensureManifestFetched();
    markPluginEntryFailed(CONNECTORS_ENTRY.id);
    expect(getManifestSnapshot().failedIds.size).toBe(1);

    resetManifest();

    expect(getManifestSnapshot()).toBe(getServerManifestSnapshot());
    expect(getManifestSnapshot().failedIds.size).toBe(0);
    expect(partitionManifest(getManifestSnapshot()).settingsSections).toHaveLength(0);
  });

  it("restores a failed entry only after a new manifest is fetched", async () => {
    withToken();
    vi.spyOn(api, "apiGet").mockResolvedValue({
      frontend: { seamVersion: 1, assetsBase: ASSETS_BASE, modules: [CONNECTORS_ENTRY] },
    });
    await ensureManifestFetched();
    markPluginEntryFailed(CONNECTORS_ENTRY.id);
    expect(partitionManifest(getManifestSnapshot()).settingsSections).toHaveLength(0);

    // The unknown/absent state carries no entries at all.
    resetManifest();
    expect(partitionManifest(getManifestSnapshot()).settingsSections).toHaveLength(0);

    await ensureManifestFetched();
    expect(partitionManifest(getManifestSnapshot()).settingsSections).toHaveLength(1);
  });

  it("is a no-op when already unknown", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeManifest(listener);

    resetManifest();

    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("findRouteEntry", () => {
  const routes = [VALID_SSO_ENTRY as FrontendModuleEntry];

  it("matches the exact path", () => {
    expect(findRouteEntry(routes, "/sso")?.id).toBe("sso-settings-panel");
  });

  it("normalizes a single trailing slash", () => {
    expect(findRouteEntry(routes, "/sso/")?.id).toBe("sso-settings-panel");
  });

  it("rejects a prefix that is not the exact path", () => {
    expect(findRouteEntry(routes, "/ssox")).toBeUndefined();
  });
});

describe("mergeSettingsGroups", () => {
  it("attaches an entry to its existing community parent without a second row", () => {
    const before = countSettingsRows();

    const merged = mergeSettingsGroups(settingsGroups, [CONNECTORS_ENTRY]);
    const rows = merged.flatMap((group) => group.items);

    expect(rows).toHaveLength(before);
    expect(rows.filter((row) => row.slug === "connettori")).toHaveLength(1);
    expect(rows.find((row) => row.slug === "connettori")?.pluginEntry?.id).toBe(
      "connectors-panel",
    );
  });

  it("appends an entry with an unknown parent to the last group", () => {
    const orphan: FrontendModuleEntry = {
      ...CONNECTORS_ENTRY,
      id: "nuova-sezione",
      slotParent: "sezione-inesistente",
    };

    const merged = mergeSettingsGroups(settingsGroups, [orphan]);
    const last = merged[merged.length - 1];
    const tail = last?.items[last.items.length - 1];

    expect(merged).toHaveLength(settingsGroups.length);
    expect(tail?.slug).toBe("nuova-sezione");
    expect(tail?.pluginEntry?.id).toBe("nuova-sezione");
  });

  it("sorts appended siblings by order then id", () => {
    const late: FrontendModuleEntry = {
      ...CONNECTORS_ENTRY,
      id: "zeta-section",
      slotParent: "sezione-inesistente",
      order: 20,
    };
    const early: FrontendModuleEntry = {
      ...CONNECTORS_ENTRY,
      id: "alpha-section",
      slotParent: "sezione-inesistente",
      order: 10,
    };

    const merged = mergeSettingsGroups(settingsGroups, [late, early]);
    const last = merged[merged.length - 1];
    const appended = last?.items.slice(-2).map((item) => item.slug);

    expect(appended).toEqual(["alpha-section", "zeta-section"]);
  });

  it("never adds a second row for an existing slug", () => {
    const duplicate = { ...CONNECTORS_ENTRY, slotParent: "sezione-inesistente" };

    const merged = mergeSettingsGroups(settingsGroups, [duplicate, duplicate]);
    const rows = merged.flatMap((group) => group.items);

    expect(rows.filter((row) => row.slug === "connectors-panel")).toHaveLength(1);
  });

  it("ignores settings.subsection entries", () => {
    const before = countSettingsRows();
    const merged = mergeSettingsGroups(settingsGroups, [BRANDING_ENTRY]);
    const rows = merged.flatMap((group) => group.items);

    expect(rows).toHaveLength(before);
    expect(rows.some((row) => row.pluginEntry?.id === "branding-panel")).toBe(false);
  });

  it("returns a deep-equal copy of the registry with zero entries", () => {
    expect(mergeSettingsGroups(settingsGroups, [])).toEqual(settingsGroups);
  });
});

describe("mergeToolsSections", () => {
  const sections = [
    {
      labelKey: "tools.section.piattaforma",
      items: [{ slug: "plugin" }],
    },
  ];

  it("appends admin.nav entries to the Sistema group", () => {
    const merged = mergeToolsSections(
      [{ labelKey: TOOLS_SISTEMA_KEY, items: [{ slug: "impostazioni" }] }],
      [EVENT_LOG_NAV_ENTRY],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]?.items.map((item) => item.slug)).toEqual([
      "impostazioni",
      "event-log-admin-nav",
    ]);
  });

  it("creates the Sistema group when it is absent", () => {
    const merged = mergeToolsSections(sections, [EVENT_LOG_NAV_ENTRY]);
    const sistema = merged.find((section) => section.labelKey === TOOLS_SISTEMA_KEY);

    expect(sistema?.items).toHaveLength(1);
    expect(sistema?.items[0]).toMatchObject({ slug: "event-log-admin-nav" });
  });

  it("returns the sections unchanged when there is no admin.nav entry", () => {
    expect(mergeToolsSections(sections, [])).toEqual(sections);
  });
});

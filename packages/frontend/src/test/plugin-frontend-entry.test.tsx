// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen, waitFor } from "@testing-library/react";
import { Puzzle, Shield } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FrontendModuleEntry } from "@simmetric-chat/shared";

import PluginFrontendEntry, {
  PluginEntryBoundary,
  importPluginModule,
  resolvePluginComponent,
} from "@/components/plugin/plugin-frontend-entry";
import { PLUGIN_ICONS, resolvePluginLabel, type PluginLabelSource } from "@/lib/plugin-icons";
import { resetManifest } from "@/lib/plugin-manifest";
import { getPluginModuleCacheSize } from "@/lib/plugin-module-cache";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeEntry(id: string, moduleUrl: string): FrontendModuleEntry {
  return {
    id,
    pluginId: "enterprise",
    slot: "app.route",
    moduleUrl,
    routePath: `/${id}`,
    order: 10,
  };
}

/** A component that always throws during render. */
function Boom(): never {
  throw new Error("boom");
}

describe("PluginEntryBoundary", () => {
  it("calls onFail once and renders nothing after a child throws", () => {
    const onFail = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { container } = render(
      <PluginEntryBoundary onFail={onFail}>
        <Boom />
      </PluginEntryBoundary>,
    );

    expect(onFail).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(consoleError).toHaveBeenCalled();
  });
});

describe("resolvePluginLabel", () => {
  const source: PluginLabelSource = {
    exists: (key) => key === "settings.known",
    t: (key, locale) => `${key}:${locale}`,
  };

  function entryWith(overrides: Partial<FrontendModuleEntry>): FrontendModuleEntry {
    return { ...makeEntry("label-entry", "/assets/label-entry.js"), ...overrides };
  }

  it("prefers a core-known labelKey", () => {
    const entry = entryWith({ labelKey: "settings.known", labels: { it: "Connettori" } });
    expect(resolvePluginLabel(entry, "it", source)).toBe("settings.known:it");
  });

  it("ignores a labelKey the core catalogue does not have", () => {
    const entry = entryWith({ labelKey: "plugin.unknown", labels: { it: "Connettori" } });
    expect(resolvePluginLabel(entry, "it", source)).toBe("Connettori");
  });

  it("falls back to labels.en when the current locale is missing", () => {
    const entry = entryWith({ labels: { it: "Connettori", en: "Connectors" } });
    expect(resolvePluginLabel(entry, "de", source)).toBe("Connectors");
  });

  it("falls back to the entry id", () => {
    expect(resolvePluginLabel(entryWith({}), "it", source)).toBe("label-entry");
  });
});

describe("PLUGIN_ICONS", () => {
  it("maps the core-known ids the enterprise plugin uses", () => {
    expect(PLUGIN_ICONS["shield"]).toBe(Shield);
    expect(PLUGIN_ICONS["puzzle"]).toBe(Puzzle);
  });

  it("leaves an unknown id undefined so consumers fall back to Puzzle", () => {
    const resolved = PLUGIN_ICONS["not-a-known-icon"] ?? Puzzle;
    expect(resolved).toBe(Puzzle);
  });
});

describe("resolvePluginComponent", () => {
  it("accepts a default export", () => {
    const Component = () => null;
    expect(resolvePluginComponent({ default: Component })).toBe(Component);
  });

  it("accepts a named Entry export", () => {
    const Component = () => null;
    expect(resolvePluginComponent({ Entry: Component })).toBe(Component);
  });

  it("rejects a module with no component", () => {
    expect(resolvePluginComponent({})).toBeNull();
    expect(resolvePluginComponent({ default: "not a component" })).toBeNull();
  });
});

describe("importPluginModule", () => {
  it("imports a URL at most once and caches the same promise", async () => {
    const url = "/plugin-assets/__never-resolves__.js";
    const sizeBefore = getPluginModuleCacheSize();

    const first = importPluginModule(url);
    const second = importPluginModule(url);

    expect(second).toBe(first);
    expect(getPluginModuleCacheSize()).toBe(sizeBefore + 1);

    await expect(first).rejects.toBeDefined();
  });
});

describe("PluginFrontendEntry", () => {
  it("mounts a lazily imported chunk", async () => {
    const entry = makeEntry("lazy-entry", "/plugin-assets/lazy-entry.js");
    const loader = vi.fn(async () => ({
      default: () => <div data-testid="plugin-body">plugin</div>,
    }));

    render(<PluginFrontendEntry entry={entry} loader={loader} />);

    expect(await screen.findByTestId("plugin-body")).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("imports a shared chunk once for two renders of the same URL", async () => {
    const first = makeEntry("shared-entry-a", "/plugin-assets/shared-entry.js");
    const second = makeEntry("shared-entry-b", "/plugin-assets/shared-entry.js");
    const loader = vi.fn(async () => ({ default: () => <div data-testid="shared-body" /> }));

    render(<PluginFrontendEntry entry={first} loader={loader} />);
    await screen.findByTestId("shared-body");

    render(<PluginFrontendEntry entry={second} loader={loader} />);
    await waitFor(() => expect(screen.getAllByTestId("shared-body").length).toBe(2));

    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("degrades a module with no component to nothing and reports the failure", async () => {
    const entry = makeEntry("broken-entry", "/plugin-assets/broken-entry.js");
    const loader = vi.fn(async () => ({}));
    const onFail = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { container } = render(
      <PluginFrontendEntry entry={entry} loader={loader} onFail={onFail} />,
    );

    await waitFor(() => expect(onFail).toHaveBeenCalledWith("broken-entry"));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("imports a failed chunk again after resetManifest clears the caches", async () => {
    const entry = makeEntry("retry-entry", "/plugin-assets/retry-entry.js");
    const loader = vi.fn(async () => ({
      default: () => <div data-testid="retry-body">recovered</div>,
    }));
    loader.mockRejectedValueOnce(new Error("chunk failed"));
    const onFail = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const first = render(
      <PluginFrontendEntry entry={entry} loader={loader} onFail={onFail} />,
    );
    await waitFor(() => expect(onFail).toHaveBeenCalledWith("retry-entry"));
    expect(loader).toHaveBeenCalledTimes(1);
    first.unmount();

    // The rejection is not permanent: the reset drops the rejected lazy.
    resetManifest();

    render(<PluginFrontendEntry entry={entry} loader={loader} />);
    expect(await screen.findByTestId("retry-body")).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

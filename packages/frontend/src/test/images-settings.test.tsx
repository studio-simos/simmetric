// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
import { ImagesSettingsPanel } from "@/components/settings/images-settings-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
}

interface Overrides {
  permissions?: string[];
  entries?: Entry[];
  putStatus?: number;
  settingsStatus?: number;
  meStatus?: number;
}

function meBody(permissions: string[]) {
  return {
    id: "u1",
    username: "anna",
    email: "a@b.it",
    firstName: "Anna",
    lastName: "Rossi",
    avatar: null,
    customInstructions: null,
    textSize: null,
    mustChangePassword: false,
    hasOnboarded: true,
    roles: [],
    permissions,
  };
}

const DEFAULT_ENTRIES: Entry[] = [
  { key: "image_retention_days", value: "" },
  { key: "image_quota_mb", value: "1024" },
];

function stubFetch(overrides: Overrides = {}) {
  const entries = overrides.entries ?? DEFAULT_ENTRIES;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(
        json(meBody(overrides.permissions ?? ["admin:settings"]), overrides.meStatus ?? 200),
      );
    }
    if (url.includes("/system/settings/images") && method === "PUT") {
      return Promise.resolve(
        json(
          overrides.putStatus && overrides.putStatus >= 400
            ? { error: "Insufficient permissions" }
            : { retentionDays: 7, quotaMb: 512 },
          overrides.putStatus ?? 200,
        ),
      );
    }
    if (url.includes("/system/settings") && method === "GET") {
      return Promise.resolve(json(entries, overrides.settingsStatus ?? 200));
    }
    return Promise.resolve(json({}));
  });
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ImagesSettingsPanel />, { wrapper });
}

function puts() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/system/settings/images") && method === "PUT";
  });
}

function putBody(index = 0): unknown {
  const call = puts()[index];
  if (!call) throw new Error("no PUT recorded");
  const [, init] = call as [string, RequestInit];
  return JSON.parse(String(init.body));
}

function getSettingsCalls() {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    return String(url).includes("/system/settings") && method === "GET";
  });
}

async function save(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: i18n.t("settings.images.save") }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("ImagesSettingsPanel", () => {
  it("without admin:settings the section is reserved and neither reads nor writes", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(await screen.findByText(i18n.t("settings.adminOnly"))).toBeInTheDocument();
    expect(getSettingsCalls()).toHaveLength(0);
    expect(puts()).toHaveLength(0);
  });

  it("shows retention OFF and an unlimited quota by default", async () => {
    stubFetch({
      entries: [
        { key: "image_retention_days", value: "" },
        { key: "image_quota_mb", value: "" },
      ],
    });
    renderPanel();

    expect(
      await screen.findByText(i18n.t("settings.images.retention.off")),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: i18n.t("settings.images.retention.enable") }),
    ).not.toBeChecked();
    expect(
      screen.getByText(i18n.t("settings.images.quota.unlimited")),
    ).toBeInTheDocument();
  });

  it("shows a saved retention window and its effect", async () => {
    stubFetch({ entries: [{ key: "image_retention_days", value: "30" }, { key: "image_quota_mb", value: "512" }] });
    renderPanel();

    expect(
      await screen.findByLabelText(i18n.t("settings.images.retention.days")),
    ).toHaveValue("30");
    expect(
      screen.getByRole("switch", { name: i18n.t("settings.images.retention.enable") }),
    ).toBeChecked();
    expect(
      screen.getByText(i18n.t("settings.images.retention.on", { count: 30 })),
    ).toBeInTheDocument();
  });

  it("enabling retention without confirmation does not write and says so", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(
      await screen.findByRole("switch", { name: i18n.t("settings.images.retention.enable") }),
    );
    fireEvent.change(screen.getByLabelText(i18n.t("settings.images.retention.days")), {
      target: { value: "7" },
    });
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("settings.images.retention.confirm", { count: 7 }),
    );
    expect(puts()).toHaveLength(0);
  });

  it("enabling retention with confirmation writes both values and re-reads the settings", async () => {
    stubFetch();
    renderPanel();

    fireEvent.click(
      await screen.findByRole("switch", { name: i18n.t("settings.images.retention.enable") }),
    );
    fireEvent.change(screen.getByLabelText(i18n.t("settings.images.retention.days")), {
      target: { value: "7" },
    });
    fireEvent.change(screen.getByLabelText(i18n.t("settings.images.quota.label")), {
      target: { value: "512" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putBody()).toEqual({ retentionDays: 7, quotaMb: 512 });
    await waitFor(() => expect(getSettingsCalls().length).toBeGreaterThanOrEqual(2));
  });

  it("leaving the quota empty sends null (unlimited)", async () => {
    stubFetch({ entries: [{ key: "image_retention_days", value: "30" }, { key: "image_quota_mb", value: "512" }] });
    renderPanel();

    fireEvent.change(
      await screen.findByLabelText(i18n.t("settings.images.quota.label")),
      { target: { value: "" } },
    );
    await save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(putBody()).toEqual({ retentionDays: 30, quotaMb: null });
  });

  it("a non-numeric quota is an error and nothing is written", async () => {
    stubFetch();
    renderPanel();

    fireEvent.change(
      await screen.findByLabelText(i18n.t("settings.images.quota.label")),
      { target: { value: "abc" } },
    );
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("settings.images.quota.invalid"),
    );
    expect(puts()).toHaveLength(0);
  });

  it("a permission lost while saving reads as forbidden", async () => {
    stubFetch({
      entries: [{ key: "image_retention_days", value: "30" }, { key: "image_quota_mb", value: "512" }],
      putStatus: 403,
    });
    renderPanel();

    fireEvent.change(
      await screen.findByLabelText(i18n.t("settings.images.quota.label")),
      { target: { value: "2048" } },
    );
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("settings.images.forbidden"),
    );
  });

  it("with no changes nothing is written and the panel says so", async () => {
    stubFetch({ entries: [{ key: "image_retention_days", value: "30" }, { key: "image_quota_mb", value: "512" }] });
    renderPanel();

    await screen.findByLabelText(i18n.t("settings.images.retention.days"));
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("settings.images.nothingToSave"),
    );
    expect(puts()).toHaveLength(0);
  });
});

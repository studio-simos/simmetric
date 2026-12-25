// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { EnvEditorPanel } from "@/components/settings/env-editor-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const PLANTED = "PLANTED_REAL_SECRET_VALUE";

const HOST_NATIVE = {
  deployment: { mode: "host-native", supervision: { supervised: true, restart: "available" } },
  editor: { writable: true, fileName: ".env" },
  entries: [
    { key: "LOG_LEVEL", class: "editable", configured: true, masked: PLANTED },
    { key: "OCR_MODEL", class: "editable", configured: false },
    { key: "JWT_SECRET", class: "readonly", configured: true, masked: PLANTED },
    { key: "LLM_PROVIDER", class: "system-config", configured: false },
  ],
};

interface EnvReply {
  status?: number;
  body: unknown;
}

interface Overrides {
  permissions?: string[];
  envReply?: EnvReply;
  putReply?: EnvReply;
}

function stubFetch(overrides: Overrides = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(
        json({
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
          permissions: overrides.permissions ?? ["admin:settings"],
        }),
      );
    }
    if (target.endsWith("/system/env") && method === "GET") {
      const reply = overrides.envReply ?? { status: 200, body: HOST_NATIVE };
      return Promise.resolve(json(reply.body, reply.status ?? 200));
    }
    if (target.endsWith("/system/env") && method === "PUT") {
      const reply = overrides.putReply ?? {
        status: 200,
        body: { updated: ["LOG_LEVEL"], backupCreated: true, restartRequired: true },
      };
      return Promise.resolve(json(reply.body, reply.status ?? 200));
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
  return render(<EnvEditorPanel />, { wrapper });
}

function envCalls(method: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith("/system/env") &&
      ((init as RequestInit | undefined)?.method ?? "GET") === method,
  );
}

function errorEnvelope(code: string | undefined, message = "HOSTILE_SERVER_PROSE") {
  return {
    error: {
      code,
      message,
      details: { hint: "HOSTILE_DETAIL" },
      requestId: "r1",
    },
  };
}

async function typeAndSave(value = "debug") {
  const input = await screen.findByLabelText("LOG_LEVEL");
  fireEvent.change(input, { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("EnvEditorPanel", () => {
  it("without admin:settings the panel is absent and no /system/env request starts", async () => {
    stubFetch({ permissions: [] });
    const { container } = renderPanel();

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me")),
    ).toBe(true);
    expect(envCalls("GET")).toHaveLength(0);
    expect(envCalls("PUT")).toHaveLength(0);
  });

  it("host-native writable renders the badge, editable inputs, a fixed mask and read-only key names, never a real value", async () => {
    stubFetch();
    const { container } = renderPanel();

    expect(await screen.findByText("Host-native deployment")).toBeInTheDocument();
    const input = screen.getByLabelText("LOG_LEVEL");
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("id", "env-editor-LOG_LEVEL");
    expect(input).toHaveAttribute("placeholder", "Leave empty to keep the current value");
    expect(screen.getByLabelText("OCR_MODEL")).toHaveValue("");
    expect(screen.getByText("Configured ********")).toBeInTheDocument();
    expect(screen.getByText("JWT_SECRET")).toBeInTheDocument();
    expect(screen.getByText("LLM_PROVIDER")).toBeInTheDocument();
    expect(screen.queryByLabelText("JWT_SECRET")).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(document.body.textContent).not.toContain(PLANTED);

    const root = container.firstElementChild;
    expect(root?.className).toContain("min-w-0");
    expect(root?.className).toContain("break-words");
  });

  it("saving sends only the dirty keys and shows saved with the requires-restart notice", async () => {
    stubFetch();
    renderPanel();

    await typeAndSave("debug");
    await waitFor(() => expect(envCalls("PUT")).toHaveLength(1));
    const [, init] = envCalls("PUT")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ updates: { LOG_LEVEL: "debug" } });

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Environment saved.");
    expect(status).toHaveTextContent("Restart the application to apply the new values.");
    expect(screen.getByLabelText("LOG_LEVEL")).toHaveValue("");
    expect(document.body.textContent).not.toContain(PLANTED);
  });

  it("docker read-only shows the reason with zero inputs and zero save buttons", async () => {
    stubFetch({
      envReply: {
        status: 200,
        body: {
          deployment: { mode: "docker", supervision: { supervised: null, restart: "available" } },
          editor: { writable: false, reason: "container_deployment" },
          entries: [],
        },
      },
    });
    renderPanel();

    expect(await screen.findByText("Docker deployment")).toBeInTheDocument();
    expect(screen.getByText(/Environment variables come from the orchestration layer/i)).toBeInTheDocument();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Save changes/i })).toBeNull();
    expect(envCalls("PUT")).toHaveLength(0);
  });

  it("desktop shows its packaged-layout reason", async () => {
    stubFetch({
      envReply: {
        status: 200,
        body: {
          deployment: { mode: "desktop", supervision: { supervised: null, restart: "disabled" } },
          editor: { writable: false, reason: "desktop_packaged" },
          entries: [],
        },
      },
    });
    renderPanel();

    expect(await screen.findByText("Desktop deployment")).toBeInTheDocument();
    expect(screen.getByText(/operating system keyring/i)).toBeInTheDocument();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });

  it("an unreadable empty payload renders the alert and a retry", async () => {
    stubFetch({ envReply: { status: 200, body: {} } });
    renderPanel();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The environment information could not be read.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("a cleared dirty input keeps the current value and is not sent (WR-04)", async () => {
    stubFetch();
    renderPanel();

    const input = await screen.findByLabelText("LOG_LEVEL");
    fireEvent.change(input, { target: { value: "debug" } });
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(envCalls("PUT")).toHaveLength(0);
  });

  it("a cleared input on a key that accepts empty values is omitted, not written as empty (WR-04)", async () => {
    stubFetch({
      envReply: {
        status: 200,
        body: {
          ...HOST_NATIVE,
          entries: [
            { key: "WEBSTUDIO_ROOT_DIR", class: "editable", configured: true },
            { key: "LOG_LEVEL", class: "editable", configured: true },
          ],
        },
      },
    });
    renderPanel();

    const studio = await screen.findByLabelText("WEBSTUDIO_ROOT_DIR");
    fireEvent.change(studio, { target: { value: "/srv/studio" } });
    fireEvent.change(studio, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(envCalls("PUT")).toHaveLength(0);

    // Another dirty key still saves only itself; the cleared key stays omitted.
    fireEvent.change(screen.getByLabelText("LOG_LEVEL"), { target: { value: "debug" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(envCalls("PUT")).toHaveLength(1));
    const [, init] = envCalls("PUT")[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ updates: { LOG_LEVEL: "debug" } });
  });

  it.each([
    [403, errorEnvelope("env_editor_unavailable"), "The environment editor is unavailable in this deployment."],
    [400, errorEnvelope("env_key_not_editable"), "Only editable environment keys can be changed."],
    [400, errorEnvelope("env_value_invalid"), "One or more values are not valid."],
    [400, errorEnvelope("env_duplicate_key"), "A duplicate active key prevents this update."],
    [403, errorEnvelope("some_other_code"), "This section is reserved for administrators."],
    [500, errorEnvelope(undefined), "The environment file could not be saved."],
  ])(
    "HTTP %s maps to a fixed localized message without server prose",
    async (status, body, expected) => {
      stubFetch({ putReply: { status, body: body as unknown } });
      renderPanel();

      await typeAndSave();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(expected);
      expect(document.body.textContent).not.toContain("HOSTILE");
    },
  );

  it("a 200 that does not prove the write is an error, not a success", async () => {
    stubFetch({
      putReply: {
        status: 200,
        body: { updated: ["LOG_LEVEL"], backupCreated: true, restartRequired: false },
      },
    });
    renderPanel();

    await typeAndSave();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The environment file could not be saved.",
    );
    expect(screen.queryByText(/Environment saved/)).toBeNull();
  });

  it("a 200 with an empty updated list is an error, not a success (WR-01)", async () => {
    stubFetch({
      putReply: {
        status: 200,
        body: { updated: [], backupCreated: true, restartRequired: true },
      },
    });
    renderPanel();

    await typeAndSave();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The environment file could not be saved.",
    );
    expect(screen.queryByText(/Environment saved/)).toBeNull();
    // The draft is not discarded on a failed write: the input still holds it.
    expect(screen.getByLabelText("LOG_LEVEL")).toHaveValue("debug");
  });
});

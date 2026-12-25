// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { RuntimeParamsPanel } from "@/components/settings/runtime-params-panel";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

interface Entry {
  key: string;
  value: string;
  readOnly?: boolean;
  envOverridden?: boolean;
  envShadowedByDb?: boolean;
}

interface Reply {
  status: number;
  body: unknown;
}

interface Overrides {
  permissions?: string[];
  entries?: Entry[];
  getReply?: Reply;
  putReply?: Reply;
}

const RUNTIME_KEYS = [
  "LLM_TIMEOUT",
  "CHAT_MAX_CONCURRENT_PER_USER",
  "OCR_TIMEOUT",
  "OCR_NUM_PREDICT",
  "OCR_NUM_CTX",
  "PRIVACY_LEDGER_RETENTION_DAYS",
  "COLLECTOR_INGEST_TIMEOUT_MS",
  "WIKI_EMBED_TIMEOUT_MS",
  "CONNECTOR_POLL_INTERVAL_MS",
  "ALLOW_WEB_SEARCH",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_MODEL",
] as const;

const PLACEHOLDERS: Record<(typeof RUNTIME_KEYS)[number], string> = {
  LLM_TIMEOUT: "0",
  CHAT_MAX_CONCURRENT_PER_USER: "5",
  OCR_TIMEOUT: "600000",
  OCR_NUM_PREDICT: "8192",
  OCR_NUM_CTX: "0",
  PRIVACY_LEDGER_RETENTION_DAYS: "30",
  COLLECTOR_INGEST_TIMEOUT_MS: "Use the default",
  WIKI_EMBED_TIMEOUT_MS: "1800000",
  CONNECTOR_POLL_INTERVAL_MS: "3000",
  ALLOW_WEB_SEARCH: "false",
  OPENROUTER_BASE_URL: "https://openrouter.ai/api",
  OPENROUTER_MODEL: "Use the default",
};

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
    if (target.endsWith("/system/settings") && method === "GET") {
      const reply = overrides.getReply ?? { status: 200, body: overrides.entries ?? [] };
      return Promise.resolve(json(reply.body, reply.status));
    }
    if (target.endsWith("/system/settings") && method === "PUT") {
      const reply = overrides.putReply ?? { status: 200, body: { updated: [], rejected: [] } };
      return Promise.resolve(json(reply.body, reply.status));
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
  return render(<RuntimeParamsPanel />, { wrapper });
}

function puts() {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith("/system/settings") &&
      (init as RequestInit | undefined)?.method === "PUT",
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

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});

afterEach(() => vi.unstubAllGlobals());

describe("RuntimeParamsPanel", () => {
  it("non-admin sees the admin-only message and no /system/settings request", async () => {
    stubFetch({ permissions: [] });
    renderPanel();

    expect(
      await screen.findByText("This section is reserved for administrators."),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/system/settings")),
    ).toHaveLength(0);
  });

  it("admin sees the 12 labeled inputs grouped with their default placeholders", async () => {
    stubFetch({ entries: [] });
    renderPanel();

    await screen.findByLabelText("LLM_TIMEOUT");
    expect(screen.getAllByRole("textbox")).toHaveLength(12);
    for (const key of RUNTIME_KEYS) {
      const input = screen.getByLabelText(key);
      expect(input).toHaveAttribute("id", `runtime-param-${key}`);
      expect(input).toHaveValue("");
      expect(input).toHaveAttribute("placeholder", PLACEHOLDERS[key]);
    }
    for (const group of [
      "LLM and agent",
      "OCR",
      "Privacy ledger",
      "Collector and connectors",
      "OpenRouter fallback",
    ]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.getByText(/Maximum concurrent chat streams per user/i)).toBeInTheDocument();
  });

  it("an invalid non-empty value blocks the write with the alert and no PUT", async () => {
    stubFetch({ entries: [] });
    renderPanel();

    const input = await screen.findByLabelText("LLM_TIMEOUT");
    fireEvent.change(input, { target: { value: "not-a-number" } });
    fireEvent.click(screen.getByRole("button", { name: "Save parameters" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("One or more values are invalid.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(puts()).toHaveLength(0);
  });

  it("a value above the Node timer bound is rejected client-side with no PUT (WR-03)", async () => {
    stubFetch({ entries: [] });
    renderPanel();

    const input = await screen.findByLabelText("LLM_TIMEOUT");
    fireEvent.change(input, { target: { value: "2147483648" } });
    fireEvent.click(screen.getByRole("button", { name: "Save parameters" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("One or more values are invalid.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(puts()).toHaveLength(0);
  });

  it("a valid edit sends only the dirty key and shows saved", async () => {
    stubFetch({
      entries: [
        { key: "LLM_TIMEOUT", value: "30", readOnly: false, envOverridden: false },
        { key: "OCR_TIMEOUT", value: "1000", readOnly: false, envOverridden: false },
      ],
      putReply: {
        status: 200,
        body: { updated: ["CHAT_MAX_CONCURRENT_PER_USER"], rejected: [] },
      },
    });
    renderPanel();

    expect(await screen.findByLabelText("LLM_TIMEOUT")).toHaveValue("30");
    expect(screen.getByLabelText("OCR_TIMEOUT")).toHaveValue("1000");
    fireEvent.change(screen.getByLabelText("CHAT_MAX_CONCURRENT_PER_USER"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save parameters" }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "CHAT_MAX_CONCURRENT_PER_USER", value: "7" }],
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Runtime parameters saved.");
    expect(screen.getByLabelText("CHAT_MAX_CONCURRENT_PER_USER")).toHaveValue("");
  });

  it("a cleared input sends the empty reset sentinel", async () => {
    stubFetch({
      entries: [{ key: "LLM_TIMEOUT", value: "30", readOnly: false, envOverridden: false }],
      putReply: { status: 200, body: { updated: ["LLM_TIMEOUT"], rejected: [] } },
    });
    renderPanel();

    const input = await screen.findByLabelText("LLM_TIMEOUT");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save parameters" }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    const [, init] = puts()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      configs: [{ key: "LLM_TIMEOUT", value: "" }],
    });
  });

  it("a rejected result is shown as an alert", async () => {
    stubFetch({
      entries: [],
      putReply: { status: 200, body: { updated: [], rejected: ["LLM_TIMEOUT"] } },
    });
    renderPanel();

    fireEvent.change(await screen.findByLabelText("LLM_TIMEOUT"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save parameters" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server rejected one or more values.",
    );
    expect(screen.queryByText("Runtime parameters saved.")).toBeNull();
  });

  it.each([
    [403, errorEnvelope("forbidden"), "This section is reserved for administrators."],
    [400, errorEnvelope("invalid"), "One or more values are invalid."],
    [500, errorEnvelope(undefined), "The runtime parameters could not be saved."],
  ])(
    "HTTP %s maps to a fixed localized message without server prose",
    async (status, body, expected) => {
      stubFetch({ entries: [], putReply: { status, body } });
      renderPanel();

      fireEvent.change(await screen.findByLabelText("LLM_TIMEOUT"), { target: { value: "30" } });
      fireEvent.click(screen.getByRole("button", { name: "Save parameters" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(expected);
      expect(document.body.textContent).not.toContain("HOSTILE");
    },
  );

  it("envShadowedByDb entries show the stored-value-precedence note", async () => {
    stubFetch({
      entries: [
        {
          key: "LLM_TIMEOUT",
          value: "30",
          readOnly: false,
          envOverridden: true,
          envShadowedByDb: true,
        },
      ],
    });
    renderPanel();

    expect(
      await screen.findByText(
        "An environment variable is also set; the stored value takes precedence.",
      ),
    ).toBeInTheDocument();
  });

  it("presence-only envOverridden (empty sentinel + ENV in effect) does not claim the stored value wins (WR-02)", async () => {
    stubFetch({
      entries: [{ key: "LLM_TIMEOUT", value: "30", readOnly: false, envOverridden: true }],
    });
    renderPanel();

    expect(await screen.findByLabelText("LLM_TIMEOUT")).toHaveValue("30");
    expect(
      screen.queryByText(
        "An environment variable is also set; the stored value takes precedence.",
      ),
    ).toBeNull();
  });

  it("inputs carry bound ids and containers carry min-w-0 and break-words", async () => {
    stubFetch({ entries: [] });
    const { container } = renderPanel();

    const input = await screen.findByLabelText("LLM_TIMEOUT");
    expect(input).toHaveAttribute("id", "runtime-param-LLM_TIMEOUT");
    const root = container.firstElementChild;
    expect(root?.className).toContain("min-w-0");
    expect(root?.className).toContain("break-words");
    expect(input.closest("div")?.className).toContain("min-w-0");
    expect(input.closest("section")?.className).toContain("break-words");
  });

  it("a settings read error shows the fixed error state with retry", async () => {
    stubFetch({ getReply: { status: 500, body: {} } });
    renderPanel();

    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });
});

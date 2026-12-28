// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { WorkspaceAccessDialog } from "@/components/knowledge/workspace-access-dialog";
import { setToken } from "@/lib/auth-token";
import type { WorkspaceSummary } from "@/lib/workspace-types";

const workspace: WorkspaceSummary = {
  id: "w1",
  name: "Ops",
  projectId: "p1",
  projectName: "Azienda",
  instructions: null,
  icon: null,
  embeddingModel: null,
  templateId: null,
  allowMemberUploads: true,
  dlpDocumentScanEnabled: false,
  agentConfig: null,
  chatsCount: 0,
  documentsCount: 0,
  createdAt: "2026-11-03",
};

const fetchMock = vi.fn();
let grants: Array<Record<string, unknown>> = [];
let grantsStatus: { status: number; error: string } | null = null;
let users: Array<Record<string, unknown>> = [];
let usersStatus: number | null = null;
let grantStatus: { status: number; error: string } | null = null;
let bulkResponse: unknown = null;
let accessNetworkError = false;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  grants = [
    {
      userId: "u1",
      username: "anna",
      role: "editor",
      grantedAt: "2026-11-03T10:00:00.000Z",
      grantedBy: "u0",
    },
  ];
  grantsStatus = null;
  users = [];
  usersStatus = null;
  grantStatus = null;
  bulkResponse = null;
  accessNetworkError = false;
});

afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/api/workspaces/w1/access") && method === "GET") {
      if (accessNetworkError) return Promise.reject(new TypeError("Failed to fetch"));
      if (grantsStatus) {
        return Promise.resolve({
          ok: false,
          status: grantsStatus.status,
          statusText: "Forbidden",
          json: async () => ({ error: grantsStatus?.error }),
        } as Response);
      }
      return Promise.resolve(ok(grants));
    }
    if (url.endsWith("/api/workspaces/w1/access") && method === "POST") {
      if (grantStatus) {
        return Promise.resolve({
          ok: false,
          status: grantStatus.status,
          statusText: "Forbidden",
          json: async () => ({ error: grantStatus?.error }),
        } as Response);
      }
      const body = JSON.parse(String(init?.body)) as { userId: string; role: string };
      const user = users.find((candidate) => candidate["id"] === body.userId);
      grants = [
        ...grants,
        {
          userId: body.userId,
          username: user?.["username"] ?? null,
          role: body.role,
          grantedAt: "2026-11-03T12:00:00.000Z",
          grantedBy: "u0",
        },
      ];
      return Promise.resolve(ok({ message: "Access granted", role: body.role }));
    }
    if (url.endsWith("/api/workspaces/w1/access/bulk") && method === "POST") {
      if (bulkResponse !== null) return Promise.resolve(ok(bulkResponse));
      const body = JSON.parse(String(init?.body)) as { userIds: string[]; role: string };
      const failed = body.userIds
        .filter((id) => id === "u9")
        .map((id) => ({
          userId: id,
          error: "User not found",
        }));
      const grantedIds = body.userIds.filter((id) => id !== "u9");
      grants = [
        ...grants,
        ...grantedIds.map((id) => ({
          userId: id,
          username: users.find((candidate) => candidate["id"] === id)?.["username"] ?? null,
          role: body.role,
          grantedAt: "2026-11-03T13:00:00.000Z",
          grantedBy: "u0",
        })),
      ];
      return Promise.resolve(ok({ granted: grantedIds.length, failed }));
    }
    if (url.includes("/api/workspaces/w1/access/") && method === "DELETE") {
      const userId = url.split("/").at(-1);
      grants = grants.filter((grant) => grant["userId"] !== userId);
      return Promise.resolve(ok({ message: "ok" }));
    }
    if (url.endsWith("/api/users") && method === "GET") {
      if (usersStatus) {
        return Promise.resolve({
          ok: false,
          status: usersStatus,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok(users));
    }
    return Promise.resolve(ok([]));
  });
}

function renderDialog(onClose: () => void = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkspaceAccessDialog workspace={workspace} onClose={onClose} />
    </QueryClientProvider>,
  );
}

describe("WorkspaceAccessDialog", () => {
  it("lists the grants with the translated role", async () => {
    mockApi();
    renderDialog();

    expect(await screen.findByText("anna")).toBeTruthy();
    // The role name is also an option of the grant form's select.
    const list = screen.getByRole("list", { name: "Accessi correnti" });
    expect(within(list).getByText("Editor")).toBeTruthy();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/chi può accedere/i);
  });

  it("shows the empty state when nobody has explicit access", async () => {
    grants = [];
    mockApi();
    renderDialog();

    expect(await screen.findByText(/nessun accesso esplicito/i)).toBeTruthy();
  });

  it("tells a load error apart from an empty list", async () => {
    grants = [];
    grantsStatus = { status: 403, error: "Access denied to this workspace" };
    mockApi();
    renderDialog();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Access denied to this workspace");
    expect(screen.queryByText(/nessun accesso esplicito/i)).toBeNull();
    expect(screen.getByRole("button", { name: /riprova/i })).toBeTruthy();
  });

  it("revokes a grant", async () => {
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    fireEvent.click(screen.getByRole("button", { name: "Revoca accesso a anna" }));

    await waitFor(() => expect(screen.queryByText("anna")).toBeNull());
    const del = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/workspaces/w1/access/u1") &&
        (init as RequestInit | undefined)?.method === "DELETE",
    );
    expect(del).toBeTruthy();
  });

  it("keeps a legacy grant without a role visible and untagged", async () => {
    grants = [{ userId: "u7", grantedAt: "2026-11-01T09:00:00.000Z", grantedBy: null }];
    mockApi();
    renderDialog();

    expect(await screen.findByText("u7")).toBeTruthy();
    expect(screen.queryByText("Viewer")).toBeNull();
  });

  it("grants access to the chosen user with the chosen role", async () => {
    users = [{ id: "u2", username: "bruno", firstName: null, lastName: null }];
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    const userSelect = await screen.findByLabelText("Utente");
    await screen.findByRole("option", { name: "bruno" });
    fireEvent.change(userSelect, { target: { value: "u2" } });
    fireEvent.change(screen.getByLabelText("Ruolo"), { target: { value: "editor" } });
    fireEvent.click(screen.getByRole("button", { name: "Concedi accesso" }));

    expect(await screen.findByText("bruno")).toBeTruthy();
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/workspaces/w1/access") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit | undefined)?.body))).toEqual({
      userId: "u2",
      role: "editor",
    });
  });

  it("does not offer users who already have access", async () => {
    users = [
      { id: "u1", username: "anna", firstName: null, lastName: null },
      { id: "u2", username: "bruno", firstName: null, lastName: null },
    ];
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    const userSelect = await screen.findByLabelText("Utente");
    await screen.findByRole("option", { name: "bruno" });
    expect(within(userSelect).queryByRole("option", { name: "anna" })).toBeNull();
  });

  it("shows the server message when the grant is denied", async () => {
    users = [{ id: "u2", username: "bruno", firstName: null, lastName: null }];
    grantStatus = { status: 403, error: "Access denied to this workspace" };
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    const userSelect = await screen.findByLabelText("Utente");
    await screen.findByRole("option", { name: "bruno" });
    fireEvent.change(userSelect, { target: { value: "u2" } });
    fireEvent.click(screen.getByRole("button", { name: "Concedi accesso" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Access denied to this workspace");
  });

  it("offers a retry when the user list cannot be loaded", async () => {
    usersStatus = 500;
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    expect(await screen.findByTestId("workspace-access-users-error")).toBeTruthy();
    expect(screen.getByRole("button", { name: /riprova utenti/i })).toBeTruthy();
  });

  it("grants access to several users in one request", async () => {
    users = [
      { id: "u2", username: "bruno", firstName: null, lastName: null },
      { id: "u3", username: "carla", firstName: null, lastName: null },
    ];
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    fireEvent.click(await screen.findByRole("checkbox", { name: "bruno" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "carla" }));
    fireEvent.change(screen.getByLabelText("Ruolo per il gruppo"), {
      target: { value: "viewer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Concedi a selezionati" }));

    await waitFor(() => expect(screen.getByText("carla")).toBeTruthy());
    const bulk = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/workspaces/w1/access/bulk") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((bulk?.[1] as RequestInit | undefined)?.body))).toEqual({
      userIds: ["u2", "u3"],
      role: "viewer",
    });
  });

  it("names the users left out when the bulk grant is partial", async () => {
    users = [
      { id: "u2", username: "bruno", firstName: null, lastName: null },
      { id: "u9", username: "dario", firstName: null, lastName: null },
    ];
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    fireEvent.click(await screen.findByRole("checkbox", { name: "bruno" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "dario" }));
    fireEvent.click(screen.getByRole("button", { name: "Concedi a selezionati" }));

    expect(await screen.findByText(/concedere l'accesso a: dario/i)).toBeTruthy();
    expect(screen.queryByText(/accesso concesso a tutti/i)).toBeNull();
    // Only the failed user stays selected: the successful one already has access.
    const dario = screen.getByRole("checkbox", { name: "dario" }) as HTMLInputElement;
    expect(dario.checked).toBe(true);
  });

  it("does not offer the grant forms before the current access list is known", async () => {
    grantsStatus = { status: 403, error: "Access denied to this workspace" };
    users = [{ id: "u2", username: "bruno", firstName: null, lastName: null }];
    mockApi();
    renderDialog();

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Concedi accesso" })).toBeNull();
  });

  it("tells an empty user list apart from everyone already having access", async () => {
    grants = [];
    users = [];
    mockApi();
    renderDialog();

    expect(await screen.findByText(/nessun utente disponibile/i)).toBeTruthy();
    expect(screen.queryByText(/hanno già accesso/i)).toBeNull();
    expect(screen.getByRole("button", { name: /ricarica utenti/i })).toBeTruthy();
  });

  it("keeps the dialog content scrollable instead of overflowing the viewport", async () => {
    mockApi();
    renderDialog();

    const dialog = await screen.findByRole("dialog");
    expect(dialog.className).toContain("max-h-[85vh]");
    expect(dialog.className).toContain("overflow-y-auto");
  });

  it("shows an error, not a success, when the bulk response is unusable", async () => {
    bulkResponse = {};
    users = [{ id: "u2", username: "bruno", firstName: null, lastName: null }];
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    fireEvent.click(await screen.findByRole("checkbox", { name: "bruno" }));
    fireEvent.click(screen.getByRole("button", { name: "Concedi a selezionati" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("translates a network failure instead of showing the raw browser message", async () => {
    accessNetworkError = true;
    mockApi();
    renderDialog();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Non è stato possibile leggere gli accessi.");
    expect(alert.textContent).not.toContain("Failed to fetch");
  });

  it("formats the grant date with the interface locale, not the browser one", async () => {
    mockApi();
    renderDialog();
    await screen.findByText("anna");

    const expected = new Date("2026-11-03T10:00:00.000Z").toLocaleDateString("it-IT");
    expect(screen.getByText(expected)).toBeTruthy();
  });
});

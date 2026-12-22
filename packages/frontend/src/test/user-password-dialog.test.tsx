// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { UserPasswordDialog } from "@/components/settings/user-password-dialog";
import { setToken } from "@/lib/auth-token";
import type { AdminUser } from "@/lib/user-types";

const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (message: string) => toastSuccess(message), error: vi.fn() },
}));

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  toastSuccess.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

const bruno: AdminUser = {
  id: "u2",
  username: "bruno",
  email: "bruno@b.it",
  createdAt: null,
  roles: [],
  permissions: [],
  maxSponsoredUsers: null,
};

function renderDialog(handler: (url: string) => Response | undefined = () => undefined) {
  const onClose = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  fetchMock.mockImplementation(async (url: string) => handler(url) ?? ok({ message: "ok" }));
  render(<UserPasswordDialog user={bruno} onClose={onClose} />, { wrapper });
  return { onClose, client };
}

function calls(): Array<[string, RequestInit]> {
  return fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
}

describe("UserPasswordDialog", () => {
  it("reimposta la password", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nuova password"), {
      target: { value: "nuovissima" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reimposta password" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [url, init] = calls()[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/admin-reset-password");
    expect(JSON.parse(String(init.body))).toEqual({ userId: "u2", newPassword: "nuovissima" });
  });

  it("non invia con meno di otto caratteri", async () => {
    const { onClose } = renderDialog();
    fireEvent.change(screen.getByLabelText("Nuova password"), { target: { value: "corta" } });
    fireEvent.click(screen.getByRole("button", { name: "Reimposta password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/almeno 8 caratteri/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

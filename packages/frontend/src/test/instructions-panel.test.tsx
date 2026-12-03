// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { InstructionsPanel } from "@/components/settings/instructions-panel";
import { setToken } from "@/lib/auth-token";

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

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const user = {
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  firstName: "Anna",
  lastName: "Rossi",
  avatar: null,
  customInstructions: "Rispondi in punti elenco.",
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: [],
};

type Handler = (url: string, init: RequestInit) => Response | undefined;

function setup(handler: Handler = () => undefined) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const handled = handler(url, init);
    if (handled) return handled;
    if (url === "/api/auth/me") return ok(user);
    return ok({});
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<InstructionsPanel />, { wrapper });
  return { client };
}

describe("InstructionsPanel", () => {
  it("mostra le istruzioni salvate", async () => {
    setup();
    expect(await screen.findByLabelText("Istruzioni personalizzate")).toHaveProperty(
      "value",
      "Rispondi in punti elenco.",
    );
  });

  it("non invia senza modifiche", async () => {
    setup();
    const save = await screen.findByRole("button", { name: "Salva istruzioni" });
    expect(save).toBeDisabled();
  });

  it("salva le istruzioni con PATCH", async () => {
    let body: unknown;
    const { client } = setup((url, init) => {
      if (url === "/api/users/u1" && init.method === "PATCH") {
        body = JSON.parse(String(init.body));
        return ok({ id: "u1", email: "anna@b.it", customInstructions: "Sii concisa." });
      }
      return undefined;
    });
    fireEvent.change(await screen.findByLabelText("Istruzioni personalizzate"), {
      target: { value: "Sii concisa." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva istruzioni" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(body).toEqual({ customInstructions: "Sii concisa." });
    expect(
      client.getQueryData<{ customInstructions: string | null }>(["auth", "me"])
        ?.customInstructions,
    ).toBe("Sii concisa.");
  });

  it("conta i caratteri e impedisce di superare 4.000", async () => {
    setup();
    const area = await screen.findByLabelText("Istruzioni personalizzate");
    expect(area).toHaveAttribute("maxLength", "4000");
    // The grouping separator follows the locale's CLDR rules (Italian does not
    // group four-digit numbers), so the assertion stays separator-agnostic.
    expect(screen.getByText(/^25 \/ 4[.,]?000$/)).toBeInTheDocument();
  });

  it("permette di svuotare le istruzioni", async () => {
    let body: unknown;
    setup((url, init) => {
      if (url === "/api/users/u1" && init.method === "PATCH") {
        body = JSON.parse(String(init.body));
        return ok({ id: "u1", email: "anna@b.it", customInstructions: null });
      }
      return undefined;
    });
    fireEvent.change(await screen.findByLabelText("Istruzioni personalizzate"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salva istruzioni" }));

    await waitFor(() => expect(body).toEqual({ customInstructions: null }));
  });
});

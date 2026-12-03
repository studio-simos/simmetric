// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import "@/i18n";
import { LicenseFeatureNotice } from "@/components/settings/license-feature-notice";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

const ADMIN = {
  id: "a1",
  username: "admin",
  email: "a@b.it",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  hasOnboarded: true,
  roles: [],
  permissions: ["admin:settings"],
};

interface Fixture {
  permissions?: string[];
  meStatus?: number;
  license?: unknown;
  licenseStatus?: number;
}

function respond(fixture: Fixture = {}) {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      if (fixture.meStatus !== undefined && fixture.meStatus >= 400) {
        return Promise.resolve(json({ error: "no" }, fixture.meStatus));
      }
      return Promise.resolve(
        json({ ...ADMIN, permissions: fixture.permissions ?? ["admin:settings"] }),
      );
    }
    if (target.endsWith("/license/info")) {
      if (fixture.licenseStatus !== undefined && fixture.licenseStatus >= 400) {
        return Promise.resolve(json({ error: "boom" }, fixture.licenseStatus));
      }
      return Promise.resolve(
        json(fixture.license ?? { tier: "enterprise", features: { audit_log_immutable: true } }),
      );
    }
    return Promise.resolve(json({}));
  });
}

function renderNotice(fixture: Fixture = {}) {
  respond(fixture);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(
    <LicenseFeatureNotice
      flag="audit_log_immutable"
      namespace="settings.dlpAudit"
      allows={(permissions) => permissions.includes("admin:settings")}
      deniedKey="settings.adminOnly"
    />,
    { wrapper },
  );
}

function licenseCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/license/info"));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

it("senza permesso non legge la licenza", async () => {
  renderNotice({ permissions: [] });
  expect(
    await screen.findByText("Questa sezione è riservata agli amministratori."),
  ).toBeInTheDocument();
  expect(licenseCalls()).toHaveLength(0);
});

it("con la licenza attiva dice che la superficie è del plugin", async () => {
  renderNotice();
  expect(
    await screen.findByText(
      "La licenza copre la cronologia. La superficie degli event log è fornita dal plugin enterprise: questa sezione non ne conosce il contratto e non mostra campi.",
    ),
  ).toBeInTheDocument();
});

it("con la licenza spenta dice quale licenza serve", async () => {
  renderNotice({ license: { features: { audit_log_immutable: false } } });
  expect(
    await screen.findByText(
      "La cronologia DLP richiede la licenza Enterprise (audit_log_immutable): senza licenza il server non espone gli event log.",
    ),
  ).toBeInTheDocument();
});

it("una licenza illeggibile resta sconosciuta", async () => {
  renderNotice({ license: {} });
  expect(
    await screen.findByText(
      "Non so se la licenza copre la cronologia: non ho potuto leggere lo stato della licenza.",
    ),
  ).toBeInTheDocument();
});

it("un errore della licenza offre Riprova", async () => {
  renderNotice({ licenseStatus: 500 });
  expect(
    await screen.findByText("Non è stato possibile leggere lo stato della licenza."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
  await waitFor(() => expect(licenseCalls().length).toBeGreaterThanOrEqual(2));
});

it("un errore del profilo offre Riprova", async () => {
  renderNotice({ meStatus: 500 });
  expect(
    await screen.findByText("Non è stato possibile leggere il tuo profilo."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/me")).length,
    ).toBeGreaterThanOrEqual(2),
  );
});

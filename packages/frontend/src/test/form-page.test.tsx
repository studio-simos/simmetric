// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { useMemo, type ReactNode } from "react";

import "@/i18n";
import { FormPage } from "@/components/layout/form-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createQueryClient } from "@/lib/query-client";

/**
 * The shell renders breadcrumb links and the sidebar trigger, so the test
 * mounts it inside a router that always matches `/` and inside the sidebar
 * context the header trigger reads. PageActions reads `auth-config`, so the
 * harness needs the QueryClientProvider the app root supplies.
 */
function TestWrapper({ children }: { children: ReactNode }) {
  const router = useMemo(() => {
    const rootRoute = createRootRoute({
      component: () => <SidebarProvider>{children}</SidebarProvider>,
    });
    return createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
  }, [children]);

  return (
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

describe("FormPage", () => {
  it("renders the trail, the title and the actions", async () => {
    render(
      <FormPage
        items={[{ label: "Workspace", to: "/workspaces" }, { label: "Nuovo" }]}
        title="Nuovo workspace"
        footer={<button>Salva</button>}
      >
        <p>campi</p>
      </FormPage>,
      { wrapper: TestWrapper },
    );

    expect(await screen.findByRole("heading", { name: "Nuovo" })).toBeInTheDocument();
    expect(screen.getByText("Nuovo workspace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salva" })).toBeInTheDocument();
  });

  it("renders the description and the children when given", async () => {
    render(
      <FormPage
        items={[{ label: "Workspace", to: "/workspaces" }, { label: "Nuovo" }]}
        title="Nuovo workspace"
        description="Scegli un nome e un progetto."
        footer={<button>Salva</button>}
      >
        <p>campi</p>
      </FormPage>,
      { wrapper: TestWrapper },
    );

    expect(await screen.findByText("Scegli un nome e un progetto.")).toBeInTheDocument();
    expect(screen.getByText("campi")).toBeInTheDocument();
  });

  it("omits the footer bar when no footer is given", async () => {
    const { container } = render(
      <FormPage
        items={[{ label: "Workspace", to: "/workspaces" }, { label: "Nuovo" }]}
        title="Nuovo workspace"
      >
        <p>campi</p>
      </FormPage>,
      { wrapper: TestWrapper },
    );

    expect(await screen.findByText("campi")).toBeInTheDocument();
    expect(container.querySelector("footer")).toBeNull();
  });
});

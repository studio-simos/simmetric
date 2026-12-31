// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { i18n } from "@/i18n";

async function renderTrail(items: Parameters<typeof PageBreadcrumbs>[0]["items"]) {
  await i18n.changeLanguage("it");
  const rootRoute = createRootRoute({ component: () => <PageBreadcrumbs items={items} /> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

it("uses the root as heading when there is no trail", async () => {
  await renderTrail([]);
  expect(await screen.findByRole("heading", { name: "Strumenti" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Strumenti" })).toBeNull();
});

it("links the trail and marks the last segment as current", async () => {
  await renderTrail([{ label: "Skills" }, { label: "Nuova skill" }]);
  expect(await screen.findByRole("link", { name: "Strumenti" })).toHaveAttribute(
    "href",
    "/strumenti",
  );
  expect(screen.getByRole("heading", { name: "Nuova skill" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.queryByRole("link", { name: "Skills" })).toBeNull();
});

it("links intermediate segments when they have a target", async () => {
  await renderTrail([{ label: "Widget", to: "/widgets" }, { label: "Nuovo" }]);
  expect(await screen.findByRole("link", { name: "Widget" })).toHaveAttribute("href", "/widgets");
  expect(screen.getByRole("navigation", { name: "Percorso di navigazione" })).toBeInTheDocument();
});

it("truncates intermediates and keeps separators fixed for 320px", async () => {
  await renderTrail([{ label: "Widget", to: "/widgets" }, { label: "Nuovo" }]);
  const link = await screen.findByRole("link", { name: "Widget" });
  expect(link).toHaveClass("min-w-0", "truncate");
  expect(link).not.toHaveClass("shrink-0");

  const separators = screen.getAllByText("/");
  expect(separators).toHaveLength(2);
  for (const separator of separators) {
    expect(separator).toHaveClass("shrink-0");
  }

  const heading = screen.getByRole("heading", { name: "Nuovo" });
  expect(heading).toHaveClass("min-w-0", "truncate");
});

it("truncates a non-clickable intermediate", async () => {
  await renderTrail([{ label: "Skills" }, { label: "Nuova skill" }]);
  const label = await screen.findByText("Skills");
  expect(label).toHaveClass("min-w-0", "truncate");
  expect(label).not.toHaveClass("shrink-0");
});

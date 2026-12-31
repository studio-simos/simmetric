// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PageHeader } from "@/components/layout/page-header";
import { SidebarProvider } from "@/components/ui/sidebar";

const sidebarSource = readFileSync(resolve(process.cwd(), "src/components/ui/sidebar.tsx"), "utf8");

function renderHeader(props: { sticky?: boolean; actions?: ReactNode; triggerClassName?: string } = {}) {
  render(
    <SidebarProvider>
      <PageHeader {...props}>
        <span>Percorso</span>
      </PageHeader>
    </SidebarProvider>,
  );
  const header = document.querySelector("header");
  if (header === null) throw new Error("PageHeader did not render a <header>");
  return header;
}

describe("PageHeader", () => {
  it("renders the sticky header contract by default", () => {
    const header = renderHeader({ actions: <button type="button">Azione</button> });

    expect(header).toHaveClass(
      "sticky",
      "top-0",
      "z-[5]",
      "h-14",
      "shrink-0",
      "border-b",
      "bg-background/95",
      "backdrop-blur",
    );
  });

  it("keeps the visual row without sticky or z-index when sticky={false}", () => {
    const header = renderHeader({ sticky: false, actions: <button type="button">Azione</button> });

    expect(header).toHaveClass("h-14", "border-b", "bg-background/95", "backdrop-blur");
    expect(header).not.toHaveClass("sticky");
    expect(header).not.toHaveClass("z-[5]");
  });

  it("orders trigger, children and actions, with the actions wrapper owning ml-auto and shrink-0", () => {
    const header = renderHeader({ actions: <button type="button">Azione</button> });
    const trigger = within(header).getByRole("button", { name: "Toggle Sidebar" });
    const child = within(header).getByText("Percorso");
    const action = within(header).getByRole("button", { name: "Azione" });

    expect(header.children[0]).toBe(trigger);
    expect(header.children[1]).toBe(child);
    const actionsWrapper = header.children[2];
    expect(actionsWrapper).toContainElement(action);
    expect(actionsWrapper).toHaveClass("ml-auto", "flex", "shrink-0", "items-center", "gap-1");
  });

  it("applies triggerClassName to the sidebar trigger button", () => {
    renderHeader({ triggerClassName: "h-9 w-9 text-muted-foreground" });

    expect(screen.getByRole("button", { name: "Toggle Sidebar" })).toHaveClass(
      "h-9",
      "w-9",
      "text-muted-foreground",
    );
  });

  it("renders no heading of its own: PageBreadcrumbs owns the <h1>", () => {
    renderHeader({ actions: <button type="button">Azione</button> });

    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("keeps z-[5] below the fixed sidebar z-10", () => {
    const header = renderHeader();
    const headerZ = /z-\[(\d+)\]/.exec(header.className)?.[1];

    expect(headerZ).toBe("5");
    const fixedSidebar = /fixed inset-y-0 z-(\d+) hidden h-svh/.exec(sidebarSource);
    expect(fixedSidebar).not.toBeNull();
    expect(Number(headerZ)).toBeLessThan(Number(fixedSidebar?.[1]));
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { SkillsPage } from "@/components/skills/skills-page";
import { WidgetsPage } from "@/components/widgets/widgets-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import { i18n } from "@/i18n";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as Response;
}

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
    // The list pages call useNavigate at render time; this test mounts them
    // without a router, so the hook only has to exist.
    useNavigate: () => () => {},
  };
});

beforeEach(() => {
  fetchMock.mockImplementation((url: string) => {
    const target = String(url);
    if (target.endsWith("/auth/me")) {
      return Promise.resolve(json({ id: "u1", username: "anna", permissions: [], roles: [] }));
    }
    if (target.endsWith("/skills")) {
      return Promise.resolve(json({ builtin: [], custom: [], accessible: [] }));
    }
    if (target.endsWith("/widgets")) return Promise.resolve(json([]));
    if (target.endsWith("/workspaces")) return Promise.resolve(json([]));
    return Promise.resolve(json({}));
  });
  vi.stubGlobal("fetch", fetchMock);
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

async function renderPage(page: ReactElement) {
  await i18n.changeLanguage("it");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <SidebarProvider>{children}</SidebarProvider>
    </QueryClientProvider>
  );
  render(page, { wrapper });
}

it("shows Strumenti / Skills on the skills page", async () => {
  await renderPage(<SkillsPage />);

  expect(await screen.findByRole("heading", { name: "Skills" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("navigation", { name: "Percorso di navigazione" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Strumenti" })).toHaveAttribute("href", "/strumenti");
});

it("shows Strumenti / Widget on the widget page", async () => {
  await renderPage(<WidgetsPage />);

  expect(await screen.findByRole("heading", { name: "Widget" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("link", { name: "Strumenti" })).toHaveAttribute("href", "/strumenti");
});

// Source-level adoption sweep (D-03, D-09): every page in the 27-file
// inventory delegates its header to PageHeader and no page keeps a duplicated
// h-14 header row. Same readFileSync pattern as app-sidebar-footer.test.ts.
const ADOPTION_INVENTORY = [
  "components/analytics/analytics-page.tsx",
  "components/chat/chats-overview-page.tsx",
  "components/chat/chat-view.tsx",
  "components/chat/model-picker-page.tsx",
  "components/images/images-page.tsx",
  "components/knowledge/archive-detail-page.tsx",
  "components/knowledge/archive-page-view.tsx",
  "components/knowledge/archives-page.tsx",
  "components/knowledge/documents-page.tsx",
  "components/knowledge/document-viewer-page.tsx",
  "components/knowledge/knowledge-base-page.tsx",
  "components/knowledge/synthesis-page.tsx",
  "components/knowledge/synthesis-run-detail.tsx",
  "components/knowledge/upload-page.tsx",
  "components/knowledge/workspaces-page.tsx",
  "components/layout/form-page.tsx",
  "components/marketplace/marketplace-detail-page.tsx",
  "components/marketplace/marketplace-page.tsx",
  "components/mcp/mcp-connections-page.tsx",
  "components/model-compare/model-compare-page.tsx",
  "components/plugins/plugins-page.tsx",
  "components/skills/skills-page.tsx",
  "components/widgets/widgets-page.tsx",
  "routes/$.tsx",
  "routes/settings.tsx",
  "routes/strumenti.index.tsx",
  "routes/strumenti.$tool.tsx",
] as const;

function pageSource(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), "src", relativePath), "utf8");
}

describe("PageHeader adoption sweep", () => {
  it("adopts PageHeader across the 27-page inventory", () => {
    expect(ADOPTION_INVENTORY).toHaveLength(27);
    for (const file of ADOPTION_INVENTORY) {
      expect(pageSource(file), file).toContain("PageHeader");
    }
  });

  it("keeps the base h-14 header row owned by PageHeader only", () => {
    for (const file of ADOPTION_INVENTORY) {
      expect(pageSource(file), file).not.toContain('<header className="flex h-14');
    }
    expect(pageSource("components/layout/page-header.tsx")).toContain("flex h-14");
  });
});

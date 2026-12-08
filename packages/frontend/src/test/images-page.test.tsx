// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
import { ImagesPage } from "@/components/images/images-page";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { ImageGalleryRowView } from "@/lib/image-types";

const state = vi.hoisted(() => ({
  workspaces: {
    data: [{ id: "w1", name: "A" }],
    isLoading: false,
    isError: false,
    isSuccess: true,
    refetch: vi.fn(),
  } as Record<string, unknown>,
  images: {} as Record<string, unknown>,
  apiDownload: vi.fn(),
  loadMore: vi.fn(),
  refetch: vi.fn(),
  deleteMutate: vi.fn(),
}));

vi.mock("@/queries/use-workspaces", () => ({
  useWorkspaces: () => state.workspaces,
}));

vi.mock("@/queries/use-images", () => ({
  useImages: () => state.images,
  useDeleteImage: () => ({ mutateAsync: state.deleteMutate, isPending: false }),
  IMAGE_GALLERY_PAGE_SIZE: 24,
}));

// The gallery reuses the card's 120-char truncation; mocking it keeps the
// card module (and its polling hooks) out of this suite.
vi.mock("@/components/chat/image-request-card", () => ({
  truncateImagePrompt: (prompt: string) => {
    const chars = Array.from(prompt);
    return chars.length > 120 ? `${chars.slice(0, 120).join("")}…` : prompt;
  },
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiDownload: (...args: unknown[]) => state.apiDownload(...args) };
});

const WS_ID = "w1";

function galleryRow(overrides: Partial<ImageGalleryRowView> = {}): ImageGalleryRowView {
  return {
    imageId: "cccccccc-0000-4000-8000-0000000000c1",
    requestId: "bbbbbbbb-0000-4000-8000-0000000000b1",
    chatId: null,
    engine: "a1111",
    prompt: "MASKED:draw a cat",
    status: "succeeded",
    progress: 100,
    errorCode: null,
    mimeType: "image/png",
    sizeBytes: 14,
    width: 512,
    height: 512,
    costCents: 2,
    currency: "USD",
    createdAt: "2026-12-08T08:00:00.000Z",
    ...overrides,
  };
}

function imagesState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    items: [galleryRow()],
    quota: { usedBytes: 0, capBytes: null },
    isLoading: false,
    isError: false,
    isFetchingNextPage: false,
    hasMore: false,
    loadMore: state.loadMore,
    refetch: state.refetch,
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/images",
    component: () => (
      <SidebarProvider>
        <ImagesPage />
      </SidebarProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <p>Chat</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute, indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/images"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.workspaces = {
    data: [{ id: "w1", name: "A" }],
    isLoading: false,
    isError: false,
    isSuccess: true,
    refetch: vi.fn(),
  };
  state.images = imagesState();
  state.loadMore = vi.fn();
  state.refetch = vi.fn();
  state.deleteMutate = vi.fn(async () => undefined);
  state.apiDownload = vi.fn(async () => ({
    blob: new Blob(["image-bytes"], { type: "image/png" }),
    filename: null,
  }));
  URL.createObjectURL = vi.fn(() => "blob:gallery-image");
  URL.revokeObjectURL = vi.fn();
  localStorage.setItem("lastWorkspaceId", "w1");
});

afterEach(() => {
  localStorage.clear();
});

describe("ImagesPage", () => {
  it("renders a 1:1 tile per row with the cost/provenance meta strip", async () => {
    state.images = imagesState({
      items: [
        galleryRow(),
        galleryRow({
          imageId: "cccccccc-0000-4000-8000-0000000000c2",
          engine: "openai",
        }),
      ],
    });

    renderPage();

    expect(await screen.findAllByRole("img")).toHaveLength(2);
    // One privacy badge per tile; cost rides the same meta strip.
    expect(screen.getAllByTestId("privacy-badge")).toHaveLength(2);
    // Bytes come from apiDownload, never an <img src="/api/…">.
    expect(state.apiDownload).toHaveBeenCalledWith(
      `/workspaces/${WS_ID}/images/${galleryRow().imageId}/content`,
    );
  });

  it("truncates the tile's accessible name from the masked prompt", async () => {
    const longPrompt = `MASKED:${"a".repeat(200)}`;
    state.images = imagesState({ items: [galleryRow({ prompt: longPrompt })] });

    renderPage();

    const tile = await screen.findByRole("button", {
      name: `${longPrompt.slice(0, 7)}${"a".repeat(113)}…`,
    });
    expect(tile).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain(longPrompt);
  });

  it("opens the preview dialog with the already-fetched blob", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("img"));
    expect(
      await screen.findByText(i18n.t("image.gallery.previewTitle")),
    ).toBeInTheDocument();
    // The dialog reuses the tile's object URL: no second download.
    expect(state.apiDownload).toHaveBeenCalledTimes(1);
  });

  it("renders the empty state with the Open chat CTA", async () => {
    state.images = imagesState({ items: [] });
    renderPage();

    expect(await screen.findByText(i18n.t("image.gallery.emptyTitle"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("image.gallery.emptyBody"))).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: i18n.t("image.gallery.emptyCta") }),
    ).toBeInTheDocument();
  });

  it("renders eight skeletons while the list loads", async () => {
    state.images = imagesState({ items: [], isLoading: true });
    renderPage();

    await waitFor(() => {
      // Eight tile skeletons in the real grid plus the quota-line skeleton.
      expect(document.querySelectorAll(".animate-pulse")).toHaveLength(9);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("renders the load error with a retry that refetches", async () => {
    state.images = imagesState({ items: [], isError: true });
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: i18n.t("common.retry") }),
    );
    expect(state.refetch).toHaveBeenCalled();
  });

  it("renders the no-workspace line when the shell has no workspace", async () => {
    state.workspaces = {
      data: [] as unknown[],
      isLoading: false,
      isError: false,
      isSuccess: true,
      refetch: vi.fn(),
    };
    state.images = imagesState({ items: [] });
    renderPage();

    expect(await screen.findByText(i18n.t("image.gallery.noWorkspace"))).toBeInTheDocument();
  });

  it("shows the partial placeholder when a tile's content 404s", async () => {
    state.apiDownload = vi.fn(async () => {
      throw new Error("404");
    });
    renderPage();

    expect(
      await screen.findByText(i18n.t("image.gallery.previewUnavailable")),
    ).toBeInTheDocument();
  });

  it("confirms a delete and hides the tile immediately", async () => {
    renderPage();

    const prompt = "MASKED:draw a cat";
    fireEvent.click(
      await screen.findByRole("button", {
        name: i18n.t("image.gallery.deleteAria", { prompt }),
      }),
    );

    expect(
      await screen.findByText(i18n.t("image.gallery.deleteTitle")),
    ).toBeInTheDocument();
    expect(screen.getByText(i18n.t("image.gallery.deleteBody"))).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("image.gallery.deleteConfirm") }),
    );

    await waitFor(() =>
      expect(state.deleteMutate).toHaveBeenCalledWith(galleryRow().imageId),
    );
    // Soft delete: the tile leaves the grid without waiting for the refetch.
    await waitFor(() => expect(screen.queryByRole("img")).toBeNull());
  });

  it("shows the capped quota line from the server aggregate", async () => {
    state.images = imagesState({
      quota: { usedBytes: 2 * 1024 * 1024, capBytes: 1024 * 1024 * 1024 },
    });
    renderPage();

    expect(
      await screen.findByText(
        i18n.t("image.gallery.quota", { used: "2.0 MB", cap: "1.0 GB" }),
      ),
    ).toBeInTheDocument();
  });

  it("shows the unlimited quota line when the cap is null", async () => {
    state.images = imagesState({
      quota: { usedBytes: 512 * 1024, capBytes: null },
    });
    renderPage();

    expect(
      await screen.findByText(
        i18n.t("image.gallery.quotaUnlimited", { used: "512.0 KB" }),
      ),
    ).toBeInTheDocument();
  });

  it("loads the next cursor page from the Load more button", async () => {
    state.images = imagesState({ hasMore: true });
    renderPage();

    fireEvent.click(
      await screen.findByRole("button", { name: i18n.t("image.gallery.loadMore") }),
    );
    expect(state.loadMore).toHaveBeenCalledTimes(1);
  });
});

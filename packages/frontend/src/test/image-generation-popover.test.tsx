// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  models: [] as Array<Record<string, unknown>>,
  modelsLoading: false,
  modelsError: false,
  refetch: vi.fn(),
  createMutate: vi.fn(),
  cancelMutate: vi.fn(),
  status: undefined as unknown,
  list: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/queries/use-image-models", () => ({
  useImageModels: () => ({
    data: state.models,
    isLoading: state.modelsLoading,
    isError: state.modelsError,
    refetch: state.refetch,
  }),
}));

vi.mock("@/queries/use-images", () => ({
  useCreateImageRequest: () => ({ mutate: state.createMutate, isPending: false }),
  useImageRequestStatus: () =>
    state.status ?? { data: undefined, isError: false, refetch: vi.fn() },
  useChatImages: () => ({ data: state.list, isLoading: false, isError: false }),
  useCancelImageRequest: () => ({ mutate: state.cancelMutate, isPending: false }),
}));

vi.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    code: string | undefined;
    constructor(status: number, message: string, code?: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError,
    apiDownload: vi.fn(async () => ({
      blob: new Blob(["image-bytes"], { type: "image/png" }),
      filename: null,
    })),
  };
});

import "@/i18n";
import { i18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import {
  ImageGenerationPopover,
  sizePresetsFor,
} from "@/components/chat/image-generation-popover";
import { ImageRequestCards } from "@/components/chat/image-request-cards";

const CHAT_ID = "dddddddd-0000-4000-8000-0000000000d1";

const OPENAI_MODEL = {
  id: "model-openai-1",
  providerId: "prov-openai",
  providerName: "OpenAI",
  name: "gpt-image-1",
  model: "gpt-image-1",
  engine: "openai",
  pricePerImage: 0.04,
  isLocal: false,
};

const A1111_MODEL = {
  id: "model-a1111-1",
  providerId: "prov-a1111",
  providerName: "Local A1111",
  name: "sd15",
  model: "sd15",
  engine: "a1111",
  pricePerImage: null,
  isLocal: true,
};

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  state.models = [OPENAI_MODEL];
  state.modelsLoading = false;
  state.modelsError = false;
  state.createMutate = vi.fn();
  state.cancelMutate = vi.fn();
  state.status = undefined;
  state.list = [];
  window.localStorage.clear();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub;
  URL.createObjectURL = vi.fn(() => "blob:image-1");
  URL.revokeObjectURL = vi.fn();
});

function openPanel() {
  const trigger = screen.getByRole("button", { name: i18n.t("image.composer.button") });
  fireEvent.click(trigger);
  return screen.getByRole("dialog");
}

const SETTINGS_PROBE_TEXT = "Provider settings panel";

interface PopoverTestProps {
  workspaceId?: string | null;
  chatId?: string | null;
  disabled?: boolean;
}

/** The empty-state CTA is a TanStack `Link`, so every render needs a router. */
async function renderPopover(props: PopoverTestProps = {}, basepath?: string) {
  const workspaceId = props.workspaceId === undefined ? "ws-1" : props.workspaceId;
  const chatId = props.chatId === undefined ? CHAT_ID : props.chatId;
  const disabled = props.disabled ?? false;
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <ImageGenerationPopover
        workspaceId={workspaceId}
        chatId={chatId}
        disabled={disabled}
      />
    ),
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => <p>{SETTINGS_PROBE_TEXT}</p>,
  });
  const history = createMemoryHistory({
    initialEntries: [basepath ? `${basepath.replace(/\/+$/, "")}/` : "/"],
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, settingsRoute]),
    history,
    ...(basepath ? { basepath } : {}),
  });
  await router.load();
  const result = render(<RouterProvider router={router} />);
  await screen.findByRole("button", { name: i18n.t("image.composer.button") });
  return { ...result, router };
}

describe("ImageGenerationPopover", () => {
  it("submits one request for one prompt and sends the engine's default preset", async () => {
    await renderPopover();
    const panel = openPanel();

    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.promptLabel")), {
      target: { value: "a cat riding a bike" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.submit") }),
    );

    expect(state.createMutate).toHaveBeenCalledTimes(1);
    expect(state.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: CHAT_ID,
        modelId: "model-openai-1",
        prompt: "a cat riding a bike",
        count: 1,
        width: 1024,
        height: 1024,
      }),
      expect.any(Object),
    );
  });

  it("maps a 400 image.quota_exceeded submit to the workspace-full copy (D-25)", async () => {
    await renderPopover();
    const panel = openPanel();

    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.promptLabel")), {
      target: { value: "a cat riding a bike" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.submit") }),
    );
    expect(state.createMutate).toHaveBeenCalledTimes(1);

    const config = state.createMutate.mock.calls[0]![1] as {
      onError: (error: unknown) => void;
    };
    act(() => {
      config.onError(new ApiError(400, "workspace full", "image.quota_exceeded"));
    });

    // The submit seam shows the workspace-at-cap copy, never the per-image one.
    expect(within(panel).getByRole("alert").textContent).toBe(
      i18n.t("image.errors.quotaSubmit"),
    );
  });

  it("blocks generation without a conversation and never opens the panel", async () => {
    await renderPopover({ chatId: null });
    const trigger = screen.getByRole("button", { name: i18n.t("image.composer.button") });

    expect(trigger).toHaveAttribute("aria-disabled", "true");
    expect(trigger).toHaveAttribute("title", i18n.t("image.composer.noThread"));

    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows promptRequired for a whitespace-only prompt and never posts", async () => {
    await renderPopover();
    const panel = openPanel();

    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.promptLabel")), {
      target: { value: "   " },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.submit") }),
    );

    expect(state.createMutate).not.toHaveBeenCalled();
    expect(within(panel).getByRole("alert").textContent).toBe(
      i18n.t("image.composer.promptRequired"),
    );
  });

  it("shows the A1111-only advanced fields only when the engine is a1111", async () => {
    state.models = [A1111_MODEL];
    const { unmount } = await renderPopover();
    const panel = openPanel();
    expect(
      within(panel).getByRole("button", { name: i18n.t("image.composer.advanced") }),
    ).toBeTruthy();
    unmount();

    state.models = [OPENAI_MODEL];
    await renderPopover();
    const openaiPanel = openPanel();
    expect(
      within(openaiPanel).queryByRole("button", { name: i18n.t("image.composer.advanced") }),
    ).toBeNull();
  });

  it("shows the no-model empty state and routes to provider settings", async () => {
    state.models = [];
    const { router } = await renderPopover();
    const panel = openPanel();
    expect(panel.textContent).toContain(i18n.t("image.composer.noModels"));
    const link = within(panel).getByRole("link", {
      name: i18n.t("image.composer.openProviders"),
    });
    expect(link.getAttribute("href")).toBe("/settings/provider");
    expect(within(panel).queryByRole("combobox")).toBeNull();

    fireEvent.click(link);

    expect(await screen.findByText(SETTINGS_PROBE_TEXT)).toBeTruthy();
    expect(router.state.location.pathname).toBe("/settings/provider");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("prefixes the empty-state provider link with the configured router base path", async () => {
    state.models = [];
    const { router } = await renderPopover({}, "/next");
    const panel = openPanel();
    const link = within(panel).getByRole("link", {
      name: i18n.t("image.composer.openProviders"),
    });
    expect(link.getAttribute("href")).toBe("/next/settings/provider");

    fireEvent.click(link);

    expect(await screen.findByText(SETTINGS_PROBE_TEXT)).toBeTruthy();
    expect(router.state.location.pathname).toBe("/settings/provider");
  });

  it("renders one card for one chat-scoped row (tracer: one prompt -> one card)", async () => {
    state.list = [
      {
        imageId: "img-1",
        requestId: "req-1",
        chatId: CHAT_ID,
        engine: "a1111",
        prompt: "MASKED:a cat",
        status: "succeeded",
        progress: 100,
        errorCode: null,
        mimeType: "image/png",
        sizeBytes: 12,
        width: 512,
        height: 512,
        costCents: 2,
        currency: "USD",
        createdAt: "2026-12-08T08:00:00.000Z",
      },
    ];
    state.status = {
      data: {
        requestId: "req-1",
        images: [
          {
            imageId: "img-1",
            status: "succeeded",
            progress: 100,
            errorCode: null,
            mimeType: "image/png",
            sizeBytes: 12,
            width: 512,
            height: 512,
            costCents: 2,
            currency: "USD",
          },
        ],
      },
      isError: false,
      refetch: vi.fn(),
    };

    render(<ImageRequestCards workspaceId="ws-1" chatId={CHAT_ID} />);

    expect(await screen.findByRole("img")).toBeInTheDocument();
    expect(screen.getByText(i18n.t("image.card.title"))).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("alt")).toBe(
      i18n.t("image.card.alt", { prompt: "MASKED:a cat" }),
    );
  });

  it("offers exactly the UI-SPEC preset set for each engine", () => {
    expect(sizePresetsFor("openai").map((preset) => preset.label)).toEqual([
      "1024×1024",
      "1024×1792",
      "1792×1024",
    ]);
    expect(sizePresetsFor("gemini").map((preset) => preset.label)).toEqual([
      "1:1 (1024×1024)",
      "4:3 (1365×1024)",
      "3:2 (1536×1024)",
      "16:9 (1792×1024)",
      "9:16 (1024×1792)",
    ]);
    expect(sizePresetsFor("a1111").map((preset) => preset.label)).toEqual([
      "512×512",
      "768×768",
      "1024×1024",
      "1024×1536",
      "1536×1024",
    ]);
  });

  it("reopens on the last model used in the workspace when it is still available", async () => {
    window.localStorage.setItem("simmetric.lastImageModel:ws-1", A1111_MODEL.id);
    state.models = [OPENAI_MODEL, A1111_MODEL];

    await renderPopover();
    const panel = openPanel();
    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.promptLabel")), {
      target: { value: "a dog" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.submit") }),
    );

    expect(state.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: A1111_MODEL.id, width: 512, height: 512 }),
      expect.any(Object),
    );
  });

  it("submits the A1111-only fields and no unsupported parameter for a remote engine", async () => {
    state.models = [A1111_MODEL];
    await renderPopover();
    const panel = openPanel();

    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.promptLabel")), {
      target: { value: "a castle" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.advanced") }),
    );
    fireEvent.change(
      within(panel).getByLabelText(i18n.t("image.composer.negativePrompt")),
      { target: { value: "blurry" } },
    );
    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.seed")), {
      target: { value: "42" },
    });
    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.steps")), {
      target: { value: "20" },
    });
    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.cfgScale")), {
      target: { value: "7" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.submit") }),
    );

    expect(state.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        negativePrompt: "blurry",
        seed: 42,
        steps: 20,
        cfgScale: 7,
      }),
      expect.any(Object),
    );
  });

  it("rejects a non-numeric seed and never posts", async () => {
    state.models = [A1111_MODEL];
    await renderPopover();
    const panel = openPanel();

    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.promptLabel")), {
      target: { value: "a castle" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.advanced") }),
    );
    fireEvent.change(within(panel).getByLabelText(i18n.t("image.composer.seed")), {
      target: { value: "abc" },
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: i18n.t("image.composer.submit") }),
    );

    expect(state.createMutate).not.toHaveBeenCalled();
    expect(within(panel).getByRole("alert").textContent).toBe(
      i18n.t("image.composer.seedInvalid"),
    );
  });
});

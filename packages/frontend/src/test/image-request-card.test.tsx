// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  status: undefined as unknown,
  list: [] as unknown[],
  cancelMutate: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("@/queries/use-images", () => ({
  useImageRequestStatus: () =>
    state.status ?? { data: undefined, isError: false, refetch: state.refetch },
  useCancelImageRequest: () => ({ mutate: state.cancelMutate, isPending: false }),
  useChatImages: () => ({ data: state.list, isError: false }),
  useCreateImageRequest: () => ({ mutate: vi.fn(), isPending: false }),
  imagePollInterval: () => false,
}));

vi.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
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
import {
  ImageRequestCard,
  truncateImagePrompt,
} from "@/components/chat/image-request-card";
import { ImageRequestCards } from "@/components/chat/image-request-cards";
import type { ImageGalleryRowView } from "@/lib/image-types";

const WS_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const CHAT_ID = "dddddddd-0000-4000-8000-0000000000d1";
const REQ_1 = "bbbbbbbb-0000-4000-8000-0000000000b1";
const REQ_2 = "bbbbbbbb-0000-4000-8000-0000000000b2";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Row = Record<string, unknown>;

function galleryRow(overrides: Row = {}): ImageGalleryRowView {
  return {
    imageId: "cccccccc-0000-4000-8000-0000000000c1",
    requestId: REQ_1,
    chatId: CHAT_ID,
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
  } as unknown as ImageGalleryRowView;
}

function statusRow(overrides: Row = {}): Row {
  return {
    imageId: "cccccccc-0000-4000-8000-0000000000c1",
    status: "succeeded",
    progress: 100,
    errorCode: null,
    mimeType: "image/png",
    sizeBytes: 14,
    width: 512,
    height: 512,
    costCents: 2,
    currency: "USD",
    ...overrides,
  };
}

function statusFor(requestId: string, images: Row[]) {
  return { data: { requestId, images }, isError: false, refetch: state.refetch };
}

beforeEach(() => {
  state.status = undefined;
  state.list = [];
  state.cancelMutate = vi.fn();
  state.refetch = vi.fn();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub;
  URL.createObjectURL = vi.fn(() => "blob:image-1");
  URL.revokeObjectURL = vi.fn();
});

describe("ImageRequestCard", () => {
  it("shows per-image progress and offers cancel only while a row is active", async () => {
    const running = galleryRow({ status: "running", progress: 40 });
    state.status = statusFor(REQ_1, [statusRow({ status: "running", progress: 40 })]);

    render(
      <ImageRequestCard workspaceId={WS_ID} requestId={REQ_1} initialRows={[running]} />,
    );

    expect(await screen.findByRole("progressbar")).toBeInTheDocument();
    const cancel = screen.getByRole("button", { name: i18n.t("image.card.cancel") });
    fireEvent.click(cancel);
    expect(state.cancelMutate).toHaveBeenCalledTimes(1);
  });

  it("does not offer cancel once every row is terminal", () => {
    state.status = statusFor(REQ_1, [statusRow()]);
    render(
      <ImageRequestCard workspaceId={WS_ID} requestId={REQ_1} initialRows={[galleryRow()]} />,
    );
    expect(
      screen.queryByRole("button", { name: i18n.t("image.card.cancel") }),
    ).toBeNull();
  });

  it("derives provenance and cost from the stored row, side by side for mixed outcomes", async () => {
    const local = galleryRow({ imageId: "img-local", engine: "a1111", status: "succeeded" });
    const remote = galleryRow({
      imageId: "img-remote",
      engine: "openai",
      status: "failed",
      errorCode: "image.engine_unreachable",
      progress: 100,
    });
    state.status = statusFor(REQ_1, [
      statusRow({ imageId: "img-local" }),
      statusRow({
        imageId: "img-remote",
        status: "failed",
        errorCode: "image.engine_unreachable",
      }),
    ]);

    render(
      <ImageRequestCard
        workspaceId={WS_ID}
        requestId={REQ_1}
        initialRows={[local, remote]}
      />,
    );

    // The failed row keeps its typed copy; the local sibling still renders.
    expect(screen.getByText(i18n.t("image.errors.engineUnreachable"))).toBeTruthy();
    expect(await screen.findByRole("img")).toBeInTheDocument();

    // Provenance comes from the ROW's engine, never from a selected model.
    expect(screen.getByText(i18n.t("chat.privacy.airGapped"))).toBeTruthy();
  });

  it("renders the persist-time quota copy for a row failed with image.quota_exceeded (D-25)", () => {
    const failed = galleryRow({
      status: "failed",
      errorCode: "image.quota_exceeded",
      progress: 100,
    });
    state.status = statusFor(REQ_1, [
      statusRow({ status: "failed", errorCode: "image.quota_exceeded" }),
    ]);

    render(
      <ImageRequestCard workspaceId={WS_ID} requestId={REQ_1} initialRows={[failed]} />,
    );

    // The per-image persist copy, never the submit-time workspace copy.
    expect(screen.getByText(i18n.t("image.errors.quotaImage"))).toBeTruthy();
    expect(screen.queryByText(i18n.t("image.errors.quotaSubmit"))).toBeNull();
  });

  it("builds alt text from the stored masked prompt truncated to 120 characters", async () => {
    const longPrompt = `MASKED:${"a".repeat(200)}`;
    state.status = statusFor(REQ_1, [statusRow()]);
    render(
      <ImageRequestCard
        workspaceId={WS_ID}
        requestId={REQ_1}
        initialRows={[galleryRow({ prompt: longPrompt })]}
      />,
    );

    const image = await screen.findByRole("img");
    const expected = i18n.t("image.card.alt", {
      prompt: truncateImagePrompt(longPrompt),
    });
    expect(image.getAttribute("alt")).toBe(expected);
    expect(expected.endsWith("…")).toBe(true);
    // The full draft is never rendered anywhere in the card.
    expect(document.body.textContent ?? "").not.toContain(longPrompt);
  });

  it("renders a card-level load error with a retry without hiding a succeeded sibling", async () => {
    state.status = { data: undefined, isError: true, refetch: state.refetch };
    render(
      <ImageRequestCard workspaceId={WS_ID} requestId={REQ_1} initialRows={[galleryRow()]} />,
    );

    expect(screen.getByText(i18n.t("image.card.loadError"))).toBeTruthy();
    expect(await screen.findByRole("img")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("image.card.retry") }));
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });

  it("renders the unavailable placeholder when the request has no rows", () => {
    render(<ImageRequestCard workspaceId={WS_ID} requestId={REQ_1} initialRows={[]} />);
    expect(screen.getByText(i18n.t("image.card.unavailable"))).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("ImageRequestCards (reload hydration)", () => {
  it("mounts one card per request, grouped by requestId", async () => {
    state.list = [
      galleryRow({ imageId: "img-1", requestId: REQ_1 }),
      galleryRow({
        imageId: "img-2",
        requestId: REQ_2,
        engine: "openai",
        createdAt: "2026-12-08T09:00:00.000Z",
      }),
    ];
    state.status = undefined;

    render(<ImageRequestCards workspaceId={WS_ID} chatId={CHAT_ID} />);

    expect(await screen.findAllByRole("img")).toHaveLength(2);
    expect(screen.getAllByText(i18n.t("image.card.title"))).toHaveLength(2);
  });

  it("renders nothing for a new chat with no rows", () => {
    state.list = [];
    const { container } = render(
      <ImageRequestCards workspaceId={WS_ID} chatId={CHAT_ID} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { Composer, type ComposerProps } from "@/components/chat/composer";
import type { AttachedDocument } from "@/components/chat/use-chat-attachment";
import type { CustomSkillRow } from "@/lib/skill-row-normalize";

const idleAttachment = {
  documents: [] as AttachedDocument[],
  canAttach: true,
};

function attachedDocument(overrides: Partial<AttachedDocument> = {}): AttachedDocument {
  return {
    key: "k1",
    id: "d1",
    name: "Manuale.pdf",
    status: "ready",
    progress: 100,
    error: null,
    ...overrides,
  };
}

// cmdk/Radix measure their surfaces in the browser; jsdom has neither API.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type FakeResultEvent = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
};
type FakeErrorEvent = { error: string };

/** The hook only needs a constructor-shaped global (it casts `window` itself). */
class FakeSpeechRecognition {
  static instances: FakeSpeechRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onresult: ((event: FakeResultEvent) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: FakeErrorEvent) => void) | null = null;

  constructor() {
    FakeSpeechRecognition.instances.push(this);
  }

  start(): void {}
  stop(): void {}
  abort(): void {}
}

function makeSkill(overrides: Partial<CustomSkillRow> = {}): CustomSkillRow {
  const slug = overrides.slug ?? "riassumi";
  return {
    id: `id-${slug}`,
    slug,
    name: "Riassumi",
    description: "Riassume un documento",
    scope: "global",
    workspaceId: null,
    isEnabled: true,
    template: "{{body}}",
    defaultParams: {},
    inputSchema: {},
    createdBy: null,
    ...overrides,
  };
}

const invocableSkills: CustomSkillRow[] = [
  makeSkill({ slug: "riassumi", name: "Riassumi", description: "Riassume un documento" }),
  makeSkill({ slug: "traduci", name: "Traduci", description: "Traduce un testo" }),
];

function baseProps(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return {
    onSend: vi.fn(),
    onStop: vi.fn(),
    isStreaming: false,
    focusKey: "c1",
    attachment: idleAttachment,
    onAttachFiles: vi.fn(),
    onRemoveAttachment: vi.fn(),
    ...overrides,
  };
}

function makeClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderComposer(overrides: Partial<ComposerProps> = {}) {
  const props = baseProps(overrides);
  const client = makeClient();
  const element = (next: ComposerProps) => (
    <QueryClientProvider client={client}>
      <Composer {...next} />
    </QueryClientProvider>
  );
  const view = render(element(props));
  return {
    props,
    container: document.body,
    unmount: view.unmount,
    rerender: (next: Partial<ComposerProps> = {}) => {
      const nextProps = baseProps({ ...overrides, ...next });
      view.rerender(element(nextProps));
      return nextProps;
    },
  };
}

/**
 * The palette links to /skills, so opening it needs a router. The `/skills`
 * route exists (as a no-op) so `<Link>` resolves against a real route tree.
 */
async function renderComposerRouted(overrides: Partial<ComposerProps> = {}) {
  const props = baseProps(overrides);
  const rootRoute = createRootRoute({ component: () => <Composer {...props} /> });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const skillsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/skills",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, skillsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { props };
}

function textarea(): HTMLTextAreaElement {
  return screen.getByPlaceholderText("Invia un messaggio...") as HTMLTextAreaElement;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  FakeSpeechRecognition.instances = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Composer", () => {
  it("sends on Enter and clears the input", () => {
    const { props } = renderComposer({ focusKey: "new" });
    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(props.onSend).toHaveBeenCalledWith("Ciao");
    expect(box.value).toBe("");
  });

  it("shows stop while streaming and calls onStop", () => {
    const { props } = renderComposer({ isStreaming: true });
    fireEvent.click(screen.getByRole("button", { name: "Interrompi generazione" }));
    expect(props.onStop).toHaveBeenCalled();
  });

  it("attaches every selected file through onAttachFiles", () => {
    const { props, container } = renderComposer();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.multiple).toBe(true);
    const files = [
      new File(["x"], "A.pdf", { type: "application/pdf" }),
      new File(["y"], "B.pdf", { type: "application/pdf" }),
    ];
    fireEvent.change(input, { target: { files } });
    expect(props.onAttachFiles).toHaveBeenCalledWith(files);
  });

  // 261205-jg3 (D-07): the picker hint advertises images alongside the
  // document types — the server fileFilter remains the authority.
  it("advertises the supported types on the file picker, images included", () => {
    const { container } = renderComposer();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe(
      ".pdf,.md,.txt,.csv,.docx,.xls,.xlsx,image/png,image/jpeg,image/webp,image/tiff",
    );
    for (const mime of ["image/png", "image/jpeg", "image/webp", "image/tiff"]) {
      expect(input.accept).toContain(mime);
    }
  });

  it("blocks the send while any attachment is processing and allows it when ready", () => {
    const processing = vi.fn();
    const { unmount } = renderComposer({
      onSend: processing,
      attachment: {
        documents: [attachedDocument({ id: null, status: "processing", progress: 50 })],
        canAttach: true,
      },
    });
    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(processing).not.toHaveBeenCalled();
    expect(screen.getByText("Manuale.pdf")).toBeTruthy();
    unmount();

    const ready = vi.fn();
    renderComposer({
      onSend: ready,
      attachment: { documents: [attachedDocument()], canAttach: true },
    });
    const readyBox = textarea();
    fireEvent.change(readyBox, { target: { value: "Ciao" } });
    fireEvent.keyDown(readyBox, { key: "Enter" });
    expect(ready).toHaveBeenCalledWith("Ciao");
  });

  it("disables the paperclip while streaming", () => {
    renderComposer({ isStreaming: true });
    expect(
      (screen.getByRole("button", { name: i18n.t("chat.attachment.add") }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("disables the paperclip once the five-document cap is reached", () => {
    renderComposer({
      attachment: {
        documents: Array.from({ length: 5 }, (_, index) =>
          attachedDocument({ key: `k${index}`, id: `d${index}`, name: `F${index}.pdf` }),
        ),
        canAttach: false,
      },
    });
    expect(
      (screen.getByRole("button", { name: i18n.t("chat.attachment.add") }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      screen.getByText(i18n.t("chat.attachment.maxReached", { max: 5 })),
    ).toBeInTheDocument();
  });

  it("shows the file and blocks the send while it is uploading", () => {
    const onSend = vi.fn();
    renderComposer({
      onSend,
      attachment: {
        documents: [
          attachedDocument({ id: null, status: "uploading", progress: 30 }),
        ],
        canAttach: true,
      },
    });
    expect(screen.getByText("Manuale.pdf")).toBeTruthy();
    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not block the send when the only attachment is cancelled", () => {
    const onSend = vi.fn();
    renderComposer({
      onSend,
      attachment: {
        documents: [attachedDocument({ status: "cancelled" })],
        canAttach: true,
      },
    });
    expect(screen.getByText(i18n.t("chat.attachment.cancelled"))).toBeInTheDocument();
    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("Ciao");
  });

  it("renders the model slot, the paperclip and the knowledge trigger", () => {
    renderComposer({ modelSlot: <span data-testid="model-slot">modello</span> });
    expect(screen.getByTestId("model-slot")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: i18n.t("chat.attachment.add") }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: i18n.t("chat.knowledge.open") }),
    ).toBeInTheDocument();
  });

  it("keeps the shipped file-chip status text and remove control", () => {
    renderComposer({
      attachment: {
        documents: [
          attachedDocument({ id: null, status: "uploading", progress: 30 }),
        ],
        canAttach: true,
      },
    });
    expect(screen.getByText("Manuale.pdf")).toBeInTheDocument();
    expect(
      screen.getByText(i18n.t("chat.attachment.uploading", { progress: 30 })),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: i18n.t("chat.attachment.remove") }),
    ).toBeInTheDocument();
  });

  it.each([
    ["uploading", "chat.attachment.blockedProcessing", null],
    ["processing", "chat.attachment.blockedProcessing", null],
    ["error", "chat.attachment.blockedError", "upload boom"],
  ] as const)(
    "explains why a %s attachment blocks the send and still disables send",
    (status, key, error) => {
      const onSend = vi.fn();
      renderComposer({
        onSend,
        attachment: {
          documents: [attachedDocument({ id: null, status, progress: 0, error })],
          canAttach: true,
        },
      });
      expect(screen.getByText(i18n.t(key, { name: "Manuale.pdf" }))).toBeInTheDocument();
      const box = textarea();
      fireEvent.change(box, { target: { value: "Ciao" } });
      fireEvent.keyDown(box, { key: "Enter" });
      expect(onSend).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: i18n.t("chat.send") })).toBeDisabled();
    },
  );

  it("routes the chip retry button to onRetryAttachment with the document key", () => {
    const onRetryAttachment = vi.fn();
    renderComposer({
      attachment: {
        documents: [
          attachedDocument({ key: "k9", id: null, status: "error", error: "upload boom" }),
        ],
        canAttach: true,
      },
      onRetryAttachment,
    });
    expect(screen.getByText(i18n.t("chat.attachment.blockedError", { name: "Manuale.pdf" })))
      .toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: i18n.t("chat.attachment.retry") }),
    );
    expect(onRetryAttachment).toHaveBeenCalledWith("k9");
  });

  it.each(["ready", "cancelled"] as const)(
    "sends with a %s attachment and shows no blocking explanation",
    (status) => {
      const onSend = vi.fn();
      renderComposer({
        onSend,
        attachment: {
          documents: [attachedDocument({ id: status === "ready" ? "d1" : null, status })],
          canAttach: true,
        },
      });
      expect(
        screen.queryByText(i18n.t("chat.attachment.blockedProcessing", { name: "Manuale.pdf" })),
      ).toBeNull();
      expect(
        screen.queryByText(i18n.t("chat.attachment.blockedError", { name: "Manuale.pdf" })),
      ).toBeNull();
      const box = textarea();
      fireEvent.change(box, { target: { value: "Ciao" } });
      fireEvent.keyDown(box, { key: "Enter" });
      expect(onSend).toHaveBeenCalledWith("Ciao");
    },
  );

  it("renders one removable chip per attached document and removes by key", () => {
    const onRemoveAttachment = vi.fn();
    renderComposer({
      attachment: {
        documents: [
          attachedDocument({ key: "k1", id: "d1", name: "A.pdf" }),
          attachedDocument({ key: "k2", id: "d2", name: "B.pdf" }),
        ],
        canAttach: true,
      },
      onRemoveAttachment,
    });

    expect(screen.getByText("A.pdf")).toBeInTheDocument();
    expect(screen.getByText("B.pdf")).toBeInTheDocument();
    const removeButtons = screen.getAllByRole("button", {
      name: i18n.t("chat.attachment.remove"),
    });
    expect(removeButtons).toHaveLength(2);
    fireEvent.click(removeButtons[1] as HTMLButtonElement);
    expect(onRemoveAttachment).toHaveBeenCalledWith("k2");
  });

  it("opens the anchored knowledge picker from the trigger", async () => {
    renderComposer();
    const trigger = screen.getByRole("button", { name: i18n.t("chat.knowledge.open") });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);

    expect(await screen.findByTestId("archive-attach-picker-panel")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("renders no chips row when nothing is attached", () => {
    renderComposer();
    expect(screen.queryByTestId("archive-attach-picker")).toBeNull();
    expect(
      screen.queryByRole("button", { name: i18n.t("chat.attachment.remove") }),
    ).toBeNull();
  });

  it("renders the file chips first, then archive chips in selection order", () => {
    renderComposer({
      attachment: { documents: [attachedDocument()], canAttach: true },
      archiveIds: ["a1", "a2"],
    });

    const fileChip = screen.getByText("Manuale.pdf");
    // Exactly one wrapper, no matter how many ids are selected (D-05).
    const archiveChips = screen.getByTestId("archive-attach-picker");
    expect(
      within(archiveChips).getAllByRole("button", { name: i18n.t("chat.knowledge.remove") }),
    ).toHaveLength(2);
    expect(
      within(archiveChips)
        .getAllByText(/^a[12]$/)
        .map((node) => node.textContent),
    ).toEqual(["a1", "a2"]);
    expect(
      fileChip.compareDocumentPosition(archiveChips) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("removes an archive chip through onToggleArchive", () => {
    const onToggleArchive = vi.fn();
    renderComposer({ archiveIds: ["a1", "a2"], onToggleArchive });

    const removeButtons = screen.getAllByRole("button", {
      name: i18n.t("chat.knowledge.remove"),
    });
    expect(removeButtons).toHaveLength(2);
    fireEvent.click(removeButtons[0] as HTMLButtonElement);

    expect(onToggleArchive).toHaveBeenCalledWith("a1");
  });

  it("returns focus to the textarea when the last archive chip is removed", () => {
    function StatefulComposer() {
      const [ids, setIds] = useState<string[]>(["a1"]);
      return (
        <Composer
          {...baseProps()}
          archiveIds={ids}
          onToggleArchive={(id) => setIds((current) => current.filter((item) => item !== id))}
        />
      );
    }
    render(
      <QueryClientProvider client={makeClient()}>
        <StatefulComposer />
      </QueryClientProvider>,
    );

    const remove = screen.getByRole("button", { name: i18n.t("chat.knowledge.remove") });
    remove.focus();
    expect(document.activeElement).toBe(remove);

    fireEvent.click(remove);

    expect(screen.queryByTestId("archive-attach-picker")).toBeNull();
    expect(document.activeElement).toBe(textarea());
  });

  it("renders no mic when the speech API is unavailable", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal("webkitSpeechRecognition", undefined);
    renderComposer();

    await act(async () => {});

    expect(
      screen.queryByRole("button", { name: i18n.t("chat.dictation.start") }),
    ).toBeNull();
  });

  it("shows the mic once the speech API resolves", async () => {
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    renderComposer();

    expect(
      await screen.findByRole("button", { name: i18n.t("chat.dictation.start") }),
    ).toBeInTheDocument();
  });

  it("inserts the transcript at the caret and never sends", async () => {
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    const { props } = renderComposer();
    const mic = await screen.findByRole("button", { name: i18n.t("chat.dictation.start") });
    const box = textarea();
    fireEvent.change(box, { target: { value: "Hello " } });
    box.setSelectionRange(6, 6);

    fireEvent.click(mic);

    const recognition = FakeSpeechRecognition.instances[0];
    expect(recognition).toBeDefined();
    const finalResult = Object.assign([{ transcript: "world" }], { isFinal: true });
    act(() => {
      recognition?.onresult?.({ resultIndex: 0, results: [finalResult] });
    });

    expect(box.value).toBe("Hello world");
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("keeps the typed suffix intact while the interim transcript grows", async () => {
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    const { props } = renderComposer();
    const mic = await screen.findByRole("button", { name: i18n.t("chat.dictation.start") });
    const box = textarea();
    fireEvent.change(box, { target: { value: "Ciao mondo" } });
    box.setSelectionRange(5, 5);

    fireEvent.click(mic);

    const recognition = FakeSpeechRecognition.instances[0];
    expect(recognition).toBeDefined();
    const firstInterim = Object.assign([{ transcript: "oggi" }], { isFinal: false });
    act(() => {
      recognition?.onresult?.({ resultIndex: 0, results: [firstInterim] });
    });
    expect(box.value).toBe("Ciao oggimondo");

    const secondInterim = Object.assign([{ transcript: "oggi belli" }], { isFinal: false });
    act(() => {
      recognition?.onresult?.({ resultIndex: 0, results: [secondInterim] });
    });
    expect(box.value).toBe("Ciao oggi bellimondo");
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it("shows a dictation alert when the microphone is denied", async () => {
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    renderComposer();
    const mic = await screen.findByRole("button", { name: i18n.t("chat.dictation.start") });

    fireEvent.click(mic);

    const recognition = FakeSpeechRecognition.instances[0];
    act(() => {
      recognition?.onerror?.({ error: "not-allowed" });
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(i18n.t("chat.dictation.denied"));
  });

  it("disables the mic while the field starts with a slash", async () => {
    vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
    await renderComposerRouted({ invocableSkills });
    const mic = await screen.findByRole("button", { name: i18n.t("chat.dictation.start") });

    fireEvent.change(textarea(), { target: { value: "/riassumi" } });

    expect(mic).toBeDisabled();
  });

  it("opens the palette on a leading slash and closes when it is deleted", async () => {
    const { props } = await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });

    const list = await screen.findByRole("listbox", {
      name: i18n.t("chat.skillsPalette.listLabel"),
    });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(props.onSend).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("closes the palette once a space is typed after the slug", async () => {
    await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });
    expect(
      await screen.findByRole("listbox", { name: i18n.t("chat.skillsPalette.listLabel") }),
    ).toBeInTheDocument();

    fireEvent.change(box, { target: { value: "/riassumi " } });

    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("clamps palette navigation at both ends", async () => {
    await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });
    expect(
      await screen.findByRole("listbox", { name: i18n.t("chat.skillsPalette.listLabel") }),
    ).toBeInTheDocument();

    const first = screen.getByTestId("skills-palette-item-riassumi");
    const second = screen.getByTestId("skills-palette-item-traduci");
    expect(first).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(second).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(second).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(first).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(first).toHaveAttribute("aria-selected", "true");
  });

  it("inserts the highlighted skill on Enter and never sends", async () => {
    const { props } = await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });
    expect(
      await screen.findByRole("listbox", { name: i18n.t("chat.skillsPalette.listLabel") }),
    ).toBeInTheDocument();

    fireEvent.keyDown(box, { key: "Enter" });

    expect(box.value).toBe("/riassumi ");
    expect(props.onSend).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("inserts a clicked skill, closes the palette and never sends", async () => {
    const { props } = await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });
    expect(
      await screen.findByRole("listbox", { name: i18n.t("chat.skillsPalette.listLabel") }),
    ).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "/ria" } });

    const row = await screen.findByTestId("skills-palette-item-riassumi");
    expect(screen.queryByTestId("skills-palette-item-traduci")).toBeNull();
    box.setSelectionRange(4, 4);

    fireEvent.click(row);

    expect(box.value).toBe("/riassumi ");
    expect(props.onSend).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("closes the palette on Escape and keeps the field value", async () => {
    await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });
    expect(
      await screen.findByRole("listbox", { name: i18n.t("chat.skillsPalette.listLabel") }),
    ).toBeInTheDocument();

    fireEvent.keyDown(box, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(box.value).toBe("/");
  });

  it("exposes the textarea as a combobox while the palette is open", async () => {
    await renderComposerRouted({ invocableSkills });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/" } });
    expect(
      await screen.findByRole("listbox", { name: i18n.t("chat.skillsPalette.listLabel") }),
    ).toBeInTheDocument();

    expect(box).toHaveAttribute("role", "combobox");
    expect(box).toHaveAttribute("aria-autocomplete", "list");
    expect(box).toHaveAttribute("aria-expanded", "true");
    expect(box).toHaveAttribute("aria-controls", "skills-palette-listbox");
    expect(box).toHaveAttribute(
      "aria-activedescendant",
      "skills-palette-option-riassumi",
    );
  });

  it("constrains the attachment chip row to the composer width", () => {
    // jsdom does not compute layout: this pins the class contract so a single
    // error chip cannot widen the chip row. The real 320px check lives in
    // e2e/chat-attachment-error-overflow.spec.ts.
    renderComposer({
      attachment: {
        documents: [
          attachedDocument({ id: null, status: "error", error: "upload boom" }),
        ],
        canAttach: true,
      },
    });
    const nameEl = screen.getByText("Manuale.pdf");
    const chipRoot = nameEl.parentElement;
    expect(chipRoot?.parentElement).toHaveClass("min-w-0");
  });
});

describe("Composer draft persistence", () => {
  const scopeC1 = { userId: "u1", workspaceId: "w1", chatId: "c1" };
  const keyC1 = "chatComposer:u1:w1:c1";
  const keyC2 = "chatComposer:u1:w1:c2";

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("restores a saved draft after mount without clearing it", async () => {
    localStorage.setItem(keyC1, "Bozza salvata");
    renderComposer({ draftScope: scopeC1 });

    await waitFor(() => expect(textarea().value).toBe("Bozza salvata"));
    expect(localStorage.getItem(keyC1)).toBe("Bozza salvata");
  });

  it("persists every change under user+workspace+chat", () => {
    renderComposer({ draftScope: scopeC1 });

    fireEvent.change(textarea(), { target: { value: "Sto scrivendo" } });

    expect(localStorage.getItem(keyC1)).toBe("Sto scrivendo");
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBeNull();
  });

  it("clears value and stored draft after a successful send", async () => {
    const { props } = renderComposer({ draftScope: scopeC1 });
    const box = textarea();

    fireEvent.change(box, { target: { value: "Ciao" } });
    await waitFor(() => expect(localStorage.getItem(keyC1)).toBe("Ciao"));
    fireEvent.keyDown(box, { key: "Enter" });

    expect(props.onSend).toHaveBeenCalledWith("Ciao");
    expect(box.value).toBe("");
    expect(localStorage.getItem(keyC1)).toBeNull();
  });

  it("retains value and stored draft when the send is blocked", () => {
    const { props } = renderComposer({ draftScope: scopeC1, sendBlocked: true });
    const box = textarea();

    fireEvent.change(box, { target: { value: "Bozza" } });
    fireEvent.keyDown(box, { key: "Enter" });

    expect(props.onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("Bozza");
    expect(localStorage.getItem(keyC1)).toBe("Bozza");
  });

  it("retains value and stored draft when a skill invocation fails to parse", async () => {
    const requiredSkill = makeSkill({
      slug: "riassumi",
      inputSchema: {
        properties: { testo: { type: "string" } },
        required: ["testo"],
      },
    });
    const { props } = await renderComposerRouted({
      invocableSkills: [requiredSkill],
      draftScope: scopeC1,
    });
    const box = textarea();

    fireEvent.change(box, { target: { value: "/riassumi " } });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    fireEvent.keyDown(box, { key: "Enter" });

    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(box.value).toBe("/riassumi ");
    expect(localStorage.getItem(keyC1)).toBe("/riassumi ");
  });

  it("swaps displayed drafts when the scope changes", async () => {
    localStorage.setItem(keyC2, "Bozza c2");
    const { rerender } = renderComposer({ draftScope: scopeC1 });

    fireEvent.change(textarea(), { target: { value: "Bozza c1" } });
    expect(localStorage.getItem(keyC1)).toBe("Bozza c1");

    rerender({ draftScope: { userId: "u1", workspaceId: "w1", chatId: "c2" } });
    await waitFor(() => expect(textarea().value).toBe("Bozza c2"));
    expect(localStorage.getItem(keyC1)).toBe("Bozza c1");

    fireEvent.change(textarea(), { target: { value: "Bozza c2 nuova" } });
    expect(localStorage.getItem(keyC2)).toBe("Bozza c2 nuova");
  });

  it("keeps text typed before the user id resolves and persists it under the full scope", async () => {
    const { rerender } = renderComposer({
      draftScope: { userId: null, workspaceId: "w1", chatId: "new" },
    });
    fireEvent.change(textarea(), { target: { value: "Bozza precoce" } });
    expect(textarea().value).toBe("Bozza precoce");
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBeNull();

    rerender({ draftScope: { userId: "u1", workspaceId: "w1", chatId: "new" } });

    await waitFor(() => expect(localStorage.getItem("chatComposer:u1:w1:new")).toBe("Bozza precoce"));
    expect(textarea().value).toBe("Bozza precoce");
  });

  it("keeps text typed before the workspace resolves and persists it under the full scope", async () => {
    const { rerender } = renderComposer({
      draftScope: { userId: "u1", workspaceId: null, chatId: null },
    });
    fireEvent.change(textarea(), { target: { value: "Bozza senza workspace" } });
    expect(textarea().value).toBe("Bozza senza workspace");
    expect(localStorage.getItem("chatComposer:u1:w1:new")).toBeNull();

    rerender({ draftScope: { userId: "u1", workspaceId: "w1", chatId: null } });

    await waitFor(() =>
      expect(localStorage.getItem("chatComposer:u1:w1:new")).toBe("Bozza senza workspace"),
    );
    expect(textarea().value).toBe("Bozza senza workspace");
  });

  it("is a no-op without a draft scope", () => {
    localStorage.setItem(keyC1, "Bozza salvata");
    renderComposer();
    expect(textarea().value).toBe("");
    expect(localStorage.getItem(keyC1)).toBe("Bozza salvata");
  });
});

describe("Composer draft recovery (WR-11/WR-16)", () => {
  const scopeC1 = { userId: "u1", workspaceId: "w1", chatId: "c1" };
  const keyC1 = "chatComposer:u1:w1:c1";

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("applies a recovery when the field is still empty", async () => {
    const { rerender } = renderComposer({ draftScope: scopeC1 });

    rerender({
      draftScope: scopeC1,
      draftRecovery: { text: "Testo recuperato", seq: 1 },
    });

    await waitFor(() => expect(textarea().value).toBe("Testo recuperato"));
    expect(localStorage.getItem(keyC1)).toBe("Testo recuperato");
  });

  it("does not overwrite text typed while the recovery was pending", () => {
    const { rerender } = renderComposer({ draftScope: scopeC1 });
    const box = textarea();

    fireEvent.change(box, { target: { value: "Nuovo messaggio" } });
    rerender({
      draftScope: scopeC1,
      draftRecovery: { text: "Vecchio recuperato", seq: 1 },
    });

    expect(box.value).toBe("Nuovo messaggio");
    expect(localStorage.getItem(keyC1)).toBe("Nuovo messaggio");
  });
});

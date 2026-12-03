// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useRef, useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  ArchiveAttachPicker,
  type ArchiveAttachPickerProps,
} from "@/components/chat/archive-attach-picker";
import { i18n } from "@/i18n";
import type { Archive } from "@/lib/archive-types";

function archive(overrides: Partial<Archive> = {}): Archive {
  return {
    id: "a1",
    name: "Archivio uno",
    slug: "archivio-uno",
    description: null,
    pageCount: 3,
    autoIndex: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** A controlled chips row: removal actually re-renders the surviving chips. */
function ChipsHarness({
  initial,
  onFocusFallback,
}: {
  initial: string[];
  onFocusFallback?: () => void;
}) {
  const [ids, setIds] = useState(initial);
  return (
    <ArchiveAttachPicker
      mode="chips"
      selectedIds={ids}
      onToggle={(id) => setIds((current) => current.filter((item) => item !== id))}
      archives={[
        archive({ id: "a1", name: "Primo archivio" }),
        archive({ id: "a2", name: "Secondo archivio" }),
      ]}
      {...(onFocusFallback ? { onFocusFallback } : {})}
    />
  );
}

function renderPicker(overrides: Partial<ArchiveAttachPickerProps> = {}) {
  const onToggle = vi.fn();
  const onRetry = vi.fn();
  const props: ArchiveAttachPickerProps = {
    selectedIds: [],
    onToggle,
    archives: [archive()],
    onRetry,
    mode: "panel",
    ...overrides,
  };
  render(<ArchiveAttachPicker {...props} />);
  return { onToggle, onRetry };
}

describe("ArchiveAttachPicker", () => {
  it("renders one removable chip per selected id in selection order", () => {
    renderPicker({
      mode: "chips",
      selectedIds: ["a1", "a2"],
      // Deliberately the reverse order: the chips follow selectedIds.
      archives: [
        archive({ id: "a2", name: "Secondo archivio" }),
        archive({ id: "a1", name: "Primo archivio" }),
      ],
    });

    const row = screen.getByTestId("archive-attach-picker");

    expect(row).toHaveClass("flex-wrap");
    expect(row).toHaveTextContent(/Primo archivio.*Secondo archivio/);
    expect(
      within(row).getAllByRole("button", { name: i18n.t("chat.knowledge.remove") }),
    ).toHaveLength(2);
  });

  it("renders no chips row when nothing is selected", () => {
    renderPicker({ mode: "chips", selectedIds: [], archives: [archive()] });

    expect(screen.queryByTestId("archive-attach-picker")).toBeNull();
  });

  it("renders one toggle row per archive inside the labelled group", () => {
    renderPicker({
      mode: "panel",
      selectedIds: ["a2"],
      archives: [
        archive({ id: "a1", name: "Primo archivio", pageCount: 3 }),
        archive({ id: "a2", name: "Secondo archivio", pageCount: 1 }),
      ],
    });

    const group = screen.getByRole("group", { name: i18n.t("chat.knowledge.title") });

    expect(group).toBe(screen.getByTestId("archive-attach-picker-panel"));

    const first = within(group).getByRole("button", { name: /Primo archivio/ });
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(first).toHaveTextContent(i18n.t("chat.knowledge.pageCount", { count: 3 }));

    const second = within(group).getByRole("button", { name: /Secondo archivio/ });
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveTextContent(i18n.t("chat.knowledge.pageCount", { count: 1 }));
  });

  it("disables unselected rows at the cap and announces the limit", () => {
    const archives = Array.from({ length: 6 }, (_, index) =>
      archive({ id: `a${index}`, name: `Archivio ${index}` }),
    );
    renderPicker({
      mode: "panel",
      selectedIds: ["a0", "a1", "a2", "a3", "a4"],
      archives,
    });

    expect(screen.getByRole("button", { name: /Archivio 5/ })).toBeDisabled();
    // A selected row must stay enabled so the user can always remove it.
    expect(screen.getByRole("button", { name: /Archivio 0/ })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      i18n.t("chat.knowledge.maxReached", { max: 5 }),
    );
  });

  it("renders loading as its own fact, never the empty copy", () => {
    renderPicker({ loading: true, archives: [] });

    expect(screen.getByText(i18n.t("chat.knowledge.loading"))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("chat.knowledge.empty"))).toBeNull();
  });

  it("renders the error copy and retries", () => {
    const onRetry = vi.fn();
    renderPicker({ error: true, archives: [], onRetry });

    expect(screen.getByRole("alert")).toHaveTextContent(i18n.t("chat.knowledge.loadError"));

    fireEvent.click(screen.getByRole("button", { name: i18n.t("common.retry") }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders the empty copy when there are no archives", () => {
    renderPicker({ archives: [] });

    expect(screen.getByText(i18n.t("chat.knowledge.empty"))).toBeInTheDocument();
  });

  it("keeps a chip for a selected id that is missing from the list", () => {
    renderPicker({ mode: "chips", selectedIds: ["archivio-rimosso"], archives: [] });

    const row = screen.getByTestId("archive-attach-picker");
    const name = within(row).getByText("archivio-rimosso");

    expect(name).toHaveAttribute("title", "archivio-rimosso");
    expect(
      within(row).getByRole("button", { name: i18n.t("chat.knowledge.remove") }),
    ).toBeInTheDocument();
  });

  it("reports a panel row click through onToggle", () => {
    const { onToggle } = renderPicker({
      mode: "panel",
      selectedIds: ["a1"],
      archives: [archive({ id: "a1" }), archive({ id: "a2", name: "Secondo archivio" })],
    });

    fireEvent.click(screen.getByRole("button", { name: /Secondo archivio/ }));

    expect(onToggle).toHaveBeenCalledWith("a2");
  });

  it("reports a chip removal through onToggle", () => {
    const { onToggle } = renderPicker({
      mode: "chips",
      selectedIds: ["a1"],
      archives: [archive({ id: "a1" })],
    });

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.knowledge.remove") }));

    expect(onToggle).toHaveBeenCalledWith("a1");
  });

  it("moves focus to the next remove button after a chip is removed", () => {
    render(<ChipsHarness initial={["a1", "a2"]} />);
    const [first] = screen.getAllByRole("button", {
      name: i18n.t("chat.knowledge.remove"),
    }) as HTMLButtonElement[];
    first?.focus();
    expect(document.activeElement).toBe(first);

    fireEvent.click(first as HTMLButtonElement);

    const remaining = screen.getByRole("button", { name: i18n.t("chat.knowledge.remove") });
    expect(document.activeElement).toBe(remaining);
  });

  it("returns focus to the fallback when the last chip is removed", () => {
    function LastChipHarness() {
      const fallbackRef = useRef<HTMLTextAreaElement>(null);
      return (
        <>
          <textarea ref={fallbackRef} data-testid="composer-fallback" />
          <ChipsHarness
            initial={["a1"]}
            onFocusFallback={() => fallbackRef.current?.focus()}
          />
        </>
      );
    }
    render(<LastChipHarness />);
    const remove = screen.getByRole("button", { name: i18n.t("chat.knowledge.remove") });
    remove.focus();
    expect(document.activeElement).toBe(remove);

    fireEvent.click(remove);

    expect(screen.queryByTestId("archive-attach-picker")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("composer-fallback"));
  });
});

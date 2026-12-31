// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { AttachmentChip } from "@/components/chat/attachment-chip";

const name = "Manuale.pdf";

describe("AttachmentChip", () => {
  it("shows the document name and removes it", () => {
    const onRemove = vi.fn();
    render(
      <AttachmentChip name={name} status="ready" progress={100} error={null} onRemove={onRemove} />,
    );
    expect(screen.getByText("Manuale.pdf")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rimuovi allegato" }));
    expect(onRemove).toHaveBeenCalled();
  });

  it("shows upload progress", () => {
    render(
      <AttachmentChip
        name={name}
        status="uploading"
        progress={40}
        error={null}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByText(/40%/)).toBeTruthy();
  });

  it("shows the ingestion error", () => {
    render(
      <AttachmentChip
        name={name}
        status="error"
        progress={0}
        error="Ingestion non riuscita"
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByText("Ingestion non riuscita")).toBeTruthy();
  });

  it("shows the localized cancelled label without the failure text", () => {
    render(
      <AttachmentChip
        name={name}
        status="cancelled"
        progress={0}
        error="Ingestion non riuscita"
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByText(i18n.t("chat.attachment.cancelled"))).toBeTruthy();
    expect(screen.queryByText("Ingestion non riuscita")).toBeNull();
  });

  it("renders the localized retry button on error and fires onRetry", () => {
    const onRetry = vi.fn();
    render(
      <AttachmentChip
        name={name}
        status="error"
        progress={0}
        error="upload boom"
        onRemove={vi.fn()}
        onRetry={onRetry}
      />,
    );
    const retryButton = screen.getByRole("button", { name: i18n.t("chat.attachment.retry") });
    fireEvent.click(retryButton);
    expect(onRetry).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: i18n.t("chat.attachment.remove") })).toBeTruthy();
  });

  it("omits the retry button on error when onRetry is absent", () => {
    render(
      <AttachmentChip
        name={name}
        status="error"
        progress={0}
        error="upload boom"
        onRemove={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: i18n.t("chat.attachment.retry") })).toBeNull();
    expect(screen.getByRole("button", { name: i18n.t("chat.attachment.remove") })).toBeTruthy();
  });

  it("keeps the error chip's flex layout bounded at 320px", () => {
    // jsdom does not compute Tailwind layout: this pins the class contract
    // (min-content bound on the chip, flexible name/error, non-shrinking
    // buttons). The real 320px viewport check is
    // e2e/chat-attachment-error-overflow.spec.ts.
    const longName = "manuale-di-verifica-320px-allegato-in-errore.pdf";
    const { container } = render(
      <AttachmentChip
        name={longName}
        status="error"
        progress={0}
        error="Upload failed"
        onRemove={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass("min-w-0", "max-w-full");
    const nameEl = screen.getByText(longName);
    expect(nameEl).toHaveClass("min-w-0", "flex-1", "truncate");
    expect(nameEl).not.toHaveClass("max-w-48");
    const status = screen.getByRole("status");
    expect(status).toHaveClass("min-w-0", "overflow-hidden");
    const errorEl = screen.getByText("Upload failed");
    expect(errorEl).toHaveClass("block", "truncate");
    expect(screen.getByRole("button", { name: i18n.t("chat.attachment.retry") })).toHaveClass(
      "shrink-0",
    );
    expect(screen.getByRole("button", { name: i18n.t("chat.attachment.remove") })).toHaveClass(
      "shrink-0",
    );
  });
});

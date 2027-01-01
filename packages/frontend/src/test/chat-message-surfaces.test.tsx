// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/i18n";
import { ChatMessageItem } from "@/components/chat/chat-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage } from "@/lib/chat-types";

function renderMessage(message: ChatMessage, onRetry?: () => void) {
  // ChatMessageItem renders SimmetricLogo, which reads the branding query: the real
  // component path stays exercised through a provider rather than a mock.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ChatMessageItem message={message} {...(onRetry ? { onRetry } : {})} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const assistant: ChatMessage = {
  id: "m1",
  role: "assistant",
  content: "Risposta",
  createdAt: "2026-11-03T10:00:00Z",
  metadata: {
    sources: [
      {
        documentId: "d1",
        documentName: "Manuale",
        pageNumber: 2,
        score: 0.9,
        chunkText: "Estratto",
      },
    ],
    cost: { totalCost: 0.000015, currency: "USD" },
    privacy: { online: false, counted: 1 },
    dlpMatches: [{ type: "email", count: 1 }],
    modelUsed: "fake-model",
  },
};

describe("ChatMessageItem surfaces", () => {
  it("renders citations, cost, privacy and DLP from metadata", () => {
    renderMessage(assistant);
    expect(screen.getByText("Air-gapped")).toBeTruthy();
    expect(screen.getByText(/Contenuti sensibili rilevati \(1\)/)).toBeTruthy();
    expect(screen.getByTitle(/Costo:/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fonti (1)" }));
    expect(screen.getByText("Manuale")).toBeTruthy();
  });

  it("renders no surfaces without metadata", () => {
    renderMessage({
      id: "m2",
      role: "assistant",
      content: "Nuda",
      createdAt: "2026-11-03T10:00:00Z",
    });
    expect(screen.queryByText(/Fonti/)).toBeNull();
    expect(screen.queryByText(/Contenuti sensibili/)).toBeNull();
    expect(screen.queryByTitle(/Costo:/)).toBeNull();
    expect(screen.queryByText("Air-gapped")).toBeNull();
    expect(screen.queryByText("Online")).toBeNull();
  });

  it("shows only the privacy badge on a user message", () => {
    renderMessage({
      id: "m3",
      role: "user",
      content: "Domanda",
      createdAt: "2026-11-03T10:00:00Z",
      metadata: { privacy: { online: true, counted: 1 } },
    });
    expect(screen.getByText("Online")).toBeTruthy();
    expect(screen.getByText("Domanda")).toBeTruthy();
    expect(screen.queryByText(/Fonti/)).toBeNull();
  });

  // jsdom non calcola il layout: il contratto di classi fissa la riga dei
  // metadati/controlli che va a capo su mobile invece di creare uno scroll
  // orizzontale nel contenitore dei messaggi (verifica browser in 289-UAT).
  it("renders the localized chat.errorCode copy for a classified error and keeps Retry", () => {
    renderMessage(
      {
        id: "err1",
        role: "assistant",
        content: "",
        createdAt: "2026-11-03T10:00:00Z",
        status: "error",
        errorDetail: { code: "provider_unreachable", detail: "RAW_UPSTREAM_DETAIL" },
      },
      () => {},
    );

    const copy = screen.getByText("Non è stato possibile raggiungere il provider AI.");
    expect(copy).toBeTruthy();
    expect(screen.queryByText(/RAW_UPSTREAM_DETAIL/)).toBeNull();
    expect(screen.queryByText(/chat\.errorCode\./)).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();

    expect(copy).toHaveClass("min-w-0", "flex-1", "break-words");
    const container = copy.parentElement as HTMLElement;
    expect(container).toHaveClass(
      "flex",
      "items-center",
      "gap-3",
      "rounded-xl",
      "border",
      "border-destructive/40",
      "bg-destructive/10",
      "px-4",
      "py-3",
      "text-sm",
      "text-destructive",
    );
  });

  it.each([
    ["no errorDetail", undefined],
    ["unknown code", { code: "not_a_real_code", detail: "RAW" }],
  ])("falls back to chat.error for %s without leaking a key or detail", (_label, errorDetail) => {
    renderMessage(
      {
        id: "err2",
        role: "assistant",
        content: "",
        createdAt: "2026-11-03T10:00:00Z",
        status: "error",
        ...(errorDetail ? { errorDetail } : {}),
      },
      () => {},
    );

    expect(
      screen.getByText("Si è verificato un errore durante la generazione della risposta."),
    ).toBeTruthy();
    expect(screen.queryByText(/chat\.errorCode\./)).toBeNull();
    expect(screen.queryByText(/RAW/)).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeTruthy();
  });

  it("wraps the metadata and controls row and keeps the actions grouped", () => {
    renderMessage(
      { ...assistant, metadata: { ...assistant.metadata, modelUsed: "deepseek-v4.1-flash:1017-cloud" } },
      () => {},
    );
    const copyButton = screen.getByRole("button", { name: "Copia" });
    const row = copyButton.closest("div.mt-2");
    expect(row).not.toBeNull();
    expect(row).toHaveClass("flex", "flex-wrap", "items-center", "gap-x-2", "gap-y-1");
    expect(row).not.toHaveClass("gap-2");
    const actions = copyButton.parentElement as HTMLElement;
    expect(actions).toHaveClass("flex", "shrink-0", "items-center", "gap-1");
    expect(actions).toContainElement(screen.getByRole("button", { name: "Rigenera" }));
  });
});

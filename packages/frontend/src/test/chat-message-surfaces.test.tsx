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

function renderMessage(message: ChatMessage) {
  // ChatMessageItem renders SimmetricLogo, which reads the branding query: the real
  // component path stays exercised through a provider rather than a mock.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ChatMessageItem message={message} />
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
});

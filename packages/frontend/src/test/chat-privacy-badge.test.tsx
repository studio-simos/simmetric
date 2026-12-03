// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ChatPrivacyBadge } from "@/components/chat/chat-privacy-badge";
import { ChatMessageItem } from "@/components/chat/chat-message";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage } from "@/lib/chat-types";

describe("ChatPrivacyBadge", () => {
  it("shows Online for an online run", () => {
    render(<ChatPrivacyBadge privacy={{ online: true, counted: 1 }} />);
    expect(screen.getByText("Online")).toBeTruthy();
    expect(screen.getByRole("note", { name: "Privacy della richiesta: Online" })).toBeTruthy();
  });

  it("shows Air-gapped for a local run", () => {
    render(<ChatPrivacyBadge privacy={{ online: false, counted: 1 }} />);
    expect(screen.getByText("Air-gapped")).toBeTruthy();
  });

  it("includes the state in the accessible name", () => {
    render(<ChatPrivacyBadge privacy={{ online: false, counted: 1 }} />);
    expect(screen.getByRole("note", { name: "Privacy della richiesta: Air-gapped" })).toBeTruthy();
  });

  it("renders nothing without the privacy aggregate", () => {
    const { container } = render(<ChatPrivacyBadge privacy={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("stays a note and offers no button when no handler is supplied", () => {
    render(<ChatPrivacyBadge privacy={{ online: true, counted: 1 }} />);
    expect(screen.getByTestId("privacy-badge").tagName).toBe("SPAN");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("becomes a button with the same accessible name when onSelect is supplied", () => {
    const onSelect = vi.fn();
    render(<ChatPrivacyBadge privacy={{ online: true, counted: 1 }} onSelect={onSelect} />);

    const badge = screen.getByRole("button", { name: "Privacy della richiesta: Online" });
    expect(badge).toHaveAttribute("data-testid", "privacy-badge");

    fireEvent.click(badge);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

const userMessage: ChatMessage = {
  id: "m3",
  role: "user",
  content: "Domanda",
  createdAt: "2026-11-03T10:00:00Z",
  metadata: { privacy: { online: true, counted: 1 } },
};

describe("ChatMessageItem privacy badge", () => {
  it("renders a button badge when onSelectPrivacy is passed", () => {
    const onSelectPrivacy = vi.fn();
    render(
      <TooltipProvider>
        <ChatMessageItem message={userMessage} onSelectPrivacy={onSelectPrivacy} />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Privacy della richiesta: Online" }));
    expect(onSelectPrivacy).toHaveBeenCalledWith(userMessage);
  });

  it("renders the mute note when no handler is passed", () => {
    render(
      <TooltipProvider>
        <ChatMessageItem message={userMessage} />
      </TooltipProvider>,
    );

    expect(screen.getByRole("note", { name: "Privacy della richiesta: Online" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

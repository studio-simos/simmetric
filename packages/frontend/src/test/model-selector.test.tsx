// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ModelSelector } from "@/components/chat/model-selector";
import type { AvailableModel } from "@/lib/available-models";

// cmdk measures its list in the browser; jsdom has neither API.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  Element.prototype.scrollIntoView = () => {};
});

function model(overrides: Partial<AvailableModel> = {}): AvailableModel {
  return {
    id: "m1",
    name: "claude-sonnet-5",
    displayName: null,
    providerId: "p1",
    providerName: "Anthropic",
    providerType: "anthropic",
    isLocal: false,
    isDefault: false,
    providerIsDefault: false,
    isOcr: false,
    isEmbedding: false,
    capabilities: [],
    ...overrides,
  };
}

const models: AvailableModel[] = [
  model({ id: "m1", name: "claude-sonnet-5", displayName: "Sonnet", isDefault: true }),
  model({ id: "m2", name: "claude-ocr", isOcr: true }),
  model({
    id: "m3",
    name: "llama3",
    providerId: "p2",
    providerName: "Ollama",
    providerType: "ollama",
    isLocal: true,
  }),
];

function setup(value: AvailableModel | null = models[0] ?? null, extra = {}) {
  const onSelect = vi.fn();
  render(<ModelSelector models={models} value={value} onSelect={onSelect} {...extra} />);
  return { onSelect };
}

describe("ModelSelector", () => {
  it("mostra il modello in uso", () => {
    setup();
    expect(screen.getByRole("button", { name: /Scegli il modello/ })).toHaveTextContent("Sonnet");
  });

  it("dice quando non c'è nessun modello", () => {
    render(<ModelSelector models={[]} value={null} onSelect={vi.fn()} />);
    expect(screen.getByText(/Nessun modello disponibile/)).toBeInTheDocument();
  });

  it("elenca i modelli raggruppati per provider", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
    expect(screen.getByText("Ollama")).toBeInTheDocument();
    expect(screen.getByText("claude-ocr")).toBeInTheDocument();
    expect(screen.getByText("llama3")).toBeInTheDocument();
  });

  it("filtra per nome mentre si scrive", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.change(screen.getByPlaceholderText("Cerca un modello"), {
      target: { value: "llama" },
    });

    expect(screen.queryByText("claude-ocr")).toBeNull();
    expect(screen.getByText("llama3")).toBeInTheDocument();
  });

  it("sceglie un modello", () => {
    const { onSelect } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.click(screen.getByText("llama3"));

    expect(onSelect).toHaveBeenCalledWith({ providerId: "p2", model: "llama3" });
  });

  it("non lascia scegliere un modello OCR", () => {
    const { onSelect } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    fireEvent.click(screen.getByText("claude-ocr"));

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByText("Modello OCR")).toBeInTheDocument();
  });

  it("annuncia anche il modello in uso", () => {
    setup();
    expect(screen.getByRole("button", { name: /Scegli il modello.*Sonnet/ })).toBeInTheDocument();
  });

  it("mostra il caricamento mentre i modelli arrivano", () => {
    render(<ModelSelector models={[]} value={null} onSelect={vi.fn()} loading />);
    expect(screen.getByRole("status")).toHaveTextContent(/Caricamento/);
  });

  it("mostra l'errore e permette di riprovare", () => {
    const onRetry = vi.fn();
    render(<ModelSelector models={[]} value={null} onSelect={vi.fn()} error onRetry={onRetry} />);
    expect(screen.getByRole("status")).toHaveTextContent(/Non è stato possibile leggere i modelli/);
    fireEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(onRetry).toHaveBeenCalled();
  });

  it("dichiara quando il modello salvato non esiste più", () => {
    setup(models[0] ?? null, { stale: true });
    expect(screen.getByRole("status")).toHaveTextContent(/non è più disponibile/);
  });

  it("usa il nome visualizzato quando c'è, con il nome tecnico accanto", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    const list = screen.getByRole("dialog");
    expect(within(list).getByText("Sonnet")).toBeInTheDocument();
    expect(within(list).getByText("claude-sonnet-5")).toBeInTheDocument();
  });

  it("mostra il badge Locale/Cloud solo per i modelli Ollama nelle righe", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    const list = screen.getByRole("dialog");

    const sonnetRow = within(list).getByText("Sonnet").closest("[cmdk-item]");
    expect(sonnetRow).not.toBeNull();
    expect(sonnetRow).not.toHaveTextContent("Locale");
    expect(sonnetRow).not.toHaveTextContent("Cloud");

    const llamaRow = within(list).getByText("llama3").closest("[cmdk-item]") as HTMLElement | null;
    expect(llamaRow).not.toBeNull();
    if (llamaRow !== null) {
      expect(within(llamaRow).queryByText("Locale")).not.toBeNull();
    }
    expect(within(list).getAllByText("Locale")).toHaveLength(1);
    expect(within(list).queryByText("Cloud")).toBeNull();
  });

  it("mostra il badge e il nome accessibile del trigger per un modello Ollama", () => {
    const ollama = models.find((entry) => entry.name === "llama3") ?? null;
    setup(ollama);
    const trigger = screen.getByRole("button", { name: /Scegli il modello/ });
    expect(trigger.getAttribute("aria-label")).toBe("Scegli il modello: llama3, Locale");
    expect(trigger).toHaveTextContent("llama3");
    expect(trigger).toHaveTextContent("Locale");
    // The label span and the badge are whitespace-separated so the visible
    // text stays token-aligned with the aria-label (axe 2.5.3).
    expect(trigger.textContent).toBe("llama3 Locale");
  });

  it("non mostra il badge di località sul trigger per un modello non Ollama", () => {
    setup(models[0] ?? null);
    const trigger = screen.getByRole("button", { name: /Scegli il modello.*Sonnet/ });
    expect(trigger).not.toHaveTextContent("Locale");
    expect(trigger).not.toHaveTextContent("Cloud");
  });

  it("chiama onOpen una sola volta all'apertura del popover", () => {
    const onOpen = vi.fn();
    setup(models[0] ?? null, { onOpen });
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Scegli il modello/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("tronca in una riga un nome modello Ollama lungo nel trigger", () => {
    const longName = `ollama-${"x".repeat(120)}`;
    const longModel = model({
      id: "m-long",
      name: longName,
      providerId: "p-long",
      providerName: "Ollama",
      providerType: "ollama",
      isLocal: true,
    });

    render(<ModelSelector models={[longModel]} value={longModel} onSelect={vi.fn()} />);

    const trigger = screen.getByRole("button");
    expect(trigger).toHaveClass("max-w-[14rem]");

    const label = screen.getByText(longName);
    expect(label).toHaveClass("min-w-0");
    expect(label).toHaveClass("truncate");

    const badge = screen.getByText("Locale");
    expect(badge).toHaveClass("shrink-0");
  });
});

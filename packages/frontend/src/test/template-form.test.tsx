// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import "@/i18n";
import { TemplateForm } from "@/components/settings/template-form";

const CUSTOM = {
  id: "t3",
  slug: "zeta",
  name: "Zeta",
  description: "Desc",
  icon: "🧪",
  systemPrompt: "Sei zeta.",
  skills: ["a", "b"],
  constraints: null,
  parsingConfig: null,
  embeddingModel: "m1",
  isBuiltIn: false,
};

it("senza nome, prompt o slug il submit è disabilitato", () => {
  const submit = vi.fn();
  render(
    <TemplateForm
      initial={null}
      pending={false}
      problem={null}
      onSubmit={submit}
      onCancel={() => {}}
    />,
  );
  const button = screen.getByRole("button", { name: "Crea modello" });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Legale" } });
  fireEvent.change(screen.getByLabelText("Prompt di sistema"), { target: { value: "p" } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "legale" } });
  expect(button).toBeEnabled();
});

it("in modifica lo slug è valorizzato, disabilitato, e la persistenza non c'è", () => {
  render(
    <TemplateForm
      initial={CUSTOM}
      pending={false}
      problem={null}
      onSubmit={() => {}}
      onCancel={() => {}}
    />,
  );
  expect(screen.getByLabelText("Slug")).toHaveValue("zeta");
  expect(screen.getByLabelText("Slug")).toBeDisabled();
  expect(screen.queryByText("Salva su disco")).toBeNull();
});

it("consegna valori ripuliti e skill separate da virgola", () => {
  const submit = vi.fn();
  render(
    <TemplateForm
      initial={CUSTOM}
      pending={false}
      problem={null}
      onSubmit={submit}
      onCancel={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "  Zeta 2  " } });
  fireEvent.change(screen.getByLabelText("Skill"), { target: { value: " a , ,b " } });
  fireEvent.click(screen.getByRole("button", { name: "Salva" }));
  expect(submit).toHaveBeenCalledWith({
    slug: "zeta",
    name: "Zeta 2",
    description: "Desc",
    icon: "🧪",
    systemPrompt: "Sei zeta.",
    skills: ["a", "b"],
    embeddingModel: "m1",
    persistToDisk: false,
  });
});

it("in creazione la persistenza è una scelta esplicita e il testo dice l'effetto intero", () => {
  const submit = vi.fn();
  render(
    <TemplateForm
      initial={null}
      pending={false}
      problem={null}
      onSubmit={submit}
      onCancel={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Nuovo" } });
  fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "nuovo" } });
  fireEvent.change(screen.getByLabelText("Prompt di sistema"), { target: { value: "p" } });
  fireEvent.click(screen.getByLabelText("Salva su disco"));
  fireEvent.click(screen.getByRole("button", { name: "Crea modello" }));
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ persistToDisk: true }));
  expect(screen.getByText(/ricaricato come predefinito/i)).toBeInTheDocument();
});

it("mostra il problema ricevuto e disabilita il submit mentre salva", () => {
  render(
    <TemplateForm
      initial={CUSTOM}
      pending
      problem="Esiste già un modello con questo slug."
      onSubmit={() => {}}
      onCancel={() => {}}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/slug/i);
  expect(screen.getByRole("button", { name: "Salvataggio…" })).toBeDisabled();
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { MfaEnrollmentSteps } from "@/components/auth/mfa-enrollment-steps";
import type { MfaEnrollmentStepsProps } from "@/components/auth/mfa-enrollment-steps";
import { RecoveryCodesPanel } from "@/components/auth/recovery-codes-panel";

const VALID_URI =
  "otpauth://totp/Simmetric%20Chat:alice?secret=JBSWY3DPEHPK3PXP&issuer=Simmetric%20Chat&algorithm=SHA1&digits=6&period=30";
const VALID_KEY = "JBSWY3DPEHPK3PXP";
const EXPIRES = "2026-12-23T18:10:00.000Z";
const CODES = Array.from({ length: 10 }, (_, index) => `ABCDE-${String(index + 1).padStart(5, "0")}`);

const writeText = vi.fn();

function renderSteps(overrides: Partial<MfaEnrollmentStepsProps> = {}) {
  const props: MfaEnrollmentStepsProps = {
    otpauthUri: VALID_URI,
    manualKey: VALID_KEY,
    expiresAt: EXPIRES,
    onConfirm: vi.fn(async () => {}),
    onCancel: vi.fn(),
    onRestart: vi.fn(),
    expired: false,
    error: null,
    pending: false,
    ...overrides,
  };
  const result = render(<MfaEnrollmentSteps {...props} />);
  return { ...result, props };
}

function renderCodes(overrides: Partial<ComponentProps<typeof RecoveryCodesPanel>> = {}) {
  const props: ComponentProps<typeof RecoveryCodesPanel> = {
    codes: CODES,
    primaryLabel: "Fine",
    onDone: vi.fn(),
    ...overrides,
  };
  const result = render(<RecoveryCodesPanel {...props} />);
  return { ...result, props };
}

beforeEach(async () => {
  await i18n.changeLanguage("it");
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MfaEnrollmentSteps", () => {
  it("renders the local QR from a valid otpauth:// URI with a localized role=img label", () => {
    const { container } = renderSteps();

    const qr = screen.getByRole("img", {
      name: "Codice QR per aggiungere questo account alla tua app di autenticazione",
    });
    expect(qr).toHaveClass("mx-auto", "w-fit", "rounded-lg", "border", "bg-white", "p-3");
    const svg = qr.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("width", "192");
    expect(svg).toHaveAttribute("height", "192");
    expect(container.querySelectorAll("svg").length).toBeGreaterThan(0);
    expect(
      screen.getByText("Scansiona questo codice QR con la tua app di autenticazione."),
    ).toBeInTheDocument();
  });

  it.each([
    ["empty", ""],
    ["non-otpauth", "https://example.com/not-a-qr"],
  ])("renders no QR and shows setupGeneric for an invalid URI (%s)", (_label, otpauthUri) => {
    renderSteps({ otpauthUri });

    expect(screen.queryByRole("img")).toBeNull();
    expect(
      screen.getByRole("alert").textContent,
    ).toBe("Impossibile completare la configurazione. Riprova.");
  });

  it("renders the manual key with break-all and copies it with a success label swap", async () => {
    renderSteps();

    const key = screen.getByText(VALID_KEY);
    expect(key).toHaveClass("break-all", "font-mono");
    const copy = screen.getByRole("button", { name: "Copia chiave" });
    fireEvent.click(copy);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(VALID_KEY));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copiato!" })).toBeInTheDocument(),
    );
    expect(screen.getByText("Non riesci a scansionare il codice? Inserisci invece questa chiave:")).toBeInTheDocument();
  });

  it("shows an alert on clipboard rejection and keeps the key selectable", async () => {
    writeText.mockRejectedValueOnce(new Error("clipboard denied"));
    renderSteps();

    fireEvent.click(screen.getByRole("button", { name: "Copia chiave" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Copia non riuscita. Seleziona il testo e copialo manualmente.");
    expect(screen.getByText(VALID_KEY)).toHaveClass("break-all");
    expect(screen.getByRole("button", { name: "Copia chiave" })).toBeInTheDocument();
  });

  it("accepts digits only and caps the code at six characters", () => {
    const { unmount } = renderSteps();
    const first = screen.getByLabelText("Codice a 6 cifre") as HTMLInputElement;
    fireEvent.change(first, { target: { value: "12a345" } });
    expect(first.value).toBe("12345");
    unmount();

    renderSteps();
    const second = screen.getByLabelText("Codice a 6 cifre") as HTMLInputElement;
    fireEvent.change(second, { target: { value: "1234567" } });
    expect(second.value).toBe("123456");
  });

  it("keeps confirm disabled below six digits and submits the code when complete", async () => {
    const onConfirm = vi.fn(async () => {});
    renderSteps({ onConfirm });
    const input = screen.getByLabelText("Codice a 6 cifre") as HTMLInputElement;
    const confirm = screen.getByRole("button", { name: "Verifica e attiva" });
    expect(confirm).toBeDisabled();

    fireEvent.change(input, { target: { value: "12345" } });
    expect(confirm).toBeDisabled();

    fireEvent.change(input, { target: { value: "123456" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ code: "123456" }));
  });

  it("shows the pending copy and disables controls while pending", () => {
    const { props } = renderSteps({ pending: true, confirmLabel: "Custom confirm" });

    const confirm = screen.getByRole("button", { name: "Verifica in corso…" });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(screen.getByLabelText("Codice a 6 cifre")).toBeDisabled();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it("uses a custom confirm label when not pending", () => {
    renderSteps({ confirmLabel: "Continua" });
    expect(screen.getByRole("button", { name: "Continua" })).toBeDisabled();
  });

  it("calls onCancel and exposes startAgain only when expired", () => {
    const onCancel = vi.fn();
    const onRestart = vi.fn();
    const { unmount } = renderSteps({ onCancel, onRestart });

    expect(screen.queryByRole("button", { name: "Ricomincia" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    unmount();

    renderSteps({ expired: true, onRestart });
    fireEvent.click(screen.getByRole("button", { name: "Ricomincia" }));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it("renders the parent error in role=alert and the 5-minute caption", () => {
    renderSteps({ error: "Impossibile completare la configurazione. Riprova." });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Impossibile completare la configurazione. Riprova.",
    );
    const expires = document.getElementById("mfa-enroll-expires");
    expect(expires).toHaveTextContent("Questa configurazione scade tra 5 minuti.");
    expect(screen.getByLabelText("Codice a 6 cifre")).toHaveAttribute(
      "aria-describedby",
      "mfa-enroll-expires",
    );
  });

  it("clears the copy timer on unmount and writes nothing to storage", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const storageSpy = vi.spyOn(Storage.prototype, "setItem");
    const { unmount } = renderSteps();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copia chiave" }));
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(VALID_KEY));
    unmount();

    expect(clearSpy).toHaveBeenCalled();
    expect(storageSpy).not.toHaveBeenCalled();
  });
});

describe("RecoveryCodesPanel", () => {
  it("renders exactly ten ordered break-all codes, the amber warning and overflow classes", () => {
    renderCodes();

    expect(screen.getByRole("heading", { name: "Codici di recupero" })).toBeInTheDocument();
    const list = screen.getByRole("list");
    expect(list.tagName).toBe("OL");
    expect(list).toHaveClass(
      "grid",
      "grid-cols-1",
      "min-[360px]:grid-cols-2",
      "gap-2",
      "rounded-lg",
      "border",
      "bg-muted",
      "p-3",
      "font-mono",
      "text-sm",
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(10);
    expect(items.map((item) => item.textContent)).toEqual(CODES);
    for (const item of items) expect(item).toHaveClass("break-all");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Salva questi codici ora. Non verranno mostrati di nuovo.",
    );
  });

  it.each([9, 11])("rejects a %i-code array by rendering nothing", (count) => {
    renderCodes({ codes: CODES.slice(0, count).concat(count === 11 ? ["EXTRA-CODE"] : []) });

    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("copies all codes joined by newlines and swaps to the copied label", async () => {
    renderCodes();

    fireEvent.click(screen.getByRole("button", { name: "Copia tutti i codici" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CODES.join("\n")));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copiato!" })).toBeInTheDocument(),
    );
  });

  it("shows the copy-failed alert when the clipboard rejects", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    renderCodes();

    fireEvent.click(screen.getByRole("button", { name: "Copia tutti i codici" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Copia non riuscita. Seleziona il testo e copialo manualmente.");
  });

  it("gates the primary button behind the acknowledgement checkbox", async () => {
    const { props } = renderCodes();

    const done = screen.getByRole("button", { name: "Fine" });
    expect(done).toBeDisabled();
    const ack = screen.getByRole("checkbox", { name: "Ho salvato i miei codici di recupero" });
    fireEvent.click(ack);
    await waitFor(() => expect(done).toBeEnabled());
    fireEvent.click(done);
    expect(props.onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the primary button disabled while pending even after acknowledgement", async () => {
    renderCodes({ pending: true });

    fireEvent.click(screen.getByRole("checkbox", { name: "Ho salvato i miei codici di recupero" }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Ho salvato i miei codici di recupero" })).toBeChecked(),
    );
    expect(screen.getByRole("button", { name: "Fine" })).toBeDisabled();
  });

  it("clears the copy timer on unmount and writes nothing to storage", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const storageSpy = vi.spyOn(Storage.prototype, "setItem");
    const { unmount } = renderCodes();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copia tutti i codici" }));
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CODES.join("\n")));
    unmount();

    expect(clearSpy).toHaveBeenCalled();
    expect(storageSpy).not.toHaveBeenCalled();
  });
});

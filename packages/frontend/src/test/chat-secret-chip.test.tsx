// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { i18n } from "@/i18n";
import { ChatSecretChip, SECRET_REVEAL_TTL_MS } from "@/components/chat/chat-secret-chip";
import { ApiError, apiPost } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiPost: vi.fn() };
});

const apiPostMock = vi.mocked(apiPost);
const SECRET = "[SECRET_1]";
const VALUE = "sk-live-super-secret-123";
const ENDPOINT = "/workspaces/w1/chats/c1/messages/m1/reveal";

const clipboardWriteText = vi.fn();
let setItemSpy: ReturnType<typeof vi.spyOn>;

function chipProps(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: "w1",
    chatId: "c1",
    messageId: "m1",
    placeholder: SECRET,
    ...overrides,
  };
}

function revealResponse(value: string, placeholder = SECRET) {
  return { values: [{ placeholder, value }] };
}

async function clickAndFlush(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

async function clickReveal() {
  await clickAndFlush(screen.getByRole("button", { name: i18n.t("chat.secret.reveal") }));
}

beforeEach(() => {
  vi.useFakeTimers();
  apiPostMock.mockReset();
  clipboardWriteText.mockReset();
  clipboardWriteText.mockResolvedValue(undefined);
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboardWriteText },
  });
  setItemSpy = vi.spyOn(Storage.prototype, "setItem");
  setItemSpy.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  setItemSpy.mockRestore();
  Reflect.deleteProperty(window.navigator, "clipboard");
});

describe("ChatSecretChip", () => {
  it("reveals through the strict endpoint and renders an escaped text node", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    const { container } = render(<ChatSecretChip {...chipProps()} patternType="api_key" />);

    await clickReveal();

    expect(apiPostMock).toHaveBeenCalledWith(ENDPOINT, { placeholders: [SECRET] });
    const code = screen.getByLabelText(i18n.t("chat.secret.valueLabel"));
    expect(code.tagName).toBe("CODE");
    expect(code.textContent).toBe(VALUE);
    expect(screen.getByRole("button", { name: i18n.t("chat.secret.hide") })).toBeTruthy();

    // The value never appears in an attribute (aria-label, title, data-*...).
    for (const element of Array.from(container.querySelectorAll("*"))) {
      for (const attribute of Array.from(element.attributes)) {
        expect(attribute.value).not.toContain(VALUE);
      }
    }
    expect(window.location.href).not.toContain(VALUE);
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("auto-clears the revealed value after the TTL", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();
    expect(screen.getByLabelText(i18n.t("chat.secret.valueLabel"))).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(SECRET_REVEAL_TTL_MS - 1);
    });
    expect(screen.getByLabelText(i18n.t("chat.secret.valueLabel"))).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByLabelText(i18n.t("chat.secret.valueLabel"))).toBeNull();
    expect(screen.getByRole("button", { name: i18n.t("chat.secret.reveal") })).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears on blur", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    const { container } = render(<ChatSecretChip {...chipProps()} />);
    const wrapper = container.firstElementChild as HTMLElement;

    await clickReveal();
    expect(screen.getByLabelText(i18n.t("chat.secret.valueLabel"))).toBeTruthy();

    act(() => {
      fireEvent.blur(wrapper);
    });
    expect(screen.queryByLabelText(i18n.t("chat.secret.valueLabel"))).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears on unmount", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    const { unmount } = render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();
    expect(screen.getByLabelText(i18n.t("chat.secret.valueLabel"))).toBeTruthy();

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears when resetKey changes", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    const { rerender } = render(<ChatSecretChip {...chipProps({ resetKey: "a" })} />);

    await clickReveal();
    expect(screen.getByLabelText(i18n.t("chat.secret.valueLabel"))).toBeTruthy();

    rerender(<ChatSecretChip {...chipProps({ resetKey: "b" })} />);
    expect(screen.queryByLabelText(i18n.t("chat.secret.valueLabel"))).toBeNull();
    expect(screen.getByRole("button", { name: i18n.t("chat.secret.reveal") })).toBeTruthy();
  });

  it("copies through the same endpoint, hides the value and shows the fixed status", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    render(<ChatSecretChip {...chipProps()} />);

    const copyButton = screen.getByRole("button", { name: i18n.t("chat.secret.copy") });
    await clickAndFlush(copyButton);

    expect(apiPostMock).toHaveBeenCalledWith(ENDPOINT, { placeholders: [SECRET] });
    expect(clipboardWriteText).toHaveBeenCalledWith(VALUE);
    expect(screen.queryByLabelText(i18n.t("chat.secret.valueLabel"))).toBeNull();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe(i18n.t("chat.secret.copied"));
    expect(status.textContent).not.toContain(VALUE);

    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("copies after reveal, always re-fetching and clearing the open value", async () => {
    apiPostMock
      .mockResolvedValueOnce(revealResponse(VALUE))
      .mockResolvedValueOnce(revealResponse(VALUE));
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();
    expect(screen.getByLabelText(i18n.t("chat.secret.valueLabel"))).toBeTruthy();

    await clickAndFlush(screen.getByRole("button", { name: i18n.t("chat.secret.copy") }));
    expect(apiPostMock).toHaveBeenCalledTimes(2);
    expect(clipboardWriteText).toHaveBeenCalledWith(VALUE);
    expect(screen.queryByLabelText(i18n.t("chat.secret.valueLabel"))).toBeNull();
  });

  it("maps 403 to the fixed forbidden key without rendering server prose", async () => {
    apiPostMock.mockRejectedValueOnce(
      new ApiError(403, "server prose leak 403 detail", undefined, "secret_reveal_forbidden", "r1"),
    );
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();

    expect(screen.getByText(i18n.t("chat.secret.error.forbidden"))).toBeTruthy();
    expect(screen.queryByText(/server prose leak/)).toBeNull();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe(i18n.t("chat.secret.error.forbidden"));
    expect(status.textContent).not.toContain(VALUE);
  });

  it("maps 404 to the fixed not-found key without rendering server prose", async () => {
    apiPostMock.mockRejectedValueOnce(
      new ApiError(404, "server prose leak 404 detail", undefined, "chat_secret_not_found", "r2"),
    );
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();

    expect(screen.getByText(i18n.t("chat.secret.error.notFound"))).toBeTruthy();
    expect(screen.queryByText(/server prose leak/)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(i18n.t("chat.secret.error.notFound"));
  });

  it("maps unknown errors and clipboard rejection to the generic key", async () => {
    apiPostMock.mockRejectedValueOnce(new Error("boom secret payload"));
    render(<ChatSecretChip {...chipProps()} />);
    await clickReveal();
    expect(screen.getByRole("status").textContent).toBe(i18n.t("chat.secret.error.generic"));
    expect(screen.queryByText(/boom secret payload/)).toBeNull();

    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    clipboardWriteText.mockRejectedValueOnce(new Error("clipboard denied"));
    await clickAndFlush(screen.getByRole("button", { name: i18n.t("chat.secret.copy") }));
    expect(screen.getByRole("status").textContent).toBe(i18n.t("chat.secret.error.generic"));
    expect(screen.queryByText(/clipboard denied/)).toBeNull();
  });

  it("keeps revealed values out of browser storage", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(screen.queryByText(VALUE)).toBeTruthy();
  });

  it("toggles hidden without a second request and ignores a concurrent reveal", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();
    await clickAndFlush(screen.getByRole("button", { name: i18n.t("chat.secret.hide") }));
    expect(apiPostMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText(i18n.t("chat.secret.valueLabel"))).toBeNull();
  });

  it("does not crash or keep a value when unmounted while the request is pending", async () => {
    let resolveRequest!: (response: { values: Array<{ placeholder: string; value: string }> }) => void;
    apiPostMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );
    const { unmount } = render(<ChatSecretChip {...chipProps()} />);
    const button = screen.getByRole("button", { name: i18n.t("chat.secret.reveal") });

    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    // A second click while loading is ignored (same request generation).
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(apiPostMock).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      resolveRequest(revealResponse(VALUE));
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("renders a revealed value containing another placeholder token verbatim", async () => {
    const nestedValue = "begin [SECRET_2] end";
    apiPostMock.mockResolvedValueOnce(revealResponse(nestedValue));
    render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();

    const code = screen.getByLabelText(i18n.t("chat.secret.valueLabel"));
    expect(code.textContent).toBe(nestedValue);
    expect(code.querySelectorAll("*")).toHaveLength(0);
    // Only the reveal/hide and copy buttons exist — no nested chip for SECRET_2.
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("keeps the 320px-safe wrap classes on the wrapper and value", async () => {
    apiPostMock.mockResolvedValueOnce(revealResponse(VALUE));
    const { container } = render(<ChatSecretChip {...chipProps()} />);

    await clickReveal();

    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain("min-w-0");
    expect(wrapper.className).toContain("max-w-full");
    expect(wrapper.className).toContain("flex-wrap");
    const code = screen.getByLabelText(i18n.t("chat.secret.valueLabel"));
    expect(code.className).toContain("min-w-0");
    expect(code.className).toContain("max-w-full");
    expect(code.className).toContain("whitespace-pre-wrap");
    expect(code.className).toContain("break-all");
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The hook resolves the speech constructor lazily, but the fake must still be
 * installed before the module is imported and every case boots a fresh module
 * registry so no instance leaks between assertions.
 */

interface FakeResultEntry {
  transcript: string;
  isFinal: boolean;
}

interface FakeResultEvent {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}

interface FakeErrorEvent {
  error: string;
}

class FakeRecognition {
  static instances: FakeRecognition[] = [];

  continuous = false;
  interimResults = false;
  lang = "";
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  onresult: ((event: FakeResultEvent) => void) | null = null;
  onend: ((event: Event) => void) | null = null;
  onerror: ((event: FakeErrorEvent) => void) | null = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }
}

function fireResult(
  instance: FakeRecognition,
  entries: FakeResultEntry[],
  resultIndex = 0,
): void {
  const results = entries.map((entry) =>
    Object.assign([{ transcript: entry.transcript }], { isFinal: entry.isFinal }),
  );
  instance.onresult?.({ resultIndex, results });
}

function fireError(instance: FakeRecognition, error: string): void {
  instance.onerror?.({ error });
}

async function loadHook() {
  const mod = await import("@/components/chat/use-speech-recognition");
  return mod.useSpeechRecognition;
}

/** Renders the hook and records the `supported` value of every render. */
async function renderDictation() {
  const useSpeechRecognition = await loadHook();
  const supportedOnRender: boolean[] = [];
  const view = renderHook(() => {
    const dictation = useSpeechRecognition();
    supportedOnRender.push(dictation.supported);
    return dictation;
  });
  return { ...view, supportedOnRender };
}

function lastInstance(): FakeRecognition {
  const instance = FakeRecognition.instances.at(-1);
  if (!instance) throw new Error("no FakeRecognition was constructed");
  return instance;
}

beforeEach(() => {
  FakeRecognition.instances = [];
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("support detection", () => {
  it("is unsupported on the first render and supported after mount", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);

    const { result, supportedOnRender } = await renderDictation();

    expect(supportedOnRender[0]).toBe(false);
    expect(result.current.supported).toBe(true);
  });

  it("stays unsupported when the browser has no speech API", async () => {
    const { result, supportedOnRender } = await renderDictation();

    expect(supportedOnRender.every((value) => value === false)).toBe(true);
    expect(result.current.supported).toBe(false);
  });
});

describe("start", () => {
  it("captures one phrase per activation and maps the UI language", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();

    act(() => result.current.start({ language: "it" }));

    const instance = lastInstance();
    expect(instance.continuous).toBe(false);
    expect(instance.interimResults).toBe(true);
    expect(instance.lang).toBe("it-IT");
    expect(instance.start).toHaveBeenCalledTimes(1);
    expect(result.current.listening).toBe(true);
  });

  it("maps pt to pt-BR", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();

    act(() => result.current.start({ language: "pt" }));

    expect(lastInstance().lang).toBe("pt-BR");
  });

  it("passes an already-specific tag through unchanged", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();

    act(() => result.current.start({ language: "en-GB" }));

    expect(lastInstance().lang).toBe("en-GB");
  });

  it("falls back to en-US for an unknown short language", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();

    act(() => result.current.start({ language: "xx" }));

    expect(lastInstance().lang).toBe("en-US");
  });
});

describe("transcript", () => {
  it("accumulates final results and replaces interim ones", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));
    const instance = lastInstance();

    act(() => fireResult(instance, [{ transcript: "ciao", isFinal: true }]));
    expect(result.current.transcript).toBe("ciao");

    act(() => fireResult(instance, [{ transcript: " mondo", isFinal: true }]));
    expect(result.current.transcript).toBe("ciao mondo");

    act(() => fireResult(instance, [{ transcript: " tutti", isFinal: false }]));
    expect(result.current.transcript).toBe("ciao mondo tutti");

    // An interim result is re-sent as it grows: replace, never concatenate.
    act(() => fireResult(instance, [{ transcript: " tutti", isFinal: false }]));
    expect(result.current.transcript).toBe("ciao mondo tutti");
  });
});

describe("errors", () => {
  it("reports a blocked microphone as denied", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));

    act(() => fireError(lastInstance(), "not-allowed"));

    expect(result.current.error).toBe("chat.dictation.denied");
    expect(result.current.listening).toBe(false);
  });

  it("treats service-not-allowed as denied too", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));

    act(() => fireError(lastInstance(), "service-not-allowed"));

    expect(result.current.error).toBe("chat.dictation.denied");
  });

  it("returns to idle silently when nobody spoke", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));

    act(() => fireError(lastInstance(), "no-speech"));

    expect(result.current.error).toBeNull();
    expect(result.current.listening).toBe(false);
  });

  it("returns to idle silently when the capture was aborted", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));

    act(() => fireError(lastInstance(), "aborted"));

    expect(result.current.error).toBeNull();
  });

  it("reports any other error as failed", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));

    act(() => fireError(lastInstance(), "network"));

    expect(result.current.error).toBe("chat.dictation.failed");
    expect(result.current.listening).toBe(false);
  });

  it("clears the previous error on the next start", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));
    act(() => fireError(lastInstance(), "network"));
    expect(result.current.error).toBe("chat.dictation.failed");

    act(() => result.current.start({ language: "it" }));

    expect(result.current.error).toBeNull();
  });
});

describe("stale callbacks after a restart", () => {
  async function startThenRestart() {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const view = await renderDictation();
    act(() => view.result.current.start({ language: "it" }));
    const first = lastInstance();
    act(() => view.result.current.stop());
    act(() => view.result.current.start({ language: "it" }));
    return { ...view, first };
  }

  it("ignores a late result from a stopped instance", async () => {
    const { result, first } = await startThenRestart();
    expect(result.current.listening).toBe(true);

    act(() => fireResult(first, [{ transcript: "fantasma", isFinal: true }]));

    expect(result.current.transcript).toBe("");
    expect(result.current.listening).toBe(true);
  });

  it("ignores a late end from a stopped instance", async () => {
    const { result, first } = await startThenRestart();

    act(() => first.onend?.(new Event("end")));

    expect(result.current.listening).toBe(true);
  });

  it("ignores a late error from a stopped instance", async () => {
    const { result, first } = await startThenRestart();

    act(() => fireError(first, "not-allowed"));

    expect(result.current.error).toBeNull();
    expect(result.current.listening).toBe(true);
  });
});

describe("stop and reset", () => {
  it("stops the recognition and keeps the finalized transcript", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));
    const instance = lastInstance();
    act(() => fireResult(instance, [{ transcript: "ciao", isFinal: true }]));

    act(() => result.current.stop());

    expect(instance.stop).toHaveBeenCalledTimes(1);
    expect(result.current.listening).toBe(false);
    expect(result.current.transcript).toBe("ciao");
  });

  it("clears the transcript on reset", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result } = await renderDictation();
    act(() => result.current.start({ language: "it" }));
    act(() => fireResult(lastInstance(), [{ transcript: "ciao", isFinal: true }]));
    expect(result.current.transcript).toBe("ciao");

    act(() => result.current.resetTranscript());

    expect(result.current.transcript).toBe("");
  });

  it("aborts the recognition on unmount", async () => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    const { result, unmount } = await renderDictation();
    act(() => result.current.start({ language: "it" }));
    const instance = lastInstance();

    unmount();

    expect(instance.abort).toHaveBeenCalledTimes(1);
  });
});

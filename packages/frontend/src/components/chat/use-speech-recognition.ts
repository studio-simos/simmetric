// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Web Speech API wrapper for the composer dictation button.
 *
 * Ported from the legacy SPA hook, with three deliberate divergences:
 * - support is resolved **after mount** (an import-time read would diverge
 *   from the server render and break hydration);
 * - capture is **non-continuous** — one phrase per activation, so the
 *   microphone never stays open across sentences (D-03);
 * - the transcript only ever enters the field: nothing here sends, persists
 *   or logs anything (D-02).
 */

/** Copy keys the composer renders inline; `null` means no error. */
type DictationError = "chat.dictation.denied" | "chat.dictation.failed" | null;

interface StartDictationOptions {
  language?: string;
}

export interface UseSpeechRecognitionReturn {
  /** Resolved after mount: the first render always reports unsupported. */
  supported: boolean;
  listening: boolean;
  transcript: string;
  error: DictationError;
  start: (options?: StartDictationOptions) => void;
  stop: () => void;
  resetTranscript: () => void;
}

const LOCALE_MAP: Record<string, string> = {
  en: "en-US",
  it: "it-IT",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  pt: "pt-BR",
  ru: "ru-RU",
  zh: "zh-CN",
};

/**
 * Maps an interface language to a BCP-47 tag. A tag that is already specific
 * (`en-GB`, `pt-BR`, …) passes through untouched.
 */
export function toBcp47(lang: string): string {
  if (lang.length >= 4) return lang;
  return LOCALE_MAP[lang] ?? "en-US";
}

// `lib.dom.d.ts` declares the event types but not the constructor, so the
// module keeps its own shapes. They are module-scoped on purpose: a global
// `declare` would collide with the lib's declarations.
type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;
interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onend: ((event: Event) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface SpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}
interface SpeechRecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

/**
 * Resolved lazily (inside the mount effect and inside `start`) so no `window`
 * read happens at import time or during render.
 */
function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const joinTranscript = (final: string, interim: string): string => (final + interim).trimStart();

export function useSpeechRecognition(): UseSpeechRecognitionReturn {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<DictationError>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const finalTranscriptRef = useRef("");
  const interimTranscriptRef = useRef("");

  useEffect(() => {
    setSupported(getSpeechRecognitionCtor() !== null);
  }, []);

  const start = useCallback((options?: StartDictationOptions) => {
    if (recognitionRef.current) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    const recognition = new Ctor();
    recognitionRef.current = recognition;
    // One phrase per activation: the microphone closes when the phrase ends.
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = toBcp47(options?.language ?? "en");

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      // A stopped instance can still deliver a late result: it must never
      // append to the live session's transcript.
      if (recognitionRef.current !== recognition) return;
      let newInterim = "";
      let newFinal = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;
        if (result.isFinal) {
          newFinal += result[0]?.transcript ?? "";
        } else {
          newInterim += result[0]?.transcript ?? "";
        }
      }
      if (newFinal) {
        finalTranscriptRef.current += newFinal;
        interimTranscriptRef.current = "";
      } else {
        // Interim results are re-sent as they grow: replace, never append.
        interimTranscriptRef.current = newInterim;
      }
      setTranscript(joinTranscript(finalTranscriptRef.current, interimTranscriptRef.current));
    };

    const releaseIfCurrent = () => {
      // Only the instance that still owns the slot may report "idle": a late
      // `onend` from a stopped instance must not deactivate a live restart.
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setListening(false);
    };

    recognition.onend = () => {
      releaseIfCurrent();
    };

    recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
      // Stale errors from a replaced instance are not the user's problem.
      if (recognitionRef.current !== recognition) return;
      releaseIfCurrent();
      switch (event.error) {
        case "not-allowed":
        case "service-not-allowed":
          setError("chat.dictation.denied");
          break;
        case "no-speech":
        case "aborted":
          // The user simply did not speak: no error copy.
          break;
        default:
          setError("chat.dictation.failed");
      }
    };

    try {
      recognition.start();
      setListening(true);
      setError(null);
    } catch {
      // Some browsers throw when `start()` races an already-started instance.
      releaseIfCurrent();
      setError("chat.dictation.failed");
    }
  }, []);

  const stop = useCallback(() => {
    const recognition = recognitionRef.current;
    // Release the slot now: a stop followed by a quick restart must not be
    // swallowed by the stopped instance's still-pending `onend`.
    recognitionRef.current = null;
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Recognition may already have ended.
      }
    }
    interimTranscriptRef.current = "";
    setTranscript(finalTranscriptRef.current.trimStart());
    setListening(false);
  }, []);

  const resetTranscript = useCallback(() => {
    finalTranscriptRef.current = "";
    interimTranscriptRef.current = "";
    setTranscript("");
  }, []);

  useEffect(() => {
    return () => {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        try {
          recognition.abort();
        } catch {
          // Unmounting: nothing useful to do with a failed abort.
        }
      }
    };
  }, []);

  return { supported, listening, transcript, error, start, stop, resetTranscript };
}

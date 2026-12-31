// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";
import { createStreamState, reduceStreamEvent } from "@/lib/chat-stream";

const ev = (event: string, data: unknown) => ({
  event,
  data: typeof data === "string" ? data : JSON.stringify(data),
});

describe("reduceStreamEvent", () => {
  it("appends token chunks and falls back to raw text", () => {
    let s = createStreamState(null);
    s = reduceStreamEvent(s, ev("token", "Ciao"));
    s = reduceStreamEvent(s, ev("token", " mondo"));
    expect(s.content).toBe("Ciao mondo");
  });

  it("adopts the chatId from the chat event", () => {
    const s = reduceStreamEvent(createStreamState(null), ev("chat", { chatId: "c1" }));
    expect(s.chatId).toBe("c1");
  });

  it("accumulates thinking and citations", () => {
    let s = createStreamState("c1");
    s = reduceStreamEvent(s, ev("thinking", { content: "penso" }));
    s = reduceStreamEvent(
      s,
      ev("citations", { sources: [{ documentId: "d1", documentName: "Doc" }] }),
    );
    expect(s.thinking).toBe("penso");
    expect(s.sources).toHaveLength(1);
  });

  it("stores status and a valid plan", () => {
    let s = createStreamState("c1");
    s = reduceStreamEvent(s, ev("status", { message: "Cerco" }));
    s = reduceStreamEvent(s, ev("plan", { goal: "g", steps: [{ step: 1, action: "a" }] }));
    expect(s.statusMessage).toBe("Cerco");
    expect(s.plan?.goal).toBe("g");
  });

  it("ignores an invalid plan", () => {
    const s = reduceStreamEvent(createStreamState("c1"), ev("plan", { goal: 1 }));
    expect(s.plan).toBeNull();
  });

  it("captures done payload and prefers its final content", () => {
    let s = reduceStreamEvent(createStreamState("c1"), ev("token", "parziale"));
    s = reduceStreamEvent(s, ev("done", { chatId: "c1", messageId: "m1", content: "finale" }));
    expect(s.done?.messageId).toBe("m1");
    expect(s.content).toBe("finale");
  });

  it("keeps accumulated content when done has neither content nor messageId", () => {
    let s = reduceStreamEvent(createStreamState("c1"), ev("token", "parziale"));
    s = reduceStreamEvent(s, ev("done", { chatId: "c1" }));
    expect(s.content).toBe("parziale");
    expect(s.done?.messageId ?? null).toBeNull();
  });

  it("keeps accumulated content when done carries an empty content", () => {
    let s = reduceStreamEvent(createStreamState("c1"), ev("token", "parziale"));
    s = reduceStreamEvent(s, ev("done", { chatId: "c1", messageId: "m1", content: "" }));
    expect(s.content).toBe("parziale");
  });

  it("sets an error without throwing on junk", () => {
    const s = reduceStreamEvent(createStreamState("c1"), ev("error", { error: "boom" }));
    expect(s.error).toBe("boom");
    expect(s.errorCode).toBeNull();
    expect(s.errorDetail).toBeNull();
  });

  it("reads additive error code and detail while keeping the generic fallback", () => {
    const initial = createStreamState("c1");
    expect(initial.errorCode).toBeNull();
    expect(initial.errorDetail).toBeNull();
    const s = reduceStreamEvent(
      initial,
      ev("error", { error: "boom", code: "provider_unreachable", detail: "upstream down" }),
    );
    expect(s.error).toBe("boom");
    expect(s.errorCode).toBe("provider_unreachable");
    expect(s.errorDetail).toBe("upstream down");

    const fallback = reduceStreamEvent(initial, ev("error", {}));
    expect(fallback.error).toBe("Streaming failed");
    expect(fallback.errorCode).toBeNull();
    expect(fallback.errorDetail).toBeNull();
  });

  it("leaves unknown events untouched", () => {
    const before = createStreamState("c1");
    expect(reduceStreamEvent(before, ev("mystery", "x"))).toEqual(before);
  });
});

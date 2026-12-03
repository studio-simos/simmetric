// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { drainSseFrames } from "@/lib/sse-frames";

describe("drainSseFrames", () => {
  it("estrae più frame completi in un colpo solo", () => {
    const { frames, rest } = drainSseFrames(
      'event: progress\ndata: {"status":"a"}\n\nevent: done\ndata: {"modelName":"m"}\n\n',
    );
    expect(frames).toEqual([
      { event: "progress", data: '{"status":"a"}' },
      { event: "done", data: '{"modelName":"m"}' },
    ]);
    expect(rest).toBe("");
  });

  it("tiene il frame parziale in rest e lo completa alla chiamata successiva", () => {
    const first = drainSseFrames('event: progress\ndata: {"status":"a"}\n\nevent: done\ndata: {"mod');
    expect(first.frames).toEqual([{ event: "progress", data: '{"status":"a"}' }]);
    expect(first.rest).toBe('event: done\ndata: {"mod');

    const second = drainSseFrames(`${first.rest}elName":"m"}\n\n`);
    expect(second.frames).toEqual([{ event: "done", data: '{"modelName":"m"}' }]);
    expect(second.rest).toBe("");
  });

  it("accetta separatori CRLF", () => {
    const { frames } = drainSseFrames("event: progress\r\ndata: {}\r\n\r\n");
    expect(frames).toEqual([{ event: "progress", data: "{}" }]);
  });

  it("ignora commenti e campi sconosciuti", () => {
    const { frames } = drainSseFrames(
      ": keep-alive\nevent: progress\nretry: 3000\nfoo: bar\ndata: {}\n\n",
    );
    expect(frames).toEqual([{ event: "progress", data: "{}" }]);
  });

  it("usa l'evento di default per un blocco con soli data", () => {
    expect(drainSseFrames("data: hello\n\n").frames).toEqual([
      { event: "message", data: "hello" },
    ]);
  });

  it("unisce più righe data con un a capo", () => {
    expect(drainSseFrames("data: uno\ndata: due\n\n").frames).toEqual([
      { event: "message", data: "uno\ndue" },
    ]);
  });

  it("scarta un blocco senza righe data", () => {
    expect(drainSseFrames("event: progress\n\n").frames).toEqual([]);
  });

  it("non lancia mai su testo arbitrario", () => {
    expect(() => drainSseFrames("garbage")).not.toThrow();
    expect(drainSseFrames("garbage").frames).toEqual([]);
    expect(drainSseFrames("\u0000\u0001nonsense\n\n").frames).toEqual([]);
  });
});

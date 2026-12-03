// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Unit tests for the shared Ollama SSRF policy used by /probe-llm and the
 * setup-wizard Provider seed.
 */

import { ollamaGuardOptions } from "../utils/ollamaGuardPolicy";

describe("ollamaGuardOptions", () => {
  it("ollama: loopback allowed only for the configured host or the localhost default", () => {
    expect(
      ollamaGuardOptions(
        { type: "ollama", baseUrl: "http://ollama:11434" },
        "http://ollama:11434",
        true,
      ),
    ).toEqual({ allowLoopback: true, allowPrivate: true });

    // Same private host, flag off → private stays blocked.
    expect(
      ollamaGuardOptions(
        { type: "ollama", baseUrl: "http://ollama:11434" },
        "http://ollama:11434",
        false,
      ),
    ).toEqual({ allowLoopback: true, allowPrivate: false });

    // The documented localhost default is reachable without the flag.
    for (const baseUrl of ["http://localhost:11434", "http://127.0.0.1:11434"]) {
      expect(
        ollamaGuardOptions({ type: "ollama", baseUrl }, "http://ollama:11434", false),
      ).toEqual({ allowLoopback: true, allowPrivate: false });
    }

    // A different private host is never opened, even with the flag on.
    expect(
      ollamaGuardOptions(
        { type: "ollama", baseUrl: "http://redis:6379" },
        "http://ollama:11434",
        true,
      ),
    ).toEqual({ allowLoopback: false, allowPrivate: false });
  });

  it("ollama: an arbitrary loopback target from the wizard stays closed", () => {
    expect(
      ollamaGuardOptions(
        { type: "ollama", baseUrl: "http://127.0.0.1:6379" },
        "http://ollama:11434",
        true,
      ),
    ).toEqual({ allowLoopback: false, allowPrivate: false });
  });

  it("remote providers: no loopback and no private targets, regardless of the flag", () => {
    expect(
      ollamaGuardOptions(
        { type: "openai", baseUrl: "http://127.0.0.1:8080/v1" },
        "http://ollama:11434",
        true,
      ),
    ).toEqual({ allowLoopback: false, allowPrivate: false });
  });

  it("unparseable URL: loopback and private stay closed (the guard rejects it)", () => {
    expect(
      ollamaGuardOptions({ type: "ollama", baseUrl: "not a url" }, "http://ollama:11434", true),
    ).toEqual({ allowLoopback: false, allowPrivate: false });
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { buildAppCsp, resolveApiOrigin } from "../lib/csp";

const NONCE = "abc123==";

describe("buildAppCsp (Phase 252 / D-06)", () => {
  it("grants same-origin scripts with the nonce and keeps WASM alive", () => {
    const csp = buildAppCsp(NONCE, null);
    expect(csp).toContain(
      "script-src 'self' 'nonce-abc123==' 'wasm-unsafe-eval'",
    );
  });

  it("allows inline styles (app + standalone error page ship them inline)", () => {
    expect(buildAppCsp(NONCE, null)).toContain(
      "style-src 'self' 'unsafe-inline'",
    );
  });

  it("forbids framing and objects", () => {
    const csp = buildAppCsp(NONCE, null);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it("includes an absolute API origin in connect-src", () => {
    expect(buildAppCsp(NONCE, "https://api.example.com")).toContain(
      "connect-src 'self' https://api.example.com",
    );
  });

  it("does not widen connect-src when the API is same-origin", () => {
    const csp = buildAppCsp(NONCE, null);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain("http");
  });

  it("grants the Tauri IPC transport on the desktop arm only (G-265-1)", () => {
    const csp = buildAppCsp(NONCE, null, true);
    expect(csp).toContain("connect-src 'self' ipc: http://ipc.localhost");
  });

  it("keeps the absolute API origin alongside the IPC grant on the desktop arm", () => {
    const csp = buildAppCsp(NONCE, "https://api.example.com", true);
    expect(csp).toContain(
      "connect-src 'self' ipc: http://ipc.localhost https://api.example.com",
    );
  });

  it("the desktop flag defaults off, so the web arm carries no IPC source", () => {
    expect(buildAppCsp(NONCE, null)).not.toContain("ipc:");
  });

  it("the nonce appears exactly once, in the script grant", () => {
    const csp = buildAppCsp(NONCE, null);
    expect(csp.split("nonce-abc123==").length - 1).toBe(1);
  });
});

describe("resolveApiOrigin", () => {
  it("relative base → same-origin only", () => {
    expect(resolveApiOrigin("/api")).toBeNull();
  });

  it("absolute base → its origin", () => {
    expect(resolveApiOrigin("https://api.example.com/v1")).toBe(
      "https://api.example.com",
    );
  });

  it("absent or unparseable → same-origin only (fail closed)", () => {
    expect(resolveApiOrigin(undefined)).toBeNull();
  });

  it("rejects protocol-relative, backslash and non-http(s) schemes", () => {
    expect(resolveApiOrigin("//evil.example")).toBeNull();
    expect(resolveApiOrigin("/\\evil.example")).toBeNull();
    expect(resolveApiOrigin("data:text/html,<script>")).toBeNull();
    expect(resolveApiOrigin("blob:https://evil.example/uuid")).toBeNull();
    expect(resolveApiOrigin("javascript:alert(1)")).toBeNull();
  });

  it("rejects a literal null origin", () => {
    expect(resolveApiOrigin("https://")).toBeNull();
  });
});

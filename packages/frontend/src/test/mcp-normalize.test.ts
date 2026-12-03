// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeMcpConnection,
  normalizeMcpConnectionList,
  normalizeMcpConnectionListDetailed,
  normalizeMcpTestResult,
} from "@/lib/mcp-normalize";

const row = {
  id: "c1",
  name: "Documenti",
  url: "https://mcp.example/sse",
  transportType: "sse",
  enabled: true,
  projectId: "p1",
  workspaceId: null,
  liveStatus: "connected",
  toolCount: 7,
  lastError: null,
  headers: { Authorization: "Bearer x" },
  authType: "static",
  hasCredential: true,
  authHeaderName: "Authorization",
  authValuePrefix: "Bearer ",
};

describe("normalizeMcpConnection", () => {
  it("legge una connessione con stato e strumenti", () => {
    expect(normalizeMcpConnection(row)).toEqual({
      id: "c1",
      name: "Documenti",
      url: "https://mcp.example/sse",
      transportType: "sse",
      enabled: true,
      projectId: "p1",
      workspaceId: null,
      liveStatus: "connected",
      toolCount: 7,
      lastError: null,
      headers: { Authorization: "Bearer x" },
      authType: "static",
      hasCredential: true,
      authHeaderName: "Authorization",
      authValuePrefix: "Bearer ",
    });
  });

  // quick 261117-stu: the credential shape is non-secret and defaults cleanly.
  it("legge hasCredential e la forma non segreta, con i default", () => {
    const configured = normalizeMcpConnection({
      ...row,
      hasCredential: true,
      authHeaderName: "X-Api-Key",
      authValuePrefix: "",
    });
    expect(configured?.hasCredential).toBe(true);
    expect(configured?.authHeaderName).toBe("X-Api-Key");
    expect(configured?.authValuePrefix).toBe("");

    const bare = normalizeMcpConnection({ id: "c2", name: "N", url: "https://x" });
    expect(bare?.hasCredential).toBe(false);
    expect(bare?.authHeaderName).toBe("Authorization");
    expect(bare?.authValuePrefix).toBe("Bearer ");
  });

  it("scarta le connessioni senza id o senza nome", () => {
    expect(normalizeMcpConnection({ ...row, id: "" })).toBeNull();
    expect(normalizeMcpConnection({ ...row, name: "  " })).toBeNull();
    expect(normalizeMcpConnectionList([row, { url: "x" }, null])).toHaveLength(1);
  });

  it("tratta uno stato sconosciuto come disconnesso", () => {
    expect(normalizeMcpConnection({ ...row, liveStatus: "boh" })?.liveStatus).toBe("disconnected");
  });

  it("tratta header malformati come vuoti, senza scartare la riga", () => {
    const broken = normalizeMcpConnection({ ...row, headers: "non un dizionario" });
    expect(broken).not.toBeNull();
    expect(broken?.headers).toEqual({});
    expect(normalizeMcpConnection({ ...row, headers: { a: 1 } })?.headers).toEqual({});
  });

  it("distingue una lista illeggibile da una vuota", () => {
    expect(normalizeMcpConnectionListDetailed({})).toBeNull();
    expect(normalizeMcpConnectionListDetailed("nope")).toBeNull();
    expect(normalizeMcpConnectionListDetailed([])).toEqual({ connections: [], skipped: 0 });
  });

  it("conta le righe che non è riuscita a leggere", () => {
    expect(normalizeMcpConnectionListDetailed([row, { url: "x" }, null])).toEqual({
      connections: [normalizeMcpConnection(row)],
      skipped: 2,
    });
  });

  it("legge l'esito di una prova", () => {
    expect(normalizeMcpTestResult({ success: true, toolCount: 3 })).toEqual({
      success: true,
      toolCount: 3,
      error: null,
    });
    expect(normalizeMcpTestResult({ success: false, error: "boom" })).toEqual({
      success: false,
      toolCount: null,
      error: "boom",
    });
  });
});

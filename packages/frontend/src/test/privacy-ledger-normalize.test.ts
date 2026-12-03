// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizePrivacyLedger } from "@/lib/privacy-ledger-normalize";

const ROW = {
  id: "l1",
  kind: "online",
  origin: "server",
  pipeline: "chat",
  providerId: "p1",
  model: "m1",
  userId: "u1",
  chatId: "c1",
  documentId: null,
  bytes: 120,
  statusCode: 200,
  payload: '{"masked":true}',
  createdAt: "2026-11-04T09:00:00Z",
};

describe("normalizePrivacyLedger", () => {
  it("legge le righe e il totale", () => {
    expect(normalizePrivacyLedger({ logs: [ROW], total: 1 })).toEqual({
      logs: [ROW],
      skipped: 0,
      total: 1,
    });
  });

  it("accetta campi opzionali null e payload assente", () => {
    const local = {
      ...ROW,
      kind: "local",
      origin: "collector",
      providerId: null,
      model: null,
      userId: null,
      chatId: null,
      bytes: null,
      statusCode: null,
      payload: null,
    };
    expect(normalizePrivacyLedger({ logs: [local], total: 1 })?.logs[0]).toEqual(local);
  });

  it("omette le righe con vocabolario o tipi sbagliati", () => {
    expect(
      normalizePrivacyLedger({
        logs: [
          ROW,
          { ...ROW, kind: "other" },
          { ...ROW, origin: "edge" },
          { ...ROW, bytes: -1 },
          { ...ROW, statusCode: "200" },
          { ...ROW, createdAt: "" },
          null,
        ],
        total: 7,
      }),
    ).toEqual({ logs: [ROW], skipped: 6, total: 7 });
  });

  it("un involucro non valido è illeggibile", () => {
    expect(normalizePrivacyLedger({ logs: "x", total: 1 })).toBeNull();
    expect(normalizePrivacyLedger({ logs: [] })).toBeNull();
    expect(normalizePrivacyLedger({ logs: [], total: -1 })).toBeNull();
    expect(normalizePrivacyLedger({ logs: [], total: 1.5 })).toBeNull();
    expect(normalizePrivacyLedger([])).toBeNull();
    expect(normalizePrivacyLedger(null)).toBeNull();
  });
});

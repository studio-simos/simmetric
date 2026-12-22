// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  hasActiveDocuments,
  normalizeAclMode,
  normalizeDocument,
  normalizeDocumentAclPayload,
  normalizeDocuments,
} from "@/lib/document-normalize";
import { hasDlpPlaceholders, type DocumentSummary } from "@/lib/document-types";

const row = {
  id: "d1",
  workspaceId: "w1",
  name: "Manuale.pdf",
  type: "pdf",
  chunkCount: 12,
  embeddingModel: "text-embedding-3-small",
  status: "completed",
  statusMessage: null,
  progress: 100,
  fileSize: 2048,
  createdAt: "2026-11-03T10:00:00Z",
};

describe("normalizeDocuments", () => {
  it("accepts the legacy array", () => {
    expect(normalizeDocuments([row])).toHaveLength(1);
  });

  it("unwraps the paginated envelope", () => {
    expect(normalizeDocuments({ items: [row], nextCursor: null })).toHaveLength(1);
  });

  it("drops rows without id or name", () => {
    expect(normalizeDocuments([{ id: "d1" }, { name: "Solo nome" }])).toEqual([]);
  });

  it("drops rows with an unknown status", () => {
    expect(normalizeDocument({ ...row, status: "boh" })).toBeNull();
  });

  it("defaults missing fields instead of inventing values", () => {
    expect(normalizeDocument({ id: "d2", name: "Senza extra", status: "pending" })).toMatchObject({
      workspaceId: "",
      type: "",
      chunkCount: 0,
      embeddingModel: "",
      statusMessage: null,
      progress: 0,
      fileSize: 0,
      createdAt: "",
    });
  });

  it("conserva i campi DLP e li azzera quando mancano", () => {
    const scanned = normalizeDocument({
      id: "d1",
      name: "Contratto",
      status: "completed",
      dlpScanState: "scanned",
      dlpScannedAt: "2026-11-03T10:00:00Z",
      dlpEntityCount: 4,
    });
    expect(scanned).toMatchObject({
      dlpScanState: "scanned",
      dlpScannedAt: "2026-11-03T10:00:00Z",
      dlpEntityCount: 4,
    });

    const legacy = normalizeDocument({ id: "d2", name: "Vecchio", status: "completed" });
    expect(legacy).toMatchObject({ dlpScanState: null, dlpScannedAt: null, dlpEntityCount: null });
  });

  it("tratta una stringa DLP vuota come campo assente", () => {
    expect(
      normalizeDocument({
        id: "d3",
        name: "Senza scansione",
        status: "completed",
        dlpScanState: "",
        dlpScannedAt: "",
      }),
    ).toMatchObject({ dlpScanState: null, dlpScannedAt: null });
  });

  it("returns null for an unreadable payload", () => {
    expect(normalizeDocuments(null)).toBeNull();
    expect(normalizeDocuments("x")).toBeNull();
    expect(normalizeDocuments({ nope: true })).toBeNull();
  });
});

describe("normalizeAclMode", () => {
  it("restricts only on the exact roles marker", () => {
    expect(normalizeAclMode("roles")).toBe("roles");
  });

  it("normalizes missing, empty, non-string and unknown values to workspace", () => {
    expect(normalizeAclMode(undefined)).toBe("workspace");
    expect(normalizeAclMode("")).toBe("workspace");
    expect(normalizeAclMode(null)).toBe("workspace");
    expect(normalizeAclMode(42)).toBe("workspace");
    expect(normalizeAclMode("admin")).toBe("workspace");
    expect(normalizeAclMode("ROLES")).toBe("workspace");
    expect(normalizeAclMode(["roles"])).toBe("workspace");
  });

  it("maps the document row aclMode safely", () => {
    expect(normalizeDocument({ ...row, aclMode: "roles" })).toMatchObject({ aclMode: "roles" });
    expect(normalizeDocument({ ...row, aclMode: "boh" })).toMatchObject({ aclMode: "workspace" });
    expect(normalizeDocument(row)).toMatchObject({ aclMode: "workspace" });
  });
});

describe("normalizeDocumentAclPayload", () => {
  it("accepts both modes with canonical, deduped roles", () => {
    expect(normalizeDocumentAclPayload({ mode: "workspace", roles: [] })).toEqual({
      mode: "workspace",
      roles: [],
    });
    expect(
      normalizeDocumentAclPayload({
        mode: "roles",
        roles: ["owner", "viewer", "owner", "editor"],
      }),
    ).toEqual({ mode: "roles", roles: ["viewer", "editor", "owner"] });
  });

  it("keeps the explicit fail-closed empty roles list", () => {
    expect(normalizeDocumentAclPayload({ mode: "roles", roles: [] })).toEqual({
      mode: "roles",
      roles: [],
    });
  });

  it("returns null for any unreadable shape", () => {
    expect(normalizeDocumentAclPayload(null)).toBeNull();
    expect(normalizeDocumentAclPayload([])).toBeNull();
    expect(normalizeDocumentAclPayload("roles")).toBeNull();
    expect(normalizeDocumentAclPayload({ mode: "roles" })).toBeNull();
    expect(normalizeDocumentAclPayload({ mode: "admin", roles: [] })).toBeNull();
    expect(normalizeDocumentAclPayload({ mode: "roles", roles: "viewer" })).toBeNull();
    expect(normalizeDocumentAclPayload({ mode: "roles", roles: ["admin"] })).toBeNull();
    expect(normalizeDocumentAclPayload({ mode: "roles", roles: ["viewer", 1] })).toBeNull();
    expect(normalizeDocumentAclPayload({ nope: true })).toBeNull();
  });

  it("validates roles even when the mode is workspace", () => {
    expect(normalizeDocumentAclPayload({ mode: "workspace", roles: ["viewer"] })).toEqual({
      mode: "workspace",
      roles: ["viewer"],
    });
    expect(normalizeDocumentAclPayload({ mode: "workspace", roles: ["admin"] })).toBeNull();
  });
});

describe("hasDlpPlaceholders", () => {
  it("riconosce un token segnaposto", () => {
    expect(hasDlpPlaceholders("[PERSON_1] ha firmato")).toBe(true);
    expect(hasDlpPlaceholders("[ GOV_ID_12 ]")).toBe(true);
  });

  it("è falsa su testo pulito o assente", () => {
    expect(hasDlpPlaceholders("Nessun segreto")).toBe(false);
    expect(hasDlpPlaceholders(undefined)).toBe(false);
  });
});

describe("hasActiveDocuments", () => {
  const doc = (status: DocumentSummary["status"]): DocumentSummary => ({
    id: "d1",
    workspaceId: "w1",
    name: "Doc",
    type: "pdf",
    chunkCount: 0,
    embeddingModel: "",
    status,
    statusMessage: null,
    progress: 0,
    fileSize: 0,
    createdAt: "",
    dlpScanState: null,
    dlpScannedAt: null,
    dlpEntityCount: null,
    aclMode: "workspace",
  });

  it("is true only while a document is pending or processing", () => {
    expect(hasActiveDocuments([doc("completed")])).toBe(false);
    expect(hasActiveDocuments([doc("processing")])).toBe(true);
    expect(hasActiveDocuments([doc("pending")])).toBe(true);
    expect(hasActiveDocuments([doc("failed"), doc("cancelled")])).toBe(false);
  });
});

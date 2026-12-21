// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { DocumentPrivacyChip } from "@/components/knowledge/document-privacy-chip";
import { PendingDraftRow } from "@/components/knowledge/pending-draft-row";
import { clearToken, setToken } from "@/lib/auth-token";
import { normalizeRequestPrivacy } from "@/lib/privacy-request-normalize";
import { queryKeys } from "@/lib/query-keys";
import type { UploadDraft } from "@/lib/upload-draft-types";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearToken();
});

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;
const fail = (status = 500) =>
  ({
    ok: false,
    status,
    statusText: "Server Error",
    json: async () => ({ error: { message: "boom" } }),
  }) as Response;

function mockLedger(body: unknown, status = 200) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/documents/d1/privacy-ledger")) {
      return Promise.resolve(status === 200 ? ok(body) : fail(status));
    }
    return Promise.resolve(ok({}));
  });
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderChip(documentId = "d1") {
  const client = newClient();
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <DocumentPrivacyChip documentId={documentId} />
      </QueryClientProvider>,
    ),
  };
}

async function settled(client: QueryClient, documentId = "d1") {
  await waitFor(() =>
    expect(client.getQueryState(queryKeys.privacyLedger.request(documentId))?.status).toBe(
      "success",
    ),
  );
}

describe("DocumentPrivacyChip", () => {
  it("mostra Online quando almeno una riga è online", async () => {
    mockLedger({ logs: [{ kind: "online" }, { kind: "local" }], total: 2 });
    const { client } = renderChip();

    expect(await screen.findByText(/Online/i)).toBeInTheDocument();

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain("/api/documents/d1/privacy-ledger?limit=20");
    await settled(client);
  });

  it("mostra Air-gapped quando nessuna riga è online", async () => {
    mockLedger({ logs: [{ kind: "local" }, { kind: "local" }], total: 2 });
    renderChip();

    expect(await screen.findByText(/Air-gapped/i)).toBeInTheDocument();
  });

  it("non inventa un verdetto: zero righe → nulla", async () => {
    mockLedger({ logs: [], total: 0 });
    const { client, container } = renderChip();

    await settled(client);
    expect(container).toBeEmptyDOMElement();
  });

  it("non inventa un verdetto: corpo illeggibile → nulla, nessun crash", async () => {
    mockLedger({ nope: true });
    const { client, container } = renderChip();

    await settled(client);
    expect(container).toBeEmptyDOMElement();
  });

  it("non inventa un verdetto: righe tutte invalide → nulla", async () => {
    mockLedger({ logs: [{ kind: "bogus" }, { nope: true }], total: 2 });
    const { client, container } = renderChip();

    await settled(client);
    expect(container).toBeEmptyDOMElement();
  });

  it("un errore HTTP resta invisibile: la superficie è decorativa", async () => {
    mockLedger(null, 500);
    const { client, container } = renderChip();

    await waitFor(() =>
      expect(client.getQueryState(queryKeys.privacyLedger.request("d1"))?.status).toBe("error"),
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("normalizeRequestPrivacy", () => {
  it("conta solo le righe con un kind valido", () => {
    expect(
      normalizeRequestPrivacy({
        logs: [{ kind: "online" }, { kind: "bogus" }, { kind: "local" }, { nope: true }],
        total: 4,
      }),
    ).toEqual({ online: true, counted: 2 });
  });

  it("zero righe è un verdetto vuoto, non un corpo illeggibile", () => {
    expect(normalizeRequestPrivacy({ logs: [], total: 0 })).toEqual({
      online: false,
      counted: 0,
    });
  });

  it("un corpo non leggibile è null", () => {
    expect(normalizeRequestPrivacy({ nope: true })).toBeNull();
    expect(normalizeRequestPrivacy({ logs: "nope" })).toBeNull();
    expect(normalizeRequestPrivacy(null)).toBeNull();
  });
});

function draftRow(overrides: Partial<UploadDraft> = {}): UploadDraft {
  return {
    id: "draft-1",
    parseStatus: "assigned",
    originalName: "a.pdf",
    fileSize: 2048,
    mimeType: "application/pdf",
    expiresAt: "2026-11-06T10:00:00Z",
    ragStatus: "completed",
    kbStatus: null,
    ragProgress: null,
    kbProgress: null,
    ragEnabled: true,
    kbEnabled: true,
    assignedArchiveId: null,
    ragJobId: null,
    ...overrides,
  };
}

function renderRow(draft: UploadDraft) {
  const client = newClient();
  return render(
    <QueryClientProvider client={client}>
      <PendingDraftRow
        draft={draft}
        selected={false}
        canWrite={false}
        renaming={false}
        renameValue=""
        deleteBlocked={false}
        busy={false}
        onToggleSelect={() => {}}
        onStartRename={() => {}}
        onRenameChange={() => {}}
        onCommitRename={() => {}}
        onCancelRename={() => {}}
        onRetryLeg={() => {}}
        onCancelDraft={() => {}}
        onDelete={() => {}}
      />
    </QueryClientProvider>,
  );
}

describe("PendingDraftRow privacy chip", () => {
  it("aggancia il chip alla gamba RAG quando il draft ha un documento", async () => {
    mockLedger({ logs: [{ kind: "local" }], total: 1 });
    renderRow(draftRow({ ragJobId: "d1" }));

    const chip = await screen.findByText(/Air-gapped/i);
    expect(chip.closest("li")).not.toBeNull();
    expect(screen.getByText("RAG")).toBeInTheDocument();
  });

  it("non chiede nulla senza il documento RAG", () => {
    renderRow(draftRow({ ragJobId: null }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Online/i)).toBeNull();
    expect(screen.queryByText(/Air-gapped/i)).toBeNull();
  });
});

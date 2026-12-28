// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "@/i18n";
import { ArchiveIngestDialog } from "@/components/knowledge/archive-ingest-dialog";
import { setToken } from "@/lib/auth-token";

const fetchMock = vi.fn();
let workspaces: Array<Record<string, unknown>> = [];
let uploadFailure: { status: number; error: string } | null = null;
let uploadPending = false;
let assignFailure: { status: number; error: string } | null = null;
let kbResult: string | null = "fulfilled";
let workspacesFail = false;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
  workspaces = [{ id: "w1", name: "Ops", projectId: "p1", project: { name: "Azienda" } }];
  uploadFailure = null;
  uploadPending = false;
  assignFailure = null;
  kbResult = "fulfilled";
  workspacesFail = false;
});
afterEach(() => vi.unstubAllGlobals());

const ok = (body: unknown, status = 200) =>
  ({ ok: true, status, json: async () => body }) as Response;

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/auth/me")) {
      return Promise.resolve(ok({ id: "u1", username: "admin", permissions: [], roles: [] }));
    }
    if (url.endsWith("/api/workspaces") && method === "GET") {
      if (workspacesFail) {
        return Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: async () => ({ error: "boom" }),
        } as Response);
      }
      return Promise.resolve(ok(workspaces));
    }
    if (url.endsWith("/api/uploads") && method === "POST") {
      if (uploadPending) return new Promise(() => {});
      if (uploadFailure) {
        return Promise.resolve({
          ok: false,
          status: uploadFailure.status,
          statusText: "Bad Request",
          json: async () => ({ error: uploadFailure?.error }),
        } as Response);
      }
      return Promise.resolve(ok({ id: "d1" }, 201));
    }
    if (url.includes("/api/uploads/") && url.endsWith("/assign") && method === "POST") {
      if (assignFailure) {
        return Promise.resolve({
          ok: false,
          status: assignFailure.status,
          statusText: "Bad Request",
          json: async () => ({ error: assignFailure?.error }),
        } as Response);
      }
      return Promise.resolve(ok({ id: "d1", parseStatus: "assigned", kbResult }));
    }
    return Promise.resolve(ok([]));
  });
}

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <ArchiveIngestDialog archiveId="a1" onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onClose };
}

const pdf = new File(["contenuto"], "contratto.pdf", { type: "application/pdf" });

describe("ArchiveIngestDialog", () => {
  it("uploads a file to the chosen workspace and attaches it to the archive", async () => {
    mockApi();
    const { onClose } = renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const staging = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/uploads") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect((staging?.[1] as RequestInit | undefined)?.body).toBeInstanceOf(FormData);
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/uploads/d1/assign")),
    ).toBe(true);
  });

  it("imports an https URL without staging a file", async () => {
    mockApi();
    const { onClose } = renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.click(screen.getByRole("button", { name: "Importa URL" }));
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "https://esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/uploads") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit | undefined)?.body))).toMatchObject({
      sourceType: "url",
      archiveId: "a1",
      workspaceId: "w1",
    });
  });

  it("refuses a non-https URL without calling the server", async () => {
    mockApi();
    renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.click(screen.getByRole("button", { name: "Importa URL" }));
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("https://"),
    );
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith("/api/uploads") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(false);
  });

  it("says so when there is no workspace to stage into", async () => {
    workspaces = [];
    mockApi();
    renderDialog();

    expect(await screen.findByText(/nessun workspace/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Aggiungi all'archivio" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the server message", async () => {
    uploadFailure = {
      status: 400,
      error: "Knowledge Base accepts only .md, .txt, .csv, .xlsx, .docx, .pptx, PDF, and images",
    };
    mockApi();
    renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("Knowledge Base accepts only"),
    );
  });

  it("says the file was staged but not attached when the assignment fails", async () => {
    assignFailure = { status: 400, error: "Knowledge Base accepts only PDF" };
    mockApi();
    renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Il file è stato caricato ma non collegato all'archivio");
  });

  it("does not report success when the knowledge base leg is rejected", async () => {
    kbResult = "rejected";
    mockApi();
    const { onClose } = renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [pdf] } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("normalizes an uppercase https scheme", async () => {
    mockApi();
    renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.click(screen.getByRole("button", { name: "Importa URL" }));
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "HTTPS://Esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url).endsWith("/api/uploads") &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true),
    );
    const post = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/api/uploads") &&
        (init as RequestInit | undefined)?.method === "POST",
    );
    expect(JSON.parse(String((post?.[1] as RequestInit | undefined)?.body))).toMatchObject({
      url: "https://esempio.test/doc",
    });
  });

  it("reports a workspace list that failed to load", async () => {
    workspacesFail = true;
    mockApi();
    renderDialog();

    expect(await screen.findByText(/non è stato possibile leggere i workspace/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /riprova/i })).toBeTruthy();
  });

  it("clears a stale error when the mode changes", async () => {
    mockApi();
    renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.click(screen.getByRole("button", { name: "Importa URL" }));
    fireEvent.change(screen.getByLabelText("Indirizzo"), {
      target: { value: "http://esempio.test/doc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi all'archivio" }));
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Carica file" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("submits once even when the button is clicked twice", async () => {
    uploadPending = true;
    mockApi();
    renderDialog();

    await screen.findByRole("option", { name: "Ops" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [pdf] } });
    const submit = screen.getByRole("button", { name: "Aggiungi all'archivio" });
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(submit).toHaveProperty("disabled", true));
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).endsWith("/api/uploads") &&
          (init as RequestInit | undefined)?.method === "POST",
      ),
    ).toHaveLength(1);
  });
});

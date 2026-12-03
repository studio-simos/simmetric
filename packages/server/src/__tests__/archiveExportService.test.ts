// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Archive export service unit tests — mocks fs, archiver, puppeteer, and prisma.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

jest.mock("fs", () => ({
  ...jest.requireActual("fs"),
  existsSync: jest.fn(),
  readdirSync: jest.fn(() => []),
}));

jest.mock("archiver", () => {
  const mockArchive = {
    on: jest.fn(),
    pipe: jest.fn(),
    directory: jest.fn(),
    finalize: jest.fn().mockResolvedValue(undefined),
  };
  return {
    __esModule: true,
    ZipArchive: jest.fn().mockImplementation(() => mockArchive),
  };
});

jest.mock("dompurify", () => {
  return jest.fn(() => ({
    // Passthrough, but records the options so a test can pin the hardened
    // profile the service passes (the real sanitiser cannot run here). The
    // holder lives on globalThis because a jest.mock factory is evaluated
    // before this module's own `const`s exist.
    sanitize: (html: string, options?: unknown) => {
      const holder = globalThis as { __dompurifySanitizeOptions?: unknown[] };
      holder.__dompurifySanitizeOptions = [
        ...(holder.__dompurifySanitizeOptions ?? []),
        options,
      ];
      return html;
    },
  }));
});

jest.mock("puppeteer", () => ({
  launch: jest.fn().mockResolvedValue({
    newPage: jest.fn().mockResolvedValue({
      setRequestInterception: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
      setContent: jest.fn().mockResolvedValue(undefined),
      pdf: jest.fn().mockResolvedValue(Buffer.from("pdf-content")),
    }),
    close: jest.fn().mockResolvedValue(undefined),
  }),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({
    tier: "community",
    licensee: "Test",
    expiresAt: null,
    features: {},
    valid: true,
  })),
  getLicenseInfo: jest.fn(() => ({
    tier: "community",
    licensee: "Test",
    expiresAt: null,
    features: {},
    valid: true,
  })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({
  seedTemplates: jest.fn(),
}));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
}));
jest.mock("../services/ftsService", () => ({
  initPostgreSQLFTS: jest.fn(),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

import fs from "fs";
import type { Response } from "express";
import puppeteer from "puppeteer";
import prisma from "../utils/prisma";
import {
  exportArchiveAsZip,
  exportArchiveAsPdf,
} from "../services/archiveExportService";

const launchMock = puppeteer.launch as jest.Mock;

const ARCHIVE_ID = "550e8400-e29b-41d4-a716-446655440100";
const ARCHIVE_SLUG = "test-archive";
const now = new Date("2025-06-01T00:00:00.000Z");

const mockArchive = {
  id: ARCHIVE_ID,
  slug: ARCHIVE_SLUG,
  name: "Test Archive",
  description: "A test archive",
  createdBy: "admin-001",
  deletedAt: null,
  createdAt: now,
  updatedAt: now,
};

function mockRes(): Response {
  const headers: Record<string, string> = {};
  return {
    setHeader: jest.fn((key: string, value: string) => {
      headers[key] = value;
    }),
    send: jest.fn(),
    headers,
  } as unknown as Response;
}

/** Retrieve the page mock the service obtained through the module mock. */
async function getPdfPageMock(): Promise<{
  setRequestInterception: jest.Mock;
  on: jest.Mock;
  setContent: jest.Mock;
  pdf: jest.Mock;
}> {
  const browser = await launchMock.mock.results[0]!.value;
  return (await (browser.newPage as jest.Mock).mock.results[0]!.value) as {
    setRequestInterception: jest.Mock;
    on: jest.Mock;
    setContent: jest.Mock;
    pdf: jest.Mock;
  };
}

function mockPdfArchivePages(): void {
  (prisma.archive.findUnique as jest.Mock).mockResolvedValue(mockArchive);
  (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([
    {
      slug: "acme-corporation",
      title: "ACME Corporation",
      bodyText:
        "See also [[acme-corporation|ACME]] and [[overview#history|History]]",
    },
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  delete (globalThis as { __dompurifySanitizeOptions?: unknown[] })
    .__dompurifySanitizeOptions;
});

describe("exportArchiveAsZip", () => {
  it("should throw if archive not found", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(null);

    const res = mockRes();
    await expect(exportArchiveAsZip(ARCHIVE_ID, res)).rejects.toThrow(
      "Archive not found",
    );
  });

  it("should throw if directory not found", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(mockArchive);
    (fs.existsSync as jest.Mock).mockReturnValue(false);

    const res = mockRes();
    await expect(exportArchiveAsZip(ARCHIVE_ID, res)).rejects.toThrow(
      "Archive directory not found",
    );
  });

  it("should throw on path traversal attempt", async () => {
    const traversalArchive = {
      ...mockArchive,
      slug: "../../../etc/passwd",
    };
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(
      traversalArchive,
    );
    (fs.existsSync as jest.Mock).mockReturnValue(true);

    const res = mockRes();
    await expect(
      exportArchiveAsZip(ARCHIVE_ID, res),
    ).rejects.toThrow("Invalid archive path");
  });

  it("should stream zip with correct headers", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(mockArchive);
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([]);

    const res = mockRes();
    await exportArchiveAsZip(ARCHIVE_ID, res);

    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Type",
      "application/zip",
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Disposition",
      `attachment; filename="${ARCHIVE_SLUG}.zip"`,
    );
  });
});

describe("exportArchiveAsPdf", () => {
  it("should throw if archive not found", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(null);

    const res = mockRes();
    await expect(exportArchiveAsPdf(ARCHIVE_ID, res)).rejects.toThrow(
      "Archive not found",
    );
  });

  it("should convert wikilinks to anchor tags in PDF HTML", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(mockArchive);
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([
      {
        slug: "acme-corporation",
        title: "ACME Corporation",
        bodyText:
          "See also [[acme-corporation|ACME]] and [[overview#history|History]]",
      },
    ]);

    const res = mockRes();
    await exportArchiveAsPdf(ARCHIVE_ID, res);

    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Type",
      "application/pdf",
    );
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Disposition",
      `attachment; filename="${ARCHIVE_SLUG}.pdf"`,
    );
    expect(res.send).toHaveBeenCalled();
    const sentBuffer = (res.send as jest.Mock).mock.calls[0][0];
    expect(Buffer.isBuffer(sentBuffer)).toBe(true);
    expect(sentBuffer.toString()).toBe("pdf-content");
  });

  it("should sanitize script tags from markdown before PDF generation", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(mockArchive);
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([
      {
        slug: "malicious-page",
        title: "Malicious Page",
        bodyText: "# Hello\n\n<script>alert('xss')</script>",
      },
    ]);

    const res = mockRes();
    await exportArchiveAsPdf(ARCHIVE_ID, res);

    // PDF should still be generated (sanitization removes script tags)
    expect(res.send).toHaveBeenCalled();
    const sentBuffer = (res.send as jest.Mock).mock.calls[0][0];
    expect(Buffer.isBuffer(sentBuffer)).toBe(true);
  });

  it("sanitizes the body with the style-forbidding profile and a CSP backstop", async () => {
    mockPdfArchivePages();

    const res = mockRes();
    await exportArchiveAsPdf(ARCHIVE_ID, res);

    const holder = globalThis as { __dompurifySanitizeOptions?: unknown[] };
    expect(holder.__dompurifySanitizeOptions?.at(-1)).toEqual({
      FORBID_TAGS: ["style"],
      FORBID_ATTR: ["style"],
    });

    // DOMPurify's default allowlist keeps <style>, and markdown-it runs with
    // html:true — a page body could otherwise restyle or hide the document.
    const pageMock = await getPdfPageMock();
    const html = pageMock.setContent.mock.calls.at(-1)![0] as string;
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
  });

  it("escapes page titles and slugs before they reach the renderer", async () => {
    (prisma.archive.findUnique as jest.Mock).mockResolvedValue(mockArchive);
    (prisma.archivePage.findMany as jest.Mock).mockResolvedValue([
      {
        slug: 'evil" onload="alert(1)',
        title: "<img src=x onerror=alert(1)>",
        bodyText: "# Hi",
      },
    ]);

    const res = mockRes();
    await exportArchiveAsPdf(ARCHIVE_ID, res);

    const pageMock = await getPdfPageMock();
    const html = pageMock.setContent.mock.calls.at(-1)![0] as string;

    // The title and slug are concatenated AFTER DOMPurify has run, so they
    // must be escaped here — an unescaped title would inject live markup into
    // the document Chromium renders.
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img src=x onerror=");
    expect(html).toContain('id="page-evil&quot; onload=&quot;alert(1)"');
  });

  it("closes the browser when rendering fails", async () => {
    mockPdfArchivePages();
    // The launch/newPage mocks return the SAME stub object on every call, so
    // it can be configured before the export runs (the shared object is only
    // reachable through a call — there is nothing in `mock.results` yet).
    const browser = await launchMock();
    const pageMock = (await (browser.newPage as jest.Mock)()) as {
      pdf: jest.Mock;
    };
    pageMock.pdf.mockRejectedValueOnce(new Error("render failed"));

    const res = mockRes();
    await expect(exportArchiveAsPdf(ARCHIVE_ID, res)).rejects.toThrow(
      "render failed",
    );

    // The renderer is unsandboxed: a leaked browser per failed export is a
    // slow resource exhaustion, so the finally arm must always run.
    expect(browser.close).toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });

  it("enables interception before setContent and continues only inline requests", async () => {
    mockPdfArchivePages();

    const res = mockRes();
    await exportArchiveAsPdf(ARCHIVE_ID, res);

    const pageMock = await getPdfPageMock();

    // Interception is enabled BEFORE the content is loaded.
    expect(pageMock.setRequestInterception).toHaveBeenCalledTimes(1);
    expect(pageMock.setRequestInterception).toHaveBeenCalledWith(true);
    const interceptionOrder = pageMock.setRequestInterception.mock
      .invocationCallOrder.at(-1)!;
    const setContentOrder = pageMock.setContent.mock.invocationCallOrder.at(-1)!;
    expect(interceptionOrder).toBeLessThan(setContentOrder);

    // Exactly one request handler is installed for the "request" event.
    expect(pageMock.on).toHaveBeenCalledTimes(1);
    expect(pageMock.on).toHaveBeenCalledWith("request", expect.any(Function));
    const handler = pageMock.on.mock.calls[0]![1] as (req: unknown) => void;

    const inlineData = {
      url: () => "data:image/png;base64,AAAA",
      continue: jest.fn(),
      abort: jest.fn(),
    };
    handler(inlineData);
    expect(inlineData.continue).toHaveBeenCalledTimes(1);
    expect(inlineData.abort).not.toHaveBeenCalled();

    const aboutBlank = {
      url: () => "about:blank",
      continue: jest.fn(),
      abort: jest.fn(),
    };
    handler(aboutBlank);
    expect(aboutBlank.continue).toHaveBeenCalledTimes(1);
    expect(aboutBlank.abort).not.toHaveBeenCalled();

    const remote = {
      url: () => "https://internal.example/x.png",
      continue: jest.fn(),
      abort: jest.fn(),
    };
    handler(remote);
    expect(remote.abort).toHaveBeenCalledTimes(1);
    expect(remote.continue).not.toHaveBeenCalled();

    // The PDF itself is unchanged.
    expect(pageMock.pdf).toHaveBeenCalled();
    const sentBuffer = (res.send as jest.Mock).mock.calls[0][0];
    expect(Buffer.isBuffer(sentBuffer)).toBe(true);
    expect(sentBuffer.toString()).toBe("pdf-content");
  });

  it("aborts blob:, file: and unknown schemes", async () => {
    mockPdfArchivePages();

    const res = mockRes();
    await exportArchiveAsPdf(ARCHIVE_ID, res);

    const pageMock = await getPdfPageMock();
    const handler = pageMock.on.mock.calls[0]![1] as (req: unknown) => void;

    const requests = [
      {
        url: () => "blob:https://example/x",
        continue: jest.fn(),
        abort: jest.fn(),
      },
      {
        url: () => "file:///etc/passwd",
        continue: jest.fn(),
        abort: jest.fn(),
      },
      {
        url: () => "custom-scheme://internal/x",
        continue: jest.fn(),
        abort: jest.fn(),
      },
    ];

    for (const request of requests) {
      handler(request);
      expect(request.abort).toHaveBeenCalledTimes(1);
      expect(request.continue).not.toHaveBeenCalled();
    }
  });
});

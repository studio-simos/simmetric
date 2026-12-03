// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import axios from "axios";
import { Agent as HttpsAgent } from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";

// Import after mocks are configured via jest.config moduleNameMapper
import { fetchUrlToMarkdown, UrlFetchResult } from "../urlFetcher";

jest.mock("axios");
// The SSRF guard resolves hostnames through node:dns/promises; mock it so the
// suite never performs real DNS (the air-gap job runs with NETWORK_EGRESS_BLOCKED=1).
jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockedDnsLookup = dnsLookup as unknown as jest.Mock;
const mockedJSDOM = JSDOM as unknown as jest.Mock;
const mockedReadability = Readability as unknown as jest.Mock;
const mockedTurndown = TurndownService as unknown as jest.Mock;

function mockSuccessfulExtraction(
  markdownContent: string,
  title: string = "Test Article",
  siteName: string | null = null,
  byline: string | null = null
) {
  mockedJSDOM.mockReturnValue({
    window: { document: {} },
  });

  mockedReadability.mockReturnValue({
    parse: jest.fn().mockReturnValue({
      content: markdownContent,
      title,
      siteName,
      byline,
    }),
  });

  mockedTurndown.mockReturnValue({
    turndown: jest.fn().mockReturnValue(markdownContent),
  });
}

function mockEmptyExtraction() {
  mockedJSDOM.mockReturnValue({
    window: { document: {} },
  });

  mockedReadability.mockReturnValue({
    parse: jest.fn().mockReturnValue(null),
  });
}

const MOCK_MARKDOWN = `# Test Article

This is a test article with enough content to pass the 100-character threshold for meaningful extraction.

It contains multiple paragraphs that together form a coherent piece of content that Readability can parse.

The Turndown library will convert this HTML into clean Markdown format with proper heading styles.

This ensures the resulting markdown content exceeds the 200-character minimum for the test assertion.`;

describe("fetchUrlToMarkdown", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // clearAllMocks does not drain implementation queues, and one case below
    // sets a persistent mockRejectedValue — reset both mocks explicitly so
    // every case starts from the same default (one safe DNS answer, no axios
    // implementation of its own).
    mockedAxios.get.mockReset();
    mockedDnsLookup.mockReset();
    mockedDnsLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  it("should return non-empty markdown string (> 200 chars) for a valid HTTPS URL", async () => {
    mockSuccessfulExtraction(MOCK_MARKDOWN);

    mockedAxios.get.mockResolvedValueOnce({
      data: "<html>...</html>",
      status: 200,
      statusText: "OK",
      headers: {},
      config: {} as any,
    });

    const result = await fetchUrlToMarkdown("https://example.com/article");

    expect(result.markdown).toBe(MOCK_MARKDOWN);
    expect(result.markdown.length).toBeGreaterThan(200);
    expect(result.title).toBe("Test Article");
    expect(result.length).toBe(result.markdown.length);
    expect(result.excerpt).toBe(MOCK_MARKDOWN.slice(0, 200));
  });

  it("should throw descriptive error for HTTP (non-HTTPS) URL", async () => {
    await expect(
      fetchUrlToMarkdown("http://example.com/article")
    ).rejects.toThrow(/Only HTTPS URLs are supported/i);
  });

  it("should throw after timeout for unreachable URL", async () => {
    mockedAxios.get.mockRejectedValue(new Error("timeout of 30000ms exceeded"));

    await expect(
      fetchUrlToMarkdown("https://unreachable.example.com")
    ).rejects.toThrow(/Could not fetch URL/i);
  });

  it("should return error about no extractable content for empty body", async () => {
    mockEmptyExtraction();

    mockedAxios.get.mockResolvedValueOnce({
      data: "<html><head></head><body></body></html>",
      status: 200,
      statusText: "OK",
      headers: {},
      config: {} as any,
    });

    await expect(
      fetchUrlToMarkdown("https://empty.example.com")
    ).rejects.toThrow(/Could not extract meaningful content/i);
  });

  it("should include siteName and byline when available", async () => {
    mockSuccessfulExtraction(MOCK_MARKDOWN, "Meta Article", "Test Site", "John Doe");

    mockedAxios.get.mockResolvedValueOnce({
      data: "<html>...</html>",
      status: 200,
      statusText: "OK",
      headers: {},
      config: {} as any,
    });

    const result = await fetchUrlToMarkdown("https://meta.example.com/article");

    expect(result.markdown.length).toBeGreaterThan(200);
    expect(result.title).toBe("Meta Article");
    expect(result.siteName).toBe("Test Site");
    expect(result.byline).toBe("John Doe");
  });

  it("should handle AbortSignal parameter", async () => {
    mockedAxios.get.mockRejectedValueOnce({ name: "CanceledError" });

    const abortController = new AbortController();
    await expect(
      fetchUrlToMarkdown("https://example.com", abortController.signal)
    ).rejects.toThrow(/Could not fetch URL/i);
  });

  it("rejects a hostname resolving into a private range with the generic message", async () => {
    mockedDnsLookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);

    await expect(
      fetchUrlToMarkdown("https://internal.example.com/secret")
    ).rejects.toThrow(/The URL cannot be fetched by this server\./);

    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it("rejects loopback and cloud-metadata literals before any resolution", async () => {
    await expect(
      fetchUrlToMarkdown("https://169.254.169.254/latest/meta-data")
    ).rejects.toThrow(/The URL cannot be fetched by this server\./);

    await expect(
      fetchUrlToMarkdown("https://127.0.0.1/admin")
    ).rejects.toThrow(/The URL cannot be fetched by this server\./);

    // Hostname-level metadata blocking and IP-literal classification happen
    // inside the guard without a DNS lookup.
    expect(mockedDnsLookup).not.toHaveBeenCalled();
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it("resolves DNS exactly once across a retry", async () => {
    mockSuccessfulExtraction(MOCK_MARKDOWN);

    mockedAxios.get
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce({
        data: "<html>...</html>",
        status: 200,
        statusText: "OK",
        headers: {},
        config: {} as any,
      });

    const result = await fetchUrlToMarkdown("https://example.com/article");

    expect(result.markdown).toBe(MOCK_MARKDOWN);
    // The guard runs once before the loop; the retry reuses the pinned agent
    // and must not re-resolve the hostname.
    expect(mockedDnsLookup).toHaveBeenCalledTimes(1);
  });

  it("requests the original hostname and pins the validated IP through the agent", async () => {
    mockSuccessfulExtraction(MOCK_MARKDOWN);

    mockedAxios.get.mockResolvedValueOnce({
      data: "<html>...</html>",
      status: 200,
      statusText: "OK",
      headers: {},
      config: {} as any,
    });

    await fetchUrlToMarkdown("https://example.com/article");

    const call = mockedAxios.get.mock.calls[0]!;
    expect(call[0]).toBe("https://example.com/article");

    const config = call[1] as any;
    expect(config.proxy).toBe(false);
    expect(config.httpsAgent).toBeInstanceOf(HttpsAgent);
    expect(typeof config.httpsAgent.options.lookup).toBe("function");

    // The original hostname goes to the request; only name resolution is
    // overridden, so the socket targets the validated IP. Node's live lookup
    // contract is `{ all: true }` + array answer; the legacy bare-address form
    // remains for older callers, and both ignore the hostname argument.
    const callback = jest.fn();
    config.httpsAgent.options.lookup("example.com", { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
      { address: "93.184.216.34", family: 4 },
    ]);

    const legacyCallback = jest.fn();
    config.httpsAgent.options.lookup("other.example", {}, legacyCallback);
    expect(legacyCallback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The shared MCP probe target helper (quick 261117-smc).
 *
 * `createPinnedMcpProbeTarget` is the single SSRF choke point both probe
 * routes call: it validates once and returns a fetch whose name resolution is
 * pinned to the validated address. IP-literal targets need no DNS, so the
 * rejection cases stay offline and deterministic; the pinning cases mock
 * `node:dns/promises` and `undici`.
 */
import "./helpers/setupEnv";

jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));

// `__agentDestroy` exposes the very instance the helper's Agent was built
// with, so the close test can assert the destroy that matters.
jest.mock("undici", () => {
  const destroy = jest.fn(() => Promise.resolve());
  return {
    Agent: jest.fn(() => ({ destroy })),
    fetch: jest.fn(),
    __agentDestroy: destroy,
  };
});

import { lookup as dnsLookup } from "node:dns/promises";
import { Agent, fetch as undiciFetch } from "undici";
import { createPinnedMcpProbeTarget, redactProbeError } from "../services/mcpProbe";
import { clearEnvCache } from "../config/env";

const mockedDnsLookup = dnsLookup as unknown as jest.Mock;
const mockedUndiciFetch = undiciFetch as unknown as jest.Mock;
const mockedAgent = Agent as unknown as jest.Mock;

describe("createPinnedMcpProbeTarget", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // clearAllMocks does not drain one-shot queues; reset so a queued answer
    // cannot leak into the next case.
    mockedDnsLookup.mockReset();
  });

  it("rejects a loopback target", async () => {
    await expect(
      createPinnedMcpProbeTarget("http://127.0.0.1:9999/mcp"),
    ).rejects.toThrow();
  });

  it("rejects an RFC1918 private target", async () => {
    await expect(
      createPinnedMcpProbeTarget("http://10.0.0.5:8080/mcp"),
    ).rejects.toThrow();
    await expect(
      createPinnedMcpProbeTarget("http://192.168.1.20/mcp"),
    ).rejects.toThrow();
  });

  it("rejects a cloud-metadata target", async () => {
    await expect(
      createPinnedMcpProbeTarget("http://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow();
  });

  it("rejects a non-http(s) protocol", async () => {
    await expect(createPinnedMcpProbeTarget("file:///etc/passwd")).rejects.toThrow();
  });
});

describe("createPinnedMcpProbeTarget (quick 261117-smc)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDnsLookup.mockReset();
  });

  it("resolves once and pins the first validated address", async () => {
    mockedDnsLookup
      .mockResolvedValueOnce([{ address: "203.0.113.10", family: 4 }])
      .mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);

    await createPinnedMcpProbeTarget("https://mcp.example.com/mcp");

    expect(mockedDnsLookup).toHaveBeenCalledTimes(1);

    const opts = mockedAgent.mock.calls[0]![0] as {
      connect: { lookup: (hostname: string, options: { all?: boolean }, cb: jest.Mock) => void };
    };
    expect(typeof opts.connect.lookup).toBe("function");

    const cb = jest.fn();
    opts.connect.lookup("mcp.example.com", { all: true }, cb);
    expect(cb).toHaveBeenCalledWith(null, [{ address: "203.0.113.10", family: 4 }]);

    // A second call answers the same pinned address — the queued private
    // answer is never consulted.
    const cbAgain = jest.fn();
    opts.connect.lookup("mcp.example.com", { all: true }, cbAgain);
    expect(cbAgain).toHaveBeenCalledWith(null, [{ address: "203.0.113.10", family: 4 }]);
    expect(mockedDnsLookup).toHaveBeenCalledTimes(1);

    // Legacy callers (no `all`) get the bare-address form.
    const legacyCb = jest.fn();
    opts.connect.lookup("other.example", {}, legacyCb);
    expect(legacyCb).toHaveBeenCalledWith(null, "203.0.113.10", 4);
  });

  it("passes the original URL and forces redirect: error", async () => {
    mockedDnsLookup.mockResolvedValueOnce([{ address: "203.0.113.10", family: 4 }]);
    mockedUndiciFetch.mockResolvedValue({ ok: true, status: 200 });

    const target = await createPinnedMcpProbeTarget("https://mcp.example.com/mcp");
    await target.fetch("https://mcp.example.com/mcp", { method: "POST" });

    // The ORIGINAL hostname goes out, so Host/SNI/certificate stay real; only
    // name resolution is pinned.
    expect(mockedUndiciFetch).toHaveBeenCalledWith(
      "https://mcp.example.com/mcp",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        dispatcher: expect.anything(),
      }),
    );
  });

  it("fails closed on a redirect", async () => {
    mockedDnsLookup.mockResolvedValueOnce([{ address: "203.0.113.10", family: 4 }]);
    mockedUndiciFetch.mockRejectedValue(new TypeError("unexpected redirect"));

    const target = await createPinnedMcpProbeTarget("https://mcp.example.com/mcp");
    await expect(target.fetch("https://mcp.example.com/mcp")).rejects.toThrow();
  });

  it("destroys the dispatcher", async () => {
    mockedDnsLookup.mockResolvedValueOnce([{ address: "203.0.113.10", family: 4 }]);

    const target = await createPinnedMcpProbeTarget("https://mcp.example.com/mcp");
    await target.close();

    expect(mockedAgent).toHaveBeenCalledWith({
      connect: { lookup: expect.any(Function) },
    });
    // `__agentDestroy` is not a real undici export; read it through
    // requireMock so the typecheck does not depend on the fake member.
    const { __agentDestroy } = jest.requireMock("undici") as {
      __agentDestroy: jest.Mock;
    };
    expect(__agentDestroy).toHaveBeenCalledTimes(1);
  });

  it("keeps IPv6 literals un-bracketed", async () => {
    mockedDnsLookup.mockResolvedValueOnce([{ address: "2001:db8::5", family: 6 }]);

    await createPinnedMcpProbeTarget("https://mcp.example.com/mcp");

    const opts = mockedAgent.mock.calls[0]![0] as {
      connect: { lookup: (hostname: string, options: { all?: boolean }, cb: jest.Mock) => void };
    };
    const cb = jest.fn();
    opts.connect.lookup("mcp.example.com", { all: true }, cb);
    expect(cb).toHaveBeenCalledWith(null, [{ address: "2001:db8::5", family: 6 }]);
  });
});

describe("createPinnedMcpProbeTarget — MCP_PROBE_ALLOW_PRIVATE (quick 261117-stu)", () => {
  const original = process.env.MCP_PROBE_ALLOW_PRIVATE;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedDnsLookup.mockReset();
  });

  afterEach(() => {
    if (original === undefined) delete process.env.MCP_PROBE_ALLOW_PRIVATE;
    else process.env.MCP_PROBE_ALLOW_PRIVATE = original;
    clearEnvCache();
  });

  it("flag absent rejects loopback and RFC1918", async () => {
    delete process.env.MCP_PROBE_ALLOW_PRIVATE;
    clearEnvCache();
    await expect(
      createPinnedMcpProbeTarget("http://127.0.0.1:9999/mcp"),
    ).rejects.toThrow();
    await expect(
      createPinnedMcpProbeTarget("http://10.0.0.5:8080/mcp"),
    ).rejects.toThrow();
  });

  it('flag "true" resolves loopback and RFC1918 targets', async () => {
    process.env.MCP_PROBE_ALLOW_PRIVATE = "true";
    clearEnvCache();
    await expect(
      createPinnedMcpProbeTarget("http://127.0.0.1:9999/mcp"),
    ).resolves.toBeDefined();
    await expect(
      createPinnedMcpProbeTarget("http://10.0.0.5:8080/mcp"),
    ).resolves.toBeDefined();
    expect(mockedAgent).toHaveBeenCalled();
  });

  it('flag "false" keeps rejecting', async () => {
    process.env.MCP_PROBE_ALLOW_PRIVATE = "false";
    clearEnvCache();
    await expect(
      createPinnedMcpProbeTarget("http://127.0.0.1:9999/mcp"),
    ).rejects.toThrow();
    await expect(
      createPinnedMcpProbeTarget("http://10.0.0.5:8080/mcp"),
    ).rejects.toThrow();
  });

  it('flag "true" still rejects cloud-metadata, IPv6 ULA and link-local', async () => {
    process.env.MCP_PROBE_ALLOW_PRIVATE = "true";
    clearEnvCache();
    // IPv6 literals short-circuit DNS under the mocked node:dns/promises.
    for (const url of [
      "http://169.254.169.254/latest/meta-data",
      "http://[fd12:3456:789a::1]/mcp",
      "http://[fe80::1]/mcp",
    ]) {
      await expect(createPinnedMcpProbeTarget(url)).rejects.toThrow();
    }
  });
});

describe("redactProbeError", () => {
  it("never keeps a resolved internal address or port", () => {
    const reason = redactProbeError("connect ECONNREFUSED 10.0.0.5:5432");
    expect(reason).not.toContain("10.0.0.5");
    expect(reason).not.toContain("5432");
  });

  it("names a timeout without echoing transport detail", () => {
    expect(redactProbeError("Connection test timed out after 10 seconds")).toBe(
      "Probe timed out",
    );
  });

  it("falls back to a generic reason", () => {
    expect(redactProbeError(undefined)).toBe("Probe failed");
    expect(redactProbeError("weird transport failure")).toBe(
      "Probe failed: could not reach the server",
    );
  });
});

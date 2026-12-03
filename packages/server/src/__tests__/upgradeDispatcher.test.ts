// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 1 (web-studio risk spike, CORE-01) — upgrade dispatcher tests.
 *
 * CONTRACT UNDER TEST: `evidence/A-ws-upgrade/signature-decision.md` records
 * `signature: match`, i.e. `UpgradeMatch = string | ((req) => boolean)`.
 * BOTH arms are therefore live and covered here — the boundary-aware prefix
 * (case a) and the `Host` predicate (case b). If the decision had been
 * `prefix`, case (b) would not exist and this header would say so.
 *
 * Mock strategy: NO `jest.mock("node:http")`. The seam's whole value is that
 * it drives a REAL `http.Server` from a real socket, so every case below
 * writes a real upgrade request over the loopback interface. A mocked server
 * would pass while the production wiring stayed unreachable.
 *
 * Coverage (the plan's a–h):
 *  a. a string match is a boundary-aware pathname prefix
 *  b. a function match sees the whole request (Host-based routing)
 *  c. the first registered route wins
 *  d. a handler returning `false` declines and the next route is tried
 *  e. an unclaimed upgrade gets `HTTP/1.1 404` and the socket is destroyed
 *  f. `attachUpgradeDispatcher` with zero routes installs NO listener
 *  g. with one route the count goes 0 → 1, and the disposer returns it to 0
 *  h. `detachUpgradeDispatcher()` detaches and is idempotent
 *  i. WR-04: a route disposed after attach stops claiming upgrades
 *  j. WR-04: a route registered after attach reaches the listener
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

const http = require("node:http");
const net = require("node:net");

const {
  attachUpgradeDispatcher,
  createUpgradeDispatcher,
  detachUpgradeDispatcher,
} = require("../services/upgradeDispatcher");

const logger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
};

const SWITCHING_PROTOCOLS =
  "HTTP/1.1 101 Switching Protocols\r\n" +
  "Upgrade: websocket\r\n" +
  "Connection: Upgrade\r\n" +
  "\r\n";

const NOT_FOUND = "HTTP/1.1 404 Not Found";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

/**
 * Drive one real upgrade request at the server and report the status line.
 *
 * `closed` distinguishes "the server destroyed the socket" (the dispatcher's
 * 404 path) from "nothing ever answered" — the failure mode this seam exists
 * to prevent.
 */
function sendUpgrade(port, { path = "/", host = "127.0.0.1" } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    let data = "";
    let settled = false;

    const done = (closed) => {
      if (settled) return;
      settled = true;
      resolve({
        statusLine: data.split("\r\n")[0] ?? "",
        data,
        closed,
      });
    };

    socket.setEncoding("utf8");

    socket.on("connect", () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: ${host}\r\n` +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "Sec-WebSocket-Version: 13\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "\r\n",
      );
    });
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("close", () => done(true));
    socket.on("error", () => done(true));

    const timer = setTimeout(() => {
      settled = true;
      try {
        socket.destroy();
      } catch {
        // already gone
      }
      resolve({ statusLine: data.split("\r\n")[0] ?? "", data, closed: false });
    }, 3000);
    timer.unref?.();
  });
}

/** A handler that records its name, answers 101, and destroys the socket. */
function claim(name, called) {
  return (_req, socket) => {
    called.push(name);
    socket.write(SWITCHING_PROTOCOLS, () => socket.destroy());
  };
}

describe("upgradeDispatcher", () => {
  let server;
  let port;

  beforeEach(async () => {
    // A real server on an ephemeral loopback port — never a module mock.
    server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end("not found");
    });
    port = await listen(server);
  });

  afterEach(async () => {
    // Reset the module-level detacher so one test can never leak a listener
    // (or a "nothing to detach" state) into the next.
    detachUpgradeDispatcher();
    await closeServer(server);
  });

  // (a)
  test("a string match is a boundary-aware pathname prefix", async () => {
    const called = [];
    server.on(
      "upgrade",
      createUpgradeDispatcher(
        [{ match: "/webstudio/preview/", handler: claim("prefix", called) }],
        logger,
      ),
    );

    const exact = await sendUpgrade(port, { path: "/webstudio/preview/" });
    expect(exact.statusLine).toBe("HTTP/1.1 101 Switching Protocols");

    const nested = await sendUpgrade(port, {
      path: "/webstudio/preview/abc/x",
    });
    expect(nested.statusLine).toBe("HTTP/1.1 101 Switching Protocols");

    // The query string (which carries the preview token) must not defeat the
    // match: comparison is on the PARSED pathname, never on the raw req.url.
    const withQuery = await sendUpgrade(port, {
      path: "/webstudio/preview/abc?token=good",
    });
    expect(withQuery.statusLine).toBe("HTTP/1.1 101 Switching Protocols");

    // Boundary: `/webstudio/previewx` is NOT under `/webstudio/preview/`.
    const boundary = await sendUpgrade(port, { path: "/webstudio/previewx" });
    expect(boundary.statusLine).toBe(NOT_FOUND);

    expect(called).toEqual(["prefix", "prefix", "prefix"]);
  });

  // (b) exists only because signature-decision.md says `signature: match`.
  test("a function match sees the whole request (Host-based routing)", async () => {
    const called = [];
    server.on(
      "upgrade",
      createUpgradeDispatcher(
        [
          {
            match: (req) => req.headers.host?.startsWith("preview-") === true,
            handler: claim("host", called),
          },
        ],
        logger,
      ),
    );

    const claimed = await sendUpgrade(port, {
      path: "/hmr",
      host: "preview-abc.localhost",
    });
    expect(claimed.statusLine).toBe("HTTP/1.1 101 Switching Protocols");

    const notClaimed = await sendUpgrade(port, {
      path: "/hmr",
      host: "ide.localhost",
    });
    expect(notClaimed.statusLine).toBe(NOT_FOUND);

    expect(called).toEqual(["host"]);
  });

  // (c)
  test("the first registered route wins", async () => {
    const called = [];
    server.on(
      "upgrade",
      createUpgradeDispatcher(
        [
          { match: "/webstudio/", handler: claim("first", called) },
          { match: "/webstudio/preview/", handler: claim("second", called) },
        ],
        logger,
      ),
    );

    const result = await sendUpgrade(port, {
      path: "/webstudio/preview/abc",
    });
    expect(result.statusLine).toBe("HTTP/1.1 101 Switching Protocols");
    expect(called).toEqual(["first"]);
  });

  // (d)
  test("a handler returning false declines and the next route is tried", async () => {
    const called = [];
    server.on(
      "upgrade",
      createUpgradeDispatcher(
        [
          {
            match: "/webstudio/preview/",
            handler: () => {
              called.push("decliner");
              return false;
            },
          },
          { match: "/webstudio/preview/", handler: claim("claimer", called) },
        ],
        logger,
      ),
    );

    const result = await sendUpgrade(port, {
      path: "/webstudio/preview/abc",
    });
    expect(result.statusLine).toBe("HTTP/1.1 101 Switching Protocols");
    expect(called).toEqual(["decliner", "claimer"]);
  });

  // (e)
  test("an unclaimed upgrade gets 404 and the socket is destroyed", async () => {
    const called = [];
    server.on(
      "upgrade",
      createUpgradeDispatcher(
        [{ match: "/webstudio/preview/", handler: claim("never", called) }],
        logger,
      ),
    );

    const result = await sendUpgrade(port, { path: "/other" });
    expect(result.statusLine).toBe(NOT_FOUND);
    expect(result.closed).toBe(true);
    expect(called).toEqual([]);
  });

  // (f)
  test("attachUpgradeDispatcher with zero routes installs no listener", () => {
    expect(server.listenerCount("upgrade")).toBe(0);

    const detach = attachUpgradeDispatcher(server, [], logger);
    // Node accepts EVERY upgrade as soon as a listener exists — a community
    // build must keep its current behaviour, so this stays at zero.
    expect(server.listenerCount("upgrade")).toBe(0);

    detach();
    expect(server.listenerCount("upgrade")).toBe(0);
  });

  // (g)
  test("with one route the listener count goes 0 to 1 and the disposer returns it to 0", () => {
    const routes = [{ match: "/webstudio/preview/", handler: () => {} }];
    expect(server.listenerCount("upgrade")).toBe(0);

    const detach = attachUpgradeDispatcher(server, routes, logger);
    expect(server.listenerCount("upgrade")).toBe(1);

    detach();
    expect(server.listenerCount("upgrade")).toBe(0);
  });

  // (h)
  test("detachUpgradeDispatcher detaches and is idempotent", () => {
    const routes = [{ match: "/webstudio/preview/", handler: () => {} }];

    attachUpgradeDispatcher(server, routes, logger);
    expect(server.listenerCount("upgrade")).toBe(1);

    detachUpgradeDispatcher();
    expect(server.listenerCount("upgrade")).toBe(0);

    // Second call: nothing to detach, no throw, count still zero.
    expect(() => detachUpgradeDispatcher()).not.toThrow();
    expect(server.listenerCount("upgrade")).toBe(0);

    // Third call on a pristine module state is equally harmless.
    expect(() => detachUpgradeDispatcher()).not.toThrow();
    expect(server.listenerCount("upgrade")).toBe(0);
  });

  // Invariant behind (g): re-attaching must not stack listeners.
  test("re-attaching replaces the listener instead of stacking", () => {
    const routes = [{ match: "/webstudio/preview/", handler: () => {} }];

    attachUpgradeDispatcher(server, routes, logger);
    attachUpgradeDispatcher(server, routes, logger);

    expect(server.listenerCount("upgrade")).toBe(1);

    detachUpgradeDispatcher();
    expect(server.listenerCount("upgrade")).toBe(0);
  });

  // (i) WR-04 — the boot path passes a RESOLVER, so a plugin disposer that
  // mutates the loader registry must be visible to the attached dispatcher.
  test("reads the live registry: a disposed route stops claiming upgrades", async () => {
    const called = [];
    const routes = [
      { match: "/webstudio/preview/", handler: claim("live", called) },
    ];
    attachUpgradeDispatcher(server, () => routes, logger);

    const first = await sendUpgrade(port, { path: "/webstudio/preview/a" });
    expect(first.statusLine).toBe("HTTP/1.1 101 Switching Protocols");

    // What `registerUpgradeHandler`'s disposer does to the owning registry.
    routes.length = 0;

    const second = await sendUpgrade(port, { path: "/webstudio/preview/b" });
    expect(second.statusLine).toBe(NOT_FOUND);
    expect(called).toEqual(["live"]);
  });

  // (j) WR-04 — a route registered after `attach` must reach the listener.
  test("a route registered after attach reaches the listener", async () => {
    const called = [];
    const routes = [{ match: "/warmup/", handler: claim("warmup", called) }];
    attachUpgradeDispatcher(server, () => routes, logger);

    routes.push({
      match: "/webstudio/preview/",
      handler: claim("late", called),
    });

    const result = await sendUpgrade(port, { path: "/webstudio/preview/late" });
    expect(result.statusLine).toBe("HTTP/1.1 101 Switching Protocols");
    expect(called).toEqual(["late"]);
  });
});

// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * bootRace.integration.test.ts — first-connection proof (Phase 31, FLOW-02
 * / D-07).
 *
 * What it proves: with the REAL entrypoint (`src/index.ts`) spawning under a
 * test-only `tsx -r` preload, the TCP port REFUSES every connection during the
 * boot window (ECONNREFUSED), and the first HTTP response after the port opens
 * is a 200 from a route mounted by a loader — never the boot-window 404 the
 * pre-fix tree served (`app.listen()` before the awaited chain).
 *
 * The preload (`fixtures/bootRaceBootstrap.ts`) is the ONLY place the delay and
 * the mock loader route live; no production code reads a test env var or knows
 * the fixture exists (T-31-14). The mock plugin (`fixtures/bootRaceMockPlugin.cjs`)
 * mounts `/api/__boot_probe__` through `ctx.mountPublic`, so a 200 is only
 * possible once the awaited chain (including the enterprise loader and
 * `mountCatchAlls`) has completed.
 *
 * Runs on the integration harness: `jest.config.integration.js` prepares a
 * template DB (globalSetup) and `jest.setup.integration.ts` clones one per test
 * file; the child inherits this file's `DATABASE_URL`. This suite is evidence
 * only — it is deliberately NOT added to the plugin `ci/community-suites.txt`
 * (the plugin gate stays DB-free, D-08).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

import { spawn, type ChildProcess } from "node:child_process";
import {
  createServer as createNetServer,
  connect as netConnect,
  type Socket,
} from "node:net";
import { resolve } from "node:path";

const HOST = "127.0.0.1";
const PROBE_PATH = "/api/__boot_probe__";
const CONNECT_POLL_MS = 50;
const CONNECT_WINDOW_MS = 30000;
const HTTP_WINDOW_MS = 25000;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Allocate a free loopback port, then release it for the child to bind. */
async function allocatePort(): Promise<number> {
  return await new Promise<number>((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.once("error", rejectPort);
    srv.listen(0, HOST, () => {
      const address = srv.address();
      if (!address || typeof address !== "object") {
        srv.close(() =>
          rejectPort(new Error("could not allocate a loopback port")),
        );
        return;
      }
      const { port } = address;
      srv.close(() => resolvePort(port));
    });
  });
}

type ConnectOutcome = "open" | "ECONNREFUSED" | string;

/**
 * One bare TCP connection attempt. `ECONNREFUSED` is the SUCCESS signal during
 * the boot window: a closed port is the deferred-bind contract. Any other
 * error code is surfaced, never swallowed.
 */
function tryConnect(port: number): Promise<ConnectOutcome> {
  return new Promise<ConnectOutcome>((resolveOutcome) => {
    const socket: Socket = netConnect({ port, host: HOST });
    let settled = false;
    const settle = (outcome: ConnectOutcome): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveOutcome(outcome);
    };
    socket.setTimeout(1000, () => settle("timeout"));
    socket.once("connect", () => settle("open"));
    socket.once("error", (err: NodeJS.ErrnoException) =>
      settle(err.code ?? "error"),
    );
  });
}

describe("Phase 31 FLOW-02: first connection after the deferred bind", () => {
  let child: ChildProcess | undefined;
  let childExitCode: number | null = null;
  let stdout = "";
  let stderr = "";

  async function stopChild(): Promise<void> {
    if (!child) return;
    if (childExitCode === null) {
      child.kill("SIGTERM");
      const exited = await Promise.race([
        new Promise<boolean>((r) => child!.once("exit", () => r(true))),
        sleep(10000).then(() => false),
      ]);
      if (!exited) child.kill("SIGKILL");
    }
    child = undefined;
  }

  afterAll(async () => {
    // Unconditional teardown: a failed assertion must never leave the child
    // (or its port) running.
    await stopChild();
  });

  it(
    "refuses the port during boot, then serves the loader-mounted probe with 200",
    async () => {
      const port = await allocatePort();
      const serverPath = resolve(__dirname, "../index.ts");
      const bootstrapPath = resolve(__dirname, "fixtures/bootRaceBootstrap.ts");

      child = spawn("npx", ["tsx", "-r", bootstrapPath, serverPath], {
        cwd: resolve(__dirname, "../.."),
        env: {
          ...process.env,
          SERVER_PORT: String(port),
          SERVER_HOST: HOST,
          E2E_RUN: "1",
          NODE_ENV: "development",
          // The per-file DATABASE_URL is already in process.env (set by
          // jest.setup.integration.ts) and is inherited above.
          API_KEY_HMAC_SECRET:
            process.env.API_KEY_HMAC_SECRET ??
            "00000000000000000000000000000000",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("exit", (code) => {
        childExitCode = code;
      });

      try {
        // 1) Observe the boot window from outside: every connection attempt is
        //    refused until listen completes. This loop starts immediately, so the
        //    first attempts land while the preload's injected delay is active.
        let refusedCount = 0;
        let portOpened = false;
        const connectDeadline = Date.now() + CONNECT_WINDOW_MS;
        while (Date.now() < connectDeadline) {
          if (childExitCode !== null && childExitCode !== 0) {
            throw new Error(
              `server exited during the boot window with code ${childExitCode}\nstderr:\n${stderr}`,
            );
          }
          const outcome = await tryConnect(port);
          if (outcome === "open") {
            portOpened = true;
            break;
          }
          if (outcome === "ECONNREFUSED") {
            refusedCount += 1;
            await sleep(CONNECT_POLL_MS);
            continue;
          }
          throw new Error(
            `unexpected connection outcome "${outcome}" while probing the boot window`,
          );
        }
        expect(portOpened).toBe(true);

        // 2) The port is open only after the full awaited chain, so the first
        //    HTTP response must be the loader-mounted 200 — a 404 here would be
        //    the pre-fix boot-window regression (T-31-13 / T-31-15).
        const probeUrl = `http://${HOST}:${port}${PROBE_PATH}`;
        let firstStatus: number | null = null;
        let saw404 = false;
        let probeBody: unknown = null;
        const httpDeadline = Date.now() + HTTP_WINDOW_MS;
        while (Date.now() < httpDeadline) {
          try {
            const res = await fetch(probeUrl, {
              signal: AbortSignal.timeout(5000),
            });
            const text = await res.text();
            if (firstStatus === null) firstStatus = res.status;
            if (res.status === 404) saw404 = true;
            if (res.status === 200) {
              probeBody = JSON.parse(text);
              break;
            }
          } catch {
            // The socket may reset between listen and the first response; retry.
          }
          await sleep(100);
        }

        // 3) The readiness log is the first statement of the listen callback.
        const logDeadline = Date.now() + 10000;
        while (
          !stdout.includes("[server] Listening on") &&
          Date.now() < logDeadline
        ) {
          await sleep(50);
        }

        // Evidence line: the observed window size and the first HTTP status.
        console.log(
          `[boot-race] refused=${refusedCount} firstStatus=${String(firstStatus)} saw404=${String(saw404)}`,
        );

        expect(refusedCount).toBeGreaterThan(0);
        expect(firstStatus).toBe(200);
        expect(saw404).toBe(false);
        expect(probeBody).toEqual({ ok: true, probe: "boot" });
        expect(stdout).toContain("[server] Listening on");
      } finally {
        await stopChild();
      }
    },
    60000,
  );
});

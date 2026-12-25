// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import express from "express";
import cors from "cors";
import { getEnv } from "./config/env";
import { logger } from "./utils/logger";
import ingestRoutes from "./routes/ingest";

const env = getEnv();
const PORT = env.COLLECTOR_PORT;
// Phase 265 (TAURI-02, Pitfall 2): COLLECTOR_HOST is optional. Undefined keeps
// Node's all-interfaces bind (Docker); the desktop shell sets 127.0.0.1. The
// cast only satisfies the Express overload — Node treats an undefined host as
// "all interfaces".
const HOST = env.COLLECTOR_HOST ?? "0.0.0.0";

const app = express();

// S-251-03 (Phase 252): the collector has NO browser caller — every in-tree
// caller is server-to-server (the server's embedding/search/rerank services,
// the agent tools and the maintenance scripts). `origin: false` therefore
// changes nothing for a legitimate caller while guaranteeing no
// `Access-Control-Allow-Origin` is reflected to a hostile origin. `cors` and
// `@types/cors` stay in package.json and stay used (no manifest/lockfile
// change, `pnpm knip` green).
app.use(cors({ origin: false }));

// S-251-02 (Phase 252): NO application-level body parser. Mounting
// `express.json()` here parsed up to 50 MB before `requireCollectorSecret`
// ever ran, so an unauthenticated caller could spend the service's memory on
// a body it had no right to submit. Each route that reads a body mounts its
// own parser AFTER the secret (see routes/ingest.ts); multipart routes stay on
// multer and body-less routes take no parser at all.

// The per-instance anti-spoofing nonce is only echoed to a loopback caller —
// the desktop shell's own probe. A non-loopback caller gets the opaque
// liveness body, so the token is never publicly readable (T-265-01).
function isLoopback(req: express.Request): boolean {
  const address = req.socket.remoteAddress ?? "";
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1"
  );
}

// Health check — also the desktop shell's readiness handshake (Phase 265,
// Pitfall 12): instanceNonce echoes SIM_INSTANCE_NONCE to a loopback probe only.
app.get("/api/health", (req, res) => {
  res.set("Cache-Control", "no-store");
  const nonce = process.env.SIM_INSTANCE_NONCE;
  if (nonce && isLoopback(req)) {
    res.json({
      status: "ok",
      service: "collector",
      timestamp: new Date().toISOString(),
      instanceNonce: nonce,
    });
    return;
  }
  res.json({
    status: "ok",
    service: "collector",
    timestamp: new Date().toISOString(),
  });
});

// Ingestion routes
app.use("/api", ingestRoutes);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Error handler
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Multer file filter rejection → 415 Unsupported Media Type
  if (err.message && err.message.startsWith("Unsupported file type")) {
    res.status(415).json({ error: err.message });
    return;
  }
  // Code review WR-09: an upload past the size cap is a client error (413),
  // not a server failure (500).
  if ((err as { code?: string }).code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "File too large" });
    return;
  }
  // S-251-02: the per-route `express.json({ limit })` owns the body limit now,
  // so an oversize or malformed body is a client error — answering 500 would
  // misreport a 413/400 as a server failure.
  const bodyParserType = (err as { type?: string }).type;
  if (bodyParserType === "entity.too.large") {
    res.status(413).json({ error: "Request body too large" });
    return;
  }
  if (bodyParserType === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid JSON body" });
    return;
  }
  logger.error("Unhandled error", { error: err.message, stack: err.stack });
  res.status(500).json({ error: "Internal server error" });
});

const server = app.listen(PORT, env.COLLECTOR_HOST as string, () => {
  logger.info(`[collector] Listening on ${HOST}:${PORT}`);
  logger.info(`[collector] Embedding provider: ${env.EMBEDDING_PROVIDER}`);
  logger.info(`[collector] Vector DB provider: ${env.VECTOR_DB_PROVIDER}`);
});

/**
 * Phase 265 (TAURI-02, D-04): graceful shutdown for the desktop shell. Close
 * the listener so in-flight ingest can finish, then exit (code 0); a 5 s cap
 * mirrors the server's shutdownSequence hard timeout so the shell never waits
 * forever. Logs once per process — a second signal is a no-op.
 */
let shuttingDown = false;
export function shutdownCollector(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[collector] ${signal} received — closing listener`);
  const forced = setTimeout(() => {
    logger.warn("[collector] shutdown exceeded 5000ms — forcing exit");
    process.exit(0);
  }, 5000);
  server.close(() => {
    clearTimeout(forced);
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdownCollector("SIGTERM"));
process.on("SIGINT", () => shutdownCollector("SIGINT"));
// SIGBREAK is the Windows console Ctrl-Break signal. A GUI Tauri process has
// no console, so the Job Object termination remains the guaranteed rung.
process.on("SIGBREAK", () => shutdownCollector("SIGBREAK"));

export default app;
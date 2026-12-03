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

// Health check
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "collector", timestamp: new Date().toISOString() });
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

app.listen(PORT, () => {
  logger.info(`[collector] Listening on port ${PORT}`);
  logger.info(`[collector] Embedding provider: ${env.EMBEDDING_PROVIDER}`);
  logger.info(`[collector] Vector DB provider: ${env.VECTOR_DB_PROVIDER}`);
});

export default app;
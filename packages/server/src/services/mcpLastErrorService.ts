// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-02, D-08/D-09) — persisted last-error + metadata-only logs.
 *
 * - recordMcpConnectionFailure: classify/sanitize then best-effort persist
 *   `lastError` / `lastErrorCode` / `lastErrorAt` on the MCPConnection row.
 * - clearMcpConnectionFailure: best-effort reset of those three columns.
 * - logMcpEvent: structured winston event whose payload is restricted to the
 *   D-09 metadata allowlist (never headers, tokens, bodies or query strings).
 */

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import {
  sanitizeMcpFailure,
  sanitizeUrlForLog,
  type McpErrorClassification,
  type McpErrorCode,
} from "./mcpErrorClassifier";

export interface McpFailureOptions {
  url?: string | null;
  name?: string | null;
  transport?: string | null;
  phase?: string;
  code?: McpErrorCode;
  status?: number;
  durationMs?: number;
}

export interface McpLogFields {
  connectionId?: string | null;
  name?: string | null;
  transport?: string | null;
  phase?: string | null;
  hostPath?: string | null;
  method?: string | null;
  status?: number | null;
  code?: McpErrorCode | null;
  category?: string | null;
  durationMs?: number | null;
  toolCount?: number | null;
  provider?: string | null;
  count?: number | null;
}

/** The ONLY fields a structured MCP log may carry (D-09). */
const LOG_FIELD_KEYS = [
  "connectionId",
  "name",
  "transport",
  "phase",
  "hostPath",
  "method",
  "status",
  "code",
  "category",
  "durationMs",
  "toolCount",
  "provider",
  "count",
] as const;

export function logMcpEvent(
  event: string,
  fields: McpLogFields = {},
  level: "info" | "warn" = "info",
): void {
  const meta: Record<string, unknown> = { event };
  for (const key of LOG_FIELD_KEYS) {
    const value = fields[key];
    if (value === undefined || value === null) continue;
    if (key === "hostPath" && typeof value === "string") {
      const safe = sanitizeUrlForLog(value);
      if (safe) meta[key] = safe;
      continue;
    }
    meta[key] = value;
  }
  if (level === "warn") {
    logger.warn(`[mcp] ${event}`, meta);
  } else {
    logger.info(`[mcp] ${event}`, meta);
  }
}

export async function recordMcpConnectionFailure(
  connectionId: string,
  err: unknown,
  opts: McpFailureOptions = {},
): Promise<{ classification: McpErrorClassification; lastError: string }> {
  const { classification, lastError } = sanitizeMcpFailure(err, {
    url: opts.url,
    phase: opts.phase,
    code: opts.code,
    status: opts.status,
  });

  try {
    await prisma.mCPConnection.updateMany({
      where: { id: connectionId },
      data: {
        lastError,
        lastErrorCode: classification.code,
        lastErrorAt: new Date(),
      },
    });
  } catch {
    // Best-effort: never log the raw message, only connectionId + code.
    logger.warn("[mcp] last error persist failed", {
      event: "mcp.last_error.persist_failed",
      connectionId,
      code: classification.code,
    });
  }

  logMcpEvent(
    `mcp.${opts.phase ?? "connect"}`,
    {
      connectionId,
      name: opts.name ?? null,
      transport: opts.transport ?? null,
      phase: opts.phase ?? null,
      hostPath: classification.hostPath,
      status: classification.status,
      code: classification.code,
      category: classification.category,
      durationMs: opts.durationMs ?? null,
    },
    "warn",
  );

  return { classification, lastError };
}

export async function clearMcpConnectionFailure(connectionId: string): Promise<void> {
  try {
    await prisma.mCPConnection.updateMany({
      where: { id: connectionId },
      data: {
        lastError: null,
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });
  } catch {
    logger.warn("[mcp] last error clear failed", {
      event: "mcp.last_error.clear_failed",
      connectionId,
    });
  }
}
